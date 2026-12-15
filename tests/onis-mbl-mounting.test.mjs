import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readLocalCad} from './local-cad-assets.mjs';
import {DoubleSide,Mesh,MeshBasicMaterial,Raycaster,Vector3} from 'three';
import {STLLoader} from 'three/addons/loaders/STLLoader.js';
import {catalogMounting} from '../services/local-storage/node-mountings.mjs';
import {load,fixture,resources,json} from './fixtures/station-specification.mjs';
const data=await json('data/onis-mbl-dwg-mounts.json');
const fasteners=await json('data/onis-mbl-fasteners-reviewed.json');
const model=await load('model-editor/model'),calc=await load('frame-calculation/project');
const {preparedPumpCadModel}=await load('model-editor/prepared-pump-cad');
const {cadFlangeMount,measuredFlangeSeat}=await load('model-editor/cad-flange-mount');
const {pumpVibrationDrilling}=await load('pump-vibration-drilling');
const {reviewedChannelMount}=await load('frame-calculation/channel-mountings');
const {withFramePrices}=await load('frame-calculation/catalog-prices');
const close=(a,b)=>assert(Math.abs(a-b)<.01,`${a} != ${b}`);
const args=r=>({variant:{id:r.variantId,designation:r.designation,manufacturer_article:r.article},model:{id:r.modelId},motor:r.motor,manufacturer:r.manufacturer,series:r.series});
function pumpFor(row){
 const entry=data.models[row.variantId];
 return {...resources.pumps[0],id:row.variantId,manufacturer:'ONIS',series:'MBL',model:entry.model,article:entry.article,
  execution:entry.execution,power:entry.powerKw,frequencyHz:entry.frequencyHz,type:'end_suction',weightKg:150,mounting:catalogMounting(args(row))};
}

test('37 exact MBL executions retain STEP grids and distinguish the owner clamp assumption from factory data',()=>{
 assert.equal(data.rows.length,37);assert.equal(Object.keys(data.models).length,37);
 for(const row of data.rows){
  const pump=pumpFor(row),cad=preparedPumpCadModel(pump),mount=calc.readMounting(pump.mounting.frameV1);
  assert.equal(cad.profile.sourceHash,row.mounting.cad.sourceHash,row.designation);
  assert.equal(cad.scope,'drawing_reference');assert(mount);
  assert.equal(pump.mounting.frameAssessment.version,fasteners.version);
  assert.equal(mount.holes.length,4);assert.equal(mount.boltDiameterMm,12);assert.equal(mount.clampHeightMm,12);
  assert.equal(pump.mounting.frameAssessment.fastenerBasis,'owner_approved_assumption');
  assert.match(mount.fastenerSource,/допущение, а не заводской размер/);
  assert.equal(reviewedChannelMount(pump,mount).target,'feet');
  assert.equal(preparedPumpCadModel({...pump,series:'MBL (2026)'}),undefined);
  assert.equal(preparedPumpCadModel({...pump,article:'other'}),undefined);
  assert.equal(catalogMounting({...args(row),motor:{...row.motor,power_kw:999}}),undefined);
  const altered=structuredClone(row.mounting);altered.holes[0].x+=1;
  assert.equal(calc.readMounting(altered),null);
 }
});

test('every MBL foot and nozzle bolt axis passes through the corresponding bore in its browser mesh',async()=>{
 const material=new MeshBasicMaterial({side:DoubleSide}),loader=new STLLoader();
 for(const row of data.rows){
  const p=data.models[row.variantId].profile;
   const bytes=await readLocalCad('public'+p.meshUrl);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),p.meshHash);
  const geometry=loader.parse(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
  const mesh=new Mesh(geometry,material);mesh.updateMatrixWorld();
  for(const port of p.ports){
   const d=p.drilling[port.id],mount=cadFlangeMount(p.sourceHash,port),seat=measuredFlangeSeat(p.sourceHash,port);
   assert.equal(mount.holes.length,d.holes);assert.equal(seat.holes,d.holes);close(seat.circle,d.boltCircleMm);
   assert.equal(pumpVibrationDrilling(row.variantId,port.id).holes,d.holes);
   assert.equal(cadFlangeMount(p.sourceHash,{...port,point:port.point.map(v=>v+1)}),undefined);
   const axis=new Vector3(...mount.axis),face=new Vector3(...mount.face);
   const cast=point=>new Raycaster(point.clone().addScaledVector(axis,1),axis.clone().negate(),0,mount.thickness+2).intersectObject(mesh);
   for(const center of mount.holes){
    const hole=new Vector3(...center),towardBore=face.clone().sub(hole).normalize();
    assert.equal(cast(hole).length,0,row.designation+' '+port.id+' bolt axis');
    const shell=cast(hole.clone().addScaledVector(towardBore,d.holeDiameterMm/2+1));
    assert(shell.some(hit=>Math.abs(hit.distance-1)<.05),row.designation+' flange front');
    assert(shell.some(hit=>Math.abs(hit.distance-1-mount.thickness)<.05),row.designation+' flange back');
    close(seat.thickness,new Vector3(...port.point).sub(face).dot(axis)+mount.thickness);
   }
  }
  for(const [i,[x,y,z]] of row.mounting.cad.pointsMm.entries()){
   const ray=(a,b)=>new Raycaster(new Vector3(a,b,z-.1),new Vector3(0,0,1),0,12.2).intersectObject(mesh);
   assert.equal(ray(x,y).length,0,row.designation+' '+i);
   assert(ray(x+row.mounting.holes[i].diameterMm/2+1,y).length>=2,row.designation+' foot material');
  }
  geometry.dispose();
 }
 material.dispose();
});

