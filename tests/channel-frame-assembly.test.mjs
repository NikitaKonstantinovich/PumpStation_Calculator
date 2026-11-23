import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {Mesh,MeshBasicMaterial,DoubleSide,Raycaster,Vector3} from 'three';
import {pump,inputs} from './fixtures/channel-frame.mjs';
const bundled=await build({stdin:{resolveDir:fileURLToPath(new URL('../',import.meta.url)),contents:`
 export * from './app/model-editor/channel-frame-assembly';
 export {applyChannelFrame} from './app/model-editor/channel-frame';
 export {calculateChannelFrame} from './app/frame-calculation/channel';
 export {normalizeEditor,mergeAssembly,createHistory,execute,undo,redo} from './app/model-editor/model';
 export {componentObject,componentRenderState,sameComponentGeometry,updateComponentAppearance,disposeObject} from './app/model-editor/geometry';
 export {snapGeometry} from './app/model-editor/snap-geometry';
 export {cadContents} from './app/cad-export';
 export {channelMemberGeometry} from './app/model-editor/channel-frame-renderer';
 `},bundle:true,platform:'node',format:'esm',write:false});
const api=await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].contents).toString('base64')}`);
function fixture(){
 const c={id:'frame',name:'Frame',kind:'frame',position:[0,0,0],rotation:[0,0,0],hidden:false,locked:false,opacity:1,ports:[],sourceNote:'test',parameters:{length:1,width:1,height:1,diameter:0,routeOffset:0}};
 api.applyChannelFrame(c,api.calculateChannelFrame([pump],inputs).geometry,'blue','test');return c;
}
const assembly=c=>({version:1,sourceFingerprint:'test',components:[c]});

test('vertical support pairs open away from every pump in both circuits, including rendered meshes and CAD',()=>{
 const vertical={...pump,type:'vertical_multistage',count:2,spacing:{...pump.spacing,mm:800},mounting:{...pump.mounting,flangeFaceToFaceMm:600,flangeSource:'verified fixture'}};
 const result=api.calculateChannelFrame([vertical,{...vertical,id:'second',circuit:2,count:1}],{...inputs,cabinetSeparate:true,spacings:[vertical.spacing,vertical.spacing]});
 assert.equal(result.geometryStatus,'ready',JSON.stringify(result.issues));const g=result.geometry,c=fixture();api.applyChannelFrame(c,g,'blue','test');
 const material=new MeshBasicMaterial({side:DoubleSide});
 for(const p of g.pumps){
  const pair=g.members.filter(m=>m.id.startsWith(p.id+'-support-'));assert.deepEqual(pair.map(m=>m.opening),[-1,1]);
  for(const m of pair){
   const geometry=api.channelMemberGeometry(g,m),mesh=new Mesh(geometry,material),b=g.profile.width;
   // A horizontal approach from outside reaches the inner web only after
   // passing through the open profile, rather than meeting a wall immediately.
   const origin=new Vector3((m.start+m.end)/2,g.heightMm/2,-(m.cross+(m.opening===1?b+5:-5)));
   const hit=new Raycaster(origin,new Vector3(0,0,m.opening)).intersectObject(mesh)[0];
   assert(hit&&Math.abs(hit.distance-(5+b-g.profile.web))<.001,m.id);
   geometry.dispose();
  }
 }
 material.dispose();
 const old=structuredClone(c);old.channelFrame.revision='legacy';old.channelFrame.members.forEach(m=>{if(m.id.includes('-support-'))m.opening=1;});
 const saved=api.normalizeEditor({version:1,assembly:api.mergeAssembly(assembly(old),assembly(c))}).assembly;
 assert.deepEqual(saved.components[0].channelFrame.members,g.members);
 const exported=api.cadContents(saved).instances;
 for(const m of g.members)assert.deepEqual(exported.find(i=>i.pieceId===m.id).geometry.member,m);
});

test('frame pieces retain their selection, visibility and opacity through storage, undo and composition refresh',()=>{
 const initial=fixture(),geometry=structuredClone(initial.channelFrame);
 let c=api.setChannelFramePiece(initial,'pump-row-0',{hidden:true});c=api.setChannelFramePiece(c,'front',{opacity:.3});
 const saved=api.normalizeEditor({version:1,assembly:assembly(c),selectedId:c.id,selectedPieceId:'front'});
 assert.deepEqual(saved.assembly.components[0].channelFrameAssembly,c.channelFrameAssembly);assert.equal(saved.selectedPieceId,'front');
 assert.deepEqual(c.channelFrame,geometry);
 const merged=api.mergeAssembly(saved.assembly,assembly(fixture())).components[0];assert.deepEqual(merged.channelFrameAssembly,c.channelFrameAssembly);
 let history=api.execute(api.createHistory(assembly(initial)),assembly(c));history=api.undo(history);assert.equal(history.present.components[0].channelFrameAssembly,undefined);
 history=api.redo(history);assert.deepEqual(history.present.components[0].channelFrameAssembly,c.channelFrameAssembly);
 const parsed=api.parseChannelFrameAssembly({version:1,hiddenPieceIds:['front','missing','front'],pieceOpacities:{front:.4,rear:NaN,left:3,missing:.5}},geometry);
 assert.deepEqual(parsed,{version:1,hiddenPieceIds:['front'],pieceOpacities:{front:.4}});
});

test('each rendered channel has independent appearance; toggles preserve meshes and remove hidden drilling snaps',()=>{
 const before=fixture(),next=api.setChannelFramePiece(api.setChannelFramePiece(before,'pump-row-0',{hidden:true}),'front',{opacity:.3});
 const a=assembly(before),object=api.componentObject(a,before),pieces=new Map();object.traverse(o=>{if(o.userData.pieceId)pieces.set(o.userData.pieceId,o);});
 assert.equal(pieces.size,before.channelFrame.members.length);
 assert.equal(new Set([...pieces.values()].map(o=>o.material)).size,pieces.size);
 assert(api.sameComponentGeometry(api.componentRenderState(a,before),api.componentRenderState(assembly(next),next)));
 api.updateComponentAppearance(object,next,before);
 assert.equal(pieces.get('pump-row-0').visible,false);assert.equal(pieces.get('front').material.opacity,.3);assert.equal(pieces.get('rear').material.opacity,1);
 api.updateComponentAppearance(object,{...next,opacity:.5},next);assert.equal(pieces.get('front').material.opacity,.15);
 api.updateComponentAppearance(object,before,{...next,opacity:.5});assert.equal(pieces.get('pump-row-0').visible,true);assert.equal(pieces.get('front').material.opacity,1);
 const hiddenIds=before.channelFrame.holes.filter(h=>h.memberId==='pump-row-0').map(h=>h.id),snaps=api.snapGeometry(assembly(next),[]);
 assert(hiddenIds.length);assert(!snaps.points.some(p=>hiddenIds.some(id=>p.id.includes(id))));
 assert(snaps.points.some(p=>p.id.includes('pump-1-0-hole-2')));
 api.disposeObject(object);
});

test('CAD exports channels under one frame subassembly with stable part IDs and per-part visibility',()=>{
 const c=api.setChannelFramePiece(fixture(),'front',{hidden:true}),instances=api.cadContents(assembly(c)).instances;
 assert.equal(instances.length,c.channelFrame.members.length);
 assert.deepEqual(instances.map(p=>p.pieceId),c.channelFrame.members.map(m=>m.id));
 assert(instances.every(p=>p.subassembly?.id==='frame'&&p.subassembly.name===c.name));
 assert.equal(instances.filter(p=>p.hidden).length,1);assert(instances.find(p=>p.pieceId==='front').hidden);
 assert(instances.every(p=>p.geometry.kind==='channel-member'));
});
