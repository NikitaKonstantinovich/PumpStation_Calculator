import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { DoubleSide, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from "three";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { loadTs } from "./load-ts.mjs";

const root = new URL("../",import.meta.url);
const load=name=>loadTs(new URL("app/"+name+".ts",root));
const {smartCabinetMount}=await load("frame-calculation/smart-cabinet");
const {smartCabinetJoints}=await load("frame-calculation/smart-cabinet-hardware");
const dimensions=widthMm=>({widthMm,heightMm:widthMm,depthMm:200});
const { applySmartStandMount, smartStandAssets } = await loadTs(new URL("app/model-editor/smart-stand-geometry.ts",root));
const { drilledFrameGeometry } = await loadTs(new URL("app/model-editor/frame-renderer.ts",root));
const { parseFrameDrilling } = await loadTs(new URL("app/model-editor/frame-drilling.ts",root));
const { frameHardwareObject,frameProfileObject } = await loadTs(new URL("app/model-editor/frame-hardware-renderer.ts",root));

function intersects(geometry,point,axis,travel) {
  const mat=new MeshBasicMaterial({side:DoubleSide});
  const hit=new Raycaster(new Vector3(...point),new Vector3(...axis),0,travel).intersectObject(new Mesh(geometry,mat)).length>0;
  mat.dispose();return hit;
}
test("both native SMART stands retain their slots, three stock holes and a genuine through-hole in the upright after machining",async()=>{
  for (const [side,asset] of Object.entries(smartStandAssets)) {
    const bytes=await readFile(new URL("public"+asset.meshUrl,root));
    assert.equal(createHash("sha256").update(bytes).digest("hex"),asset.meshHash);
    const original=new STLLoader().parse(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
    const sign=side==="left"?-1:1, centerZ=sign*21, column=side==="left"?-200:200;
    for(const [x,,z] of asset.mountingPoints){
      assert.equal(intersects(original,[x,-1,z],[0,1,0],5),false);
      assert.equal(intersects(original,[x+5,-1,z],[0,1,0],5),true);
    }
    for(const [,y,z] of asset.cabinetPoints){
      assert.equal(intersects(original,[-1,y,z],[1,0,0],5),false);
      assert.equal(intersects(original,[-1,y+6.2,z],[1,0,0],5),true);
    }
    for(const diameter of [9,11.5]){
      const plan={levelsMm:[1144,1479],standColumnsMm:[-200,200],newHoles:[{side,columnMm:column,heightMm:1144,diameterMm:diameter}]};
      const c={id:"frame-stand-"+side,ports:[]};
      const selected=applySmartStandMount(c,asset,side,plan,value=>centerZ+value-column);
      assert.deepEqual(selected,[[0,1144,centerZ],[0,1479,centerZ]]);
      assert.ok(parseFrameDrilling(c.frameDrilling));
      assert.equal(intersects(original,[-1,1144,centerZ],[1,0,0],5),true);
      const cut=drilledFrameGeometry(original,c.frameDrilling);
      for (const [dy,dz] of [[0,0],[0,diameter/2-.25],[diameter/2-.25,0]]) assert.equal(intersects(cut,[-1,1144+dy,centerZ+dz],[1,0,0],5),false);
      assert.equal(intersects(cut,[-1,1144+diameter/2+.25,centerZ],[1,0,0],5),true);
      assert.equal(intersects(cut,[-1,1479,centerZ],[1,0,0],5),false);
      cut.dispose();
    }
    original.dispose();
  }
});
test("the cabinet joint renders one 12 mm washer, a 13 mm rivet head and a 9 mm installed rivet body",()=>{
  const plan=smartCabinetMount(dimensions(400),560,"bent");
  const joint=smartCabinetJoints(plan,[]).cabinet.hardware;
  const group=frameHardwareObject({frameHardware:{...joint,centers:[[0,0,0]]}});
  assert.equal(group.children.length,5);
  for(const [i,diameter] of [[2,12],[3,13],[4,9]]){
    const mesh=group.children[i];
    mesh.geometry.computeBoundingBox();
    const b=mesh.geometry.boundingBox;
    assert.ok(Math.abs(b.max.y-b.min.y-diameter)<.001);
  }
  for(const c of group.children){c.geometry.dispose();c.material.dispose();}
});

const {addFrameStands}=await load("model-editor/frame-assemblies");
const {addChannelCabinet}=await load("model-editor/channel-frame");
const {fitVerticalCabinet}=await load("frame-calculation/vertical-channel-cabinet");
const {channelCabinetForWidth}=await load("frame-calculation/channel-cabinet");
const {smartCabinetBody}=await load("smart-cabinet-mounting");
const {composeValvePose}=await load("model-editor/valve-controls");
const world=(c,point)=>composeValvePose(c,{position:point,rotation:[0,0,0]}).position;
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,`${a} != ${b}`);
const baseFrame=()=>({id:"frame",kind:"frame",meshUrl:"/frame.stl",position:[0,0,0],rotation:[0,0,0],bounds:[-220,0,-450,220,50,450],ports:[]});
const kit=(diameter,joint,clamp,sheet)=>({version:1,diameter,joint,clamp,sheet,washer:1.6,head:joint==="through"?0:1,supportLift:joint==="through"?0:1,
  length:35,hole:diameter+3,headDiameter:14,tail:5,nut:joint==="through"?5:undefined});
function bentAssembly(size,spacing,turn,known=true,pinnedOnly=false){
  const plan=known?smartCabinetMount(dimensions(size),spacing,"bent"):undefined;
  if(plan){
    smartCabinetJoints(plan,[]);
    if(plan.mode==="profiles")plan.standFastening=kit(8,"through",2,3);
  }
  const stands=[{x:450-spacing/2,y:0},{x:450+spacing/2,y:0}];
  const layout={lengthMm:900,smartStands:true,cabinetMount:plan,stands,holes:[],pumps:[]};
  const cabinet={equipmentId:known?"SMART-2-1,6-2,2":"unverified",option:"controlCabinet",quantity:1,...(!pinnedOnly?{cabinetDimensions:dimensions(size)}:{})};
  const rows=Object.entries(smartStandAssets).map(([side,a])=>({assemblyRole:"frame/stand-"+side,equipmentId:a.componentId,quantity:1,name:side}));
  const p={entities:{"station-spec":{items:[cabinet,...rows],frameCalculation:{layout,variant:{widthMm:410,thicknessMm:4},parts:[],issues:[],rules:{standPitchMm:200}}}}};
  return {plan,...addFrameStands({components:[baseFrame()]},p,turn)};
}
function mounts(components,prefix){
  return components.filter(c=>c.id.startsWith(prefix)).flatMap(c=>c.frameHardware.centers.map(p=>world(c,p)));
}
function checkActualHoleSpan(stands,spacing){
  const bases=stands.map(c=>world(c,c.ports.find(p=>p.id==="base-0").point));
  close(Math.abs(bases[1][2]-bases[0][2]),spacing);
  const centers=stands.map(c=>{
    const asset=Object.values(smartStandAssets).find(a=>a.sourceHash===c.cadSource.hash);
    const bores=[...asset.cabinetPoints.map(point=>({point,diameter:asset.cabinetBoreMm})),...(c.frameDrilling?.holes??[])];
    return c.ports.filter(p=>p.id.startsWith("cabinet-")).map(p=>{
      const matching=bores.filter(h=>Math.hypot(...h.point.map((v,i)=>v-p.point[i]))<=(h.diameter-8)/2+.001);
      assert.equal(matching.length,1);
      return world(c,matching[0].point);
    });
  });
  for(const row of [0,1]){
    const pitch=Math.abs(centers[1][row][2]-centers[0][row][2]);
    assert.ok(pitch>=560-1e-6,`Physical hole spacing ${pitch} mm with a ${spacing} mm base grid`);
  }
}
test("both SMART bodies sit on two profiles with actual stand-hole centres at least 560 mm apart on bent frames",()=>{
  for(const size of [400,500])for(const turn of [false,true])for(const spacing of [560,561,562,620]){
    const {plan,components}=bentAssembly(size,spacing,turn,true,turn);
    assert.equal(plan.mode,"profiles");
    const cabinet=components.find(c=>c.id==="frame-cabinet"),stands=components.filter(c=>c.frameMount?.role.startsWith("stand-"));
    assert.equal(cabinet.cadSource.hash,smartCabinetBody(size,size,200).sourceHash);
    assert.equal(stands.length,2);
    checkActualHoleSpan(stands,spacing);
    assert.equal(components.filter(c=>c.frameProfile).length,2);
    const axes=mounts(components,"frame-hardware-cabinet-"),standAxes=mounts(components,"frame-hardware-profile-");
    assert.equal(axes.length,4);
    assert.equal(standAxes.length,4);
    const closeAxis=(p,axes)=>assert.ok(axes.some(q=>Math.hypot(q[1]-p[1],q[2]-p[2])<1e-5),JSON.stringify({p,axes}));
    for(const port of cabinet.ports)closeAxis(world(cabinet,port.point),axes);
    for(const stand of stands){
      const [base1,base2,...ports]=stand.ports;
      close(Math.abs(world(stand,base1.point)[0]-world(stand,base2.point)[0]),200);
      close(world(stand,base1.point)[1],51.5);
      for(const p of ports){
        const point=world(stand,p.point);
        closeAxis(point,standAxes);
        close(Math.abs(point[0]-world(cabinet,cabinet.ports[0].point)[0]),20);
      }
    }
    assert.equal(stands.flatMap(s=>s.frameDrilling?.holes??[]).length,plan.newHoles.length);
  }
});
test("both channel orientations retain 560 mm between physical stand holes and align the cabinet and both profile rows",()=>{
  for(const size of [400,500])for(const side of ["suction","discharge"])for(const spacing of [560,561,562,620]){
    const data=channelCabinetForWidth("selected",size,size,200,true);
    const {cabinet,adapter}=fitVerticalCabinet(data,[450-spacing/2,450+spacing/2]);
    assert.ok(adapter);
    cabinet.side=side;
    const frame={...baseFrame(),channelFrame:{cabinet,revision:"fixture",heightMm:80,cabinetAdapter:adapter}};
    const {components}=addChannelCabinet({components:[frame]},{entities:{"station-spec":{}}});
    const body=components.find(c=>c.frameMount?.role==="cabinet"),stands=components.filter(c=>c.frameMount?.role.startsWith("stand-"));
    assert.equal(body.cadSource.hash,smartCabinetBody(size,size,200).sourceHash);
    const cabPoints=body.ports.map(p=>world(body,p.point));
    const standPoints=stands.flatMap(c=>c.ports.filter(p=>p.id.startsWith("cabinet-")).map(p=>world(c,p.point)));
    checkActualHoleSpan(stands,spacing);
    assert.equal(cabPoints.length,4);assert.equal(standPoints.length,4);
    close(Math.abs(cabPoints[0][0]-standPoints[0][0]),20);
    const rows=components.filter(c=>c.frameProfile);
    assert.equal(rows.length,2);
    const holes=rows.flatMap(c=>[...c.frameProfile.holes,...c.frameProfile.roundHoles.map(h=>h.centerMm)].map(z=>world(c,[0,0,z])));
    for(const point of [...standPoints,...cabPoints])assert.ok(holes.some(q=>Math.hypot(q[1]-point[1],q[2]-point[2])<1e-5));
  }
});
test("both SMART profile meshes and exported CAD have separate round seats with intact metal under the complete rivet flange",async()=>{
  const {cadContents}=await load("cad-export");
  for(const size of [400,500]){
    const assembly=bentAssembly(size,560,false);
    const instances=cadContents(assembly).instances;
    assert.equal(instances.filter(i=>i.geometry.kind==="rivet-nut"&&i.geometry.nominalMm===6).length,4);
    assert.equal(instances.filter(i=>i.geometry.kind==="hex"&&i.geometry.nominalMm===6).length,0);
    for(const c of assembly.components.filter(c=>c.frameProfile)){
      const g=frameProfileObject(c),web=g.children[0].geometry;
      const p=c.frameProfile;
      assert.deepEqual(p.roundHoles.map(h=>h.centerMm).sort((a,b)=>a-b),size===400?[147.5,482.5]:[62.5,497.5]);
      assert.deepEqual(instances.find(i=>i.componentId===c.id).geometry.roundHoles,p.roundHoles);
      for(const h of p.roundHoles)for(let angle=0;angle<2*Math.PI;angle+=Math.PI/12){
        const at=r=>[-1,r*Math.sin(angle),h.centerMm+r*Math.cos(angle)];
        assert.equal(intersects(web,at(4.35),[1,0,0],4),false);
        assert.equal(intersects(web,at(4.65),[1,0,0],4),true);
        assert.equal(intersects(web,at(6.45),[1,0,0],4),true);
      }
      for(const child of g.children){child.geometry.dispose();child.material.dispose();}
    }
  }
});
test("a different SMART enclosure with the same dimensions keeps its envelope and has no IEK bolt grid on either frame",()=>{
  const assertEnvelope=({components})=>{
    const body=components.find(c=>c.frameMount?.role==="cabinet");
    assert.equal(body.sourceKey,"cabinet-envelope");assert.equal(body.cadSource,undefined);assert.deepEqual(body.ports,[]);
    assert.equal(components.filter(c=>c.frameMount?.role.startsWith("stand-")).length,2);
    assert.equal(components.filter(c=>c.id.startsWith("frame-hardware-cabinet-")||c.frameProfile).length,0);
  };
  assertEnvelope(bentAssembly(400,560,false,false));
  const data=channelCabinetForWidth("other",400,400,200,"stands-only");
  const stale=channelCabinetForWidth("selected",400,400,200,true).nativeParts.find(p=>p.role==="cabinet");
  data.nativeParts.push(stale);
  const frame={...baseFrame(),channelFrame:{cabinet:{x:300,y:0,data},revision:"fixture",heightMm:80}};
  assertEnvelope(addChannelCabinet({components:[frame]},{entities:{"station-spec":{}}}));
});
test("saved SMART stands retain drilling and snap quadrants on the upright sheet",async()=>{
  const {normalizeEditor}=await load("model-editor/model"),{snapGeometry}=await load("model-editor/snap-geometry");
  const original=bentAssembly(400,560,true);
  const editor=normalizeEditor(JSON.parse(JSON.stringify({version:1,assembly:{version:1,components:original.components}})),false);
  const stand=editor.assembly.components.find(c=>c.frameMount?.role==="stand-left");
  assert.deepEqual(stand.frameDrilling,original.components.find(c=>c.id===stand.id).frameDrilling);
  const circles=snapGeometry({components:[stand]}).circles.filter(c=>c.id.includes("/hole/"));
  assert.equal(circles.length,stand.frameDrilling.holes.length);
  for(const circle of circles){close(circle.u[0],0);close(circle.v[0],0);close(circle.radius,4.5);}
});
test("only the two native PSs2 stand solids use galvanized steel even on a coloured frame",async()=>{
  const {material}=await load("model-editor/geometry");
  for(const frameColor of ["red","blue"])for(const side of ["left","right"]){
    const c={kind:"equipment",frameMount:{role:"stand-"+side},opacity:.7,frameColor};
    const zinc=material({...c,cadSource:{hash:smartStandAssets[side].sourceHash}});
    assert.equal(zinc.color.getHex(),0xb8bdc0);assert.equal(zinc.metalness,.65);assert.equal(zinc.roughness,.48);
    assert.equal(zinc.opacity,.7);zinc.dispose();
    const ordinary=material(c);assert.equal(ordinary.color.getHex(),frameColor==="red"?0xa31720:0x005293);ordinary.dispose();
  }
});

