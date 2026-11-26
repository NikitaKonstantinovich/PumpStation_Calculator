import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { loadTs } from "./load-ts.mjs";
import { buildChlftPump } from "../app/chlft-catalog.mjs";

const root = new URL("../",import.meta.url);
const { models,source } = JSON.parse(await readFile(new URL("data/pump-catalog/chlft.json",root)));
const index = JSON.parse(await readFile(new URL("data/chlft-step-meshes.json",root))).models;
const { adaptChlftStepMesh } = await loadTs(new URL("app/model-editor/chlft-step-mesh.ts",root));
const { chlftLayout } = await loadTs(new URL("app/model-editor/chlft-layout.ts",root));
const directSizes = new Set(["CHLF(T)2-20","CHLF(T)2-30","CHLF(T)2-40","CHLF(T)2-50","CHLF(T)4-20","CHLF(T)4-30"]);
const filename = model => "model-"+model.referenceStepHash+"-v1.stl";
const asset = (base,m) => resolve(base,filename(m));
// CI can supply the original model library. When unavailable the index invariants still run.
const bundled = fileURLToPath(new URL("public/model-assets/",root));
const assetDir = process.env.CHLFT_STL_DIR ?? process.env.PSC_CHLFT_MESH_DIR ??
  (await access(asset(bundled,models[0])).then(()=>bundled,()=>undefined));
const close = (a,b, label, tol=.012) => assert.ok(Math.abs(a-b)<=tol,`${label}: ${a} vs ${b}`);
const geoHash = g => createHash("sha256").update(Buffer.from(g.getAttribute("position").array.buffer)).digest("hex");

test("all source hashes identify the original motor, the hydraulic casting and its four factory bores",()=>{
  assert.equal(Object.keys(index).length,28);
  for(const m of models){
    const ref=index[m.referenceStepHash], kinds=ref.solids.map(s=>s.kind);
    assert.match(ref.meshSha256,/^[0-9a-f]{64}$/);
    assert.match(ref.positionFnv32,/^[0-9a-f]{8}$/);
    assert.equal(ref.feet.length,4);assert.equal(ref.bore,m.dimensions.holeDiameterMm);
    assert.equal(kinds.filter(k=>k==="motor").length,1);
    assert.equal(kinds.filter(k=>k==="hydraulic").length,1);
    assert.ok(ref.solids.every(s=>s.first>=0 && s.end<=ref.triangleCount && s.first<s.end));
  }
});

function measuredSurfaces(g,ref) {
  const pos=g.getAttribute("position"), normal=g.getAttribute("normal");
  const rims=ref.feet.map(()=>[]), planes=[[],[]];
  const centers=[[0,0,0],ref.outlet];
  for(let i=0;i<pos.count;i++){
    const x=pos.getX(i), y=pos.getY(i), z=pos.getZ(i);
    ref.feet.forEach(([hx,hy,hz],j)=>{
      if(Math.abs(Math.hypot(x-hx,y-hy)-ref.bore/2)<.01 && z>=hz-.01 && z<hz+18) rims[j].push(i);
    });
    for(const [j,c] of centers.entries()){
      const axis=j===0?0:2, coordinate=axis===0?x:z, n=axis===0?-normal.getX(i):normal.getZ(i);
      if(n>.99999 && Math.abs(coordinate-c[axis])<.01 && Math.hypot(x-c[0],y-c[1],z-c[2])<50) planes[j].push(i);
    }
  }
  for(const [j,indices] of rims.entries()) {
    assert.ok(indices.length>65,"measured bolt bore "+j);
    assert.ok(new Set(indices.map(i=>Math.round(pos.getZ(i)*100))).size>=2,"both ends of the bore");
    const [x,y]=ref.feet[j];
    const angles=new Set(indices.map(i=>(Math.floor((Math.atan2(pos.getY(i)-y,pos.getX(i)-x)+Math.PI)/(.5*Math.PI)))%4));
    assert.equal(angles.size,4);
  }
  planes.forEach(plane=>assert.ok(plane.length>=150,"actual triangles in the nozzle face"));
  return {rims,planes};
}