test('all 37 MBL pump pairs sit on the frame with exactly coaxial mounting holes',()=>{
 for(const row of data.rows){
  const pump=pumpFor(row),project=fixture();
  Object.assign(project.entities['system-input'],{selectedPumpId:pump.id,workingPumpCount:2,reservePumpCount:0});
  Object.assign(project.entities['station-settings'],{stationType:'utility',membraneTank:false,cabinetSeparate:true});
  const profile=data.models[pump.id].profile;
  for(const side of ['suction','discharge'])project.entities['station-collectors'][side].configuration={primary:{spacing:Math.ceil(profile.bounds[4]-profile.bounds[1])+150,spacingStatus:'confirmed'}};
  const work={original:project,next:project,resources:{...resources,pumps:[pump]},reasons:[]};
  const state=calc.beginFrame(work);
  calc.selectFrameConstruction(state);calc.placeFrame(state);calc.selectFrameVariant(state);calc.frameParts(state);
  const next=calc.finishFrame(state).next;
  assert(state.result.channel?.geometry,row.designation+' '+JSON.stringify(state.result.issues));
  const assembly=model.buildAssembly(next,[pump],{version:1,profiles:{}});
  const installed=assembly.components.filter(c=>c.kind==='pump');assert.equal(installed.length,2);
  for(const [index,component] of installed.entries()){
   assert.equal(component.cadSource.hash,profile.sourceHash);
   const holes=state.result.layout.holes.filter(h=>h.owner===`pump-1-${index}`);
   assert.equal(holes.length,4);
   const ports=component.ports.filter(p=>p.id.startsWith('frame-foot-'));assert.equal(ports.length,4);
   for(const [i,port] of ports.entries()){
    const point=model.worldPoint(component,port.point);
    close(point[0],holes[i].y);close(point[1],holes[i].x);
    close(point[2],state.result.channel.geometry.heightMm);
   }
  }
 }
});

