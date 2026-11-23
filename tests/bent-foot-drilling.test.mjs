import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {load,json} from './fixtures/station-specification.mjs';
const {supportHoles,holesOverlap}=await load('frame-calculation/layout');
const {bentFrameFootSeat}=await load('frame-calculation/bent-foot-seats');
const {supportCount}=await load('frame-calculation/catalog');
const frames=(await json('data/frame-catalog-import.json')).items;
const compiled=await build({stdin:{resolveDir:fileURLToPath(new URL('../',import.meta.url)),contents:'export {drilledFrameGeometry} from "./app/model-editor/frame-renderer"; export {STLLoader} from "three/addons/loaders/STLLoader.js"; export * from "three";'},bundle:true,platform:'node',format:'esm',write:false});
const g=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].text).toString('base64'));

test('3/4/5 mm bent frames drill lower feet at their native elevation and retain rounded corners',async()=>{
 for(const thickness of [3,4,5])for(const length of [600,1800,2000]){
  const v=frames.find(i=>i.id===`bent-frame-410-${length}-${thickness}-blue`).fields.find(f=>f.column==='FRAME_VARIANT').value;
  const seat=bentFrameFootSeat(v),layout={lengthMm:length,holes:[],pumps:[],stands:[],issues:[]};
  const holes=supportHoles(layout,supportCount(length),11,v);assert.equal(holes.length,supportCount(length));
  assert(holes.every(h=>h.face==='foot'&&Math.abs(h.y)>205));
  assert.equal(holesOverlap(holes[0],{...holes[0],face:'top'}),false);
  const bytes=await readFile(new URL('../public'+v.stl,import.meta.url));
  const raw=new g.STLLoader().parse(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)),original=raw.attributes.position.array.slice();
  const drilling={version:1,top:v.boundsMm[4],thickness,holes:holes.map(h=>({id:h.id,owner:h.owner,point:[h.y,seat.top,length/2-h.x],diameter:h.diameterMm}))};
  const drilled=g.drilledFrameGeometry(raw,drilling);
  assert.deepEqual(raw.attributes.position.array,original);
  for(let i=0;i<3;i++){assert(Math.abs(drilled.boundingBox.min.getComponent(i)-v.boundsMm[i])<.001);assert(Math.abs(drilled.boundingBox.max.getComponent(i)-v.boundsMm[i+3])<.001);}
  const material=new g.MeshBasicMaterial({side:g.DoubleSide}),mesh=new g.Mesh(drilled,material),native=new g.Mesh(raw,material);mesh.updateMatrixWorld();native.updateMatrixWorld();
  const hits=(object,x,y,z)=>new g.Raycaster(new g.Vector3(x,y+1,z),new g.Vector3(0,-1,0),0,thickness+2).intersectObject(object);
  for(const h of drilling.holes){const [x,y,z]=h.point;assert.equal(hits(mesh,x,y,z).length,0,h.id);assert(hits(mesh,x+7,y,z).length>=2,h.id+' bearing surface');}
  // The source foot's outer corner is rounded. Drilling must not fill its cutout.
  for(const side of [-1,1])for(const end of [-1,1]){
   const x=side*(seat.outer-.2),z=end*(length/2-.2);
   assert.equal(hits(native,x,seat.top,z).length,0);assert.equal(hits(mesh,x,seat.top,z).length,0);
  }
  // The former support row remains an unperforated upper deck.
  assert(hits(mesh,175,v.boundsMm[4],length/2-30).length>=2);
  raw.dispose();drilled.dispose();material.dispose();
 }
});