test("the original STL of every CHLF(T) aligns its actual faces and four complete bores for all 102 offers",
  {skip:assetDir?false:"Set CHLFT_STL_DIR to the prepared STEP model library"},async()=>{
  let count=0, directCount=0;
  for(const model of models){
    const bytes=await readFile(asset(assetDir,model)), ref=index[model.referenceStepHash];
    assert.equal(createHash("sha256").update(bytes).digest("hex"),ref.meshSha256);
    const input=new STLLoader().parse(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
    const before=geoHash(input), src=input.getAttribute("position"), {rims,planes}=measuredSurfaces(input,ref);
    for(const offer of model.offers){
      const pump=buildChlftPump(model,offer,source), bounds=pump.spatialData.boundsMm;
      const {ports}=chlftLayout(pump,pump.spatialData);
      const direct=offer.phase===3&&directSizes.has(model.model);
      const result=adaptChlftStepMesh(input,pump.id,model.referenceStepHash,bounds,ports,direct);
      assert.ok(result,offer.article);
      const p=result.getAttribute("position"),n=result.getAttribute("normal");
      assert.notEqual(p.array,src.array);
      assert.equal(p.count,src.count);
      if(direct){ assert.equal(geoHash(result),before);directCount++; }
      else {
        assert.ok(result.boundingBox && result.boundingSphere);
        close(result.boundingBox.max.x,bounds[3],"length");
        close(result.boundingBox.min.z,bounds[2],"floor");
        close(result.boundingBox.max.z,bounds[5],"height");
        assert.ok(result.boundingBox.min.y>=bounds[1]-.05 && result.boundingBox.max.y<=bounds[4]+.05,offer.article+" outside clearance");
      }
      const dx=model.dimensions.firstRowFromInletMm-Math.min(...ref.feet.map(f=>f[0])), dz=bounds[2]-ref.bounds[2];
      rims.forEach((indices,j)=>{
        const [hx,hy]=ref.feet[j];
        for(const i of indices) {
          close(p.getX(i),src.getX(i)+dx,"bore X");
          close(p.getY(i),src.getY(i),"bore Y");
          close(p.getZ(i),src.getZ(i)+dz,"bore Z");
          close(Math.hypot(p.getX(i)-hx-dx,p.getY(i)-hy),ref.bore/2,"bore radius");
        }
      });
      for(const [j,indices] of planes.entries()){
        const target=ports[j].point, center=j===0?[0,0,0]:ref.outlet;
        for(const i of indices) {
          close(p.getX(i)-src.getX(i),target[0]-center[0],"face X");
          close(p.getY(i)-src.getY(i),target[1]-center[1],"face Y");
          close(p.getZ(i)-src.getZ(i),target[2]-center[2],"face Z");
          close(j===0?-n.getX(i):n.getZ(i),1,"face normal",.0001);
        }
      }
      if(offer.article==="CHLFT20-20LSWPC") {
        const second=adaptChlftStepMesh(input,pump.id,model.referenceStepHash,bounds,ports);
        assert.equal(geoHash(result),geoHash(second)); assert.notEqual(result.getAttribute("position").array,second.getAttribute("position").array);
        assert.equal(adaptChlftStepMesh(input,pump.id,"unknown",bounds,ports),undefined);
        assert.equal(adaptChlftStepMesh(input,pump.id,model.referenceStepHash,bounds,ports,true),undefined);
        const wrong=input.clone(); wrong.getAttribute("position").setX(0,999);
        assert.equal(adaptChlftStepMesh(wrong,pump.id,model.referenceStepHash,bounds,ports),undefined);
        second.dispose();wrong.dispose();
      }
      result.dispose();count++;
    }
    assert.equal(geoHash(input),before);
    input.dispose();
  }
  assert.equal(count,102);assert.equal(directCount,12);
});