test('light MBL uses the standard bent frame only when its mounting fits the flat sheet',async()=>{
 const frames=(await json('data/frame-catalog-import.json')).items;
 const frameFasteners=(await json('data/frame-fasteners-import.json')).items;
 const components={...resources.components,items:withFramePrices([...resources.components.items,...frames,...frameFasteners])};
 for(const [name,mass,thickness] of [
  ['MBL 40-125-1.5/2',31,4],['MBL 65-125-4/2',59,5],['MBL 32-200-7.5/2',74,null],['MBL 65-125-4/2',100,null],
 ]){
  const pump={...pumpFor(data.rows.find(row=>row.designation===name)),weightKg:mass};
  const project=fixture();
  Object.assign(project.entities['system-input'],{selectedPumpId:pump.id,workingPumpCount:2,reservePumpCount:0});
  Object.assign(project.entities['station-settings'],{stationType:'utility',membraneTank:false,cabinetSeparate:true});
  for(const side of ['suction','discharge'])project.entities['station-collectors'][side].configuration={primary:{spacing:520,spacingStatus:'confirmed'}};
  const state=calc.beginFrame({original:project,next:project,resources:{...resources,components,pumps:[pump]},reasons:[]});
  calc.selectFrameConstruction(state);calc.placeFrame(state);calc.selectFrameVariant(state);calc.frameParts(state);
  const {next,frameResult:result}=calc.finishFrame(state);
  if(!thickness){
   assert.equal(result.channel?.geometry?.profile.code,'channel-8p',name);
   assert.equal(result.issues.some(i=>i.code==='frame-monobloc-width'),mass<100);
   continue;
  }
  assert.equal(result.variant?.thicknessMm,thickness,name);
  assert.equal(result.channel,undefined);
  const bolts=result.parts.find(p=>p.id==='frame/pump-1-bolts');
  const rivets=result.parts.find(p=>p.id==='frame/pump-1-rivets');
  assert.equal(bolts.fastening?.diameter,12);
  assert.equal(rivets.quantity,8);
  assert.match(rivets.source,/согласованному допущению/);
  assert.equal(result.status,'incomplete');
  assert(result.issues.some(i=>i.code==='pump-mounting-reference'&&i.blocking));
  const assembly=model.buildAssembly(next,[pump],{version:1,profiles:{}});
  const frame=assembly.components.find(c=>c.id==='frame');
  assert.equal(frame.frameDrilling.holes.filter(h=>h.owner.startsWith('pump-')).length,8);
  for(const [index,component] of assembly.components.filter(c=>c.kind==='pump').entries()){
   const owner=`pump-1-${index}`,feet=component.ports.filter(p=>p.id.startsWith('frame-foot-'));
   assert.equal(feet.length,4);
   for(const [i,foot] of feet.entries()){
    const bore=frame.frameDrilling.holes.find(h=>h.id===`${owner}/hole-${i}`);
    assert.equal(bore.diameter,16);
    const [x,y,z]=model.worldPoint(component,foot.point),[fx,fy,fz]=model.worldPoint(frame,bore.point);
    close(x,fx);close(y,fy);close(z,fz+bolts.fastening.head);
   }
  }
 }
});

test('all 143 MBL executions select through bolts, one nut and two washers per actual foot hole',()=>{
 assert.equal(fasteners.rows.length,143);
 assert.equal(fasteners.rows.filter(r=>r.series==='MBL').length,44);
 const components={...resources.components,items:withFramePrices(resources.components.items)};
 for(const row of fasteners.rows){
  // Exercise both the first channel profile and the thickest flange.
  const large=row.layout==='2026-large',mass=large?1100:100;
  const pump={...resources.pumps[0],id:row.variantId,manufacturer:row.manufacturer,series:row.series,
   model:row.designation,execution:row.designation,article:row.article,power:row.motor.power_kw,
   frequencyHz:row.motor.frequency_hz,type:'end_suction',weightKg:mass,mounting:catalogMounting(args(row))};
  const project=fixture(),count=2,holes=large?8:4;
  assert.equal(pump.mounting.frameV1.holes.length,holes);
  Object.assign(project.entities['system-input'],{selectedPumpId:pump.id,workingPumpCount:count,reservePumpCount:0});
  Object.assign(project.entities['station-settings'],{stationType:'utility',membraneTank:false,cabinetSeparate:true});
  for(const side of ['suction','discharge'])project.entities['station-collectors'][side].configuration={primary:{spacing:row.channel.bodyBounds.maxX-row.channel.bodyBounds.minX+150,spacingStatus:'confirmed'}};
  const state=calc.beginFrame({original:project,next:project,resources:{...resources,components,pumps:[pump]},reasons:[]});
  calc.selectFrameConstruction(state);calc.placeFrame(state);calc.frameParts(state);
  const channel=state.result.channel;assert(channel?.geometry,row.designation);
  assert.equal(channel.hardwareGroups.length,count,row.designation);
  for(const group of channel.hardwareGroups){
   const h=group.hardware;assert.equal(h.joint,'through');assert.equal(h.diameter,12);assert.equal(h.clamp,12);assert.equal(h.centers.length,holes);
   assert(h.length>=h.clamp+h.sheet+2*h.washer+h.nut+5);
   if(large)assert.equal(h.length,45);
  }
  const hardware=state.result.parts.filter(p=>p.role==='frame-fastener');
  assert(hardware.every(p=>p.specified&&p.unitPriceRub>0),row.designation);
  assert.equal(hardware.find(p=>p.name.startsWith('Болт')).quantity,count*holes);
  assert.equal(hardware.find(p=>p.name.startsWith('Гайка')).quantity,count*holes);
  assert.equal(hardware.find(p=>p.name.startsWith('Шайба')).quantity,2*count*holes);
  assert.equal(catalogMounting({...args(row),series:row.series==='MBL'?'MBL (2026)':'MBL'}),undefined);
 }
});
