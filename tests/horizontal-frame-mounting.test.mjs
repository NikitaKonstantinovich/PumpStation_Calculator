import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {DoubleSide,Mesh,MeshBasicMaterial,Raycaster,Vector3} from 'three';
import {STLLoader} from 'three/addons/loaders/STLLoader.js';
import {build} from 'esbuild';
import {load,fixture,resources,json,parseProjectConfig} from './fixtures/station-specification.mjs';
import {catalogHorizontalInstallation,catalogMounting} from '../services/local-storage/node-mountings.mjs';

const mountings=await json('data/horizontal-frame-mounts.json');
const installation=await json('data/horizontal-pump-installation-reviewed.json');
const native=await json('data/prepared-pump-cad-models.json');
const drawingModels=await json('data/horizontal-pump-drawing-models.json');
const mhFactoryModels=await json('data/onis-mh-factory-models.json');
const frames=await json('data/frame-catalog-import.json'),hardware=await json('data/frame-fasteners-import.json');
const model=await load('model-editor/model'),calc=await load('frame-calculation/project');
const {layoutFrame}=await load('frame-calculation/layout');
const {DEFAULT_FRAME_RULES:rules}=await load('frame-calculation/types');
const root=process.env.PSC_CAD_ROOT_URL?new URL(process.env.PSC_CAD_ROOT_URL):new URL('../../../../',import.meta.url);
const assets=new URL('Equipment/Pumps/PreparedForAssembly/meshes/',root);
const sourceAvailable=existsSync(assets);
const models={...native.models,...mountings.models};
const sources={...resources.components,items:[...resources.components.items,...frames.items,...hardware.items.filter(i=>!/^frame-hardware-bolt-m(?:6-|10-(?:35|40)$)/.test(i.id))]};
const emptyProfiles={version:1,profiles:{}};
const close=(a,b)=>assert(Math.abs(a-b) < 0.02,`${a} vs ${b}`);
const readMesh=url=>{
 const name=url.split('/').at(-1);
 const paths=[new URL('../public'+url,import.meta.url),new URL(name,assets),new URL('frontend/public'+url,root)];
 if(process.env.PROJECT_MODEL_LIBRARY)paths.push(process.env.PROJECT_MODEL_LIBRARY+'/'+name);
 const file=paths.find(path=>existsSync(path));
 assert(file,`Missing pump mesh ${name}`);
 return readFileSync(file);
};

function pumpInput(row,id=row.variantId){
 const m=models[row.variantId];
 assert(m,row.variantId);
 const options={variant:{id,designation:row.designation,manufacturer_article:row.article},
  model:{id:row.modelId},motor:row.motor,manufacturer:row.manufacturer,series:row.series};
 return {options,pump:{...resources.pumps[0],id,manufacturer:m.manufacturer,series:m.series,model:m.model,
  article:m.article,execution:m.execution,power:m.powerKw,frequencyHz:m.frequencyHz,weightKg:35,
  type:row.series==='NIS'?'end_suction':'horizontal_multistage',mounting:catalogMounting(options)}};
}

function reviewedPump(designation){
 const row=installation.rows.find(r=>r.designation===designation);
 assert(row,designation);
 const identity={variant:{id:row.variantId,designation,manufacturer_article:row.article},
  model:{id:row.modelId},motor:row.motor,manufacturer:row.manufacturer,series:row.series};
 return {row,identity,pump:{...resources.pumps[0],...identity,id:row.variantId,type:'horizontal_multistage',
  model:drawingModels.models[row.variantId]?.model??designation,execution:designation,article:row.article,weightKg:35,
  power:row.motor.power_kw,frequencyHz:row.motor.frequency_hz,
  mounting:catalogMounting(identity),spatialData:catalogHorizontalInstallation(identity)?.spatial}};
}

function assembled(row,count=2,bentFrameThickness,pump=pumpInput(row).pump,spacing=330){
 const project=fixture();
 Object.assign(project.entities['system-input'],{selectedPumpId:pump.id,workingPumpCount:count,reservePumpCount:0});
 Object.assign(project.entities['station-settings'],{stationType:'utility',membraneTank:false,bentFrameThickness});
 project.entities['station-collectors'].suction.configuration={primary:{spacing}};
 project.entities['station-collectors'].discharge.configuration={primary:{spacing}};
 const work={original:project,next:project,resources:{...resources,components:sources,pumps:[pump]},reasons:[]};
 const state=calc.beginFrame(work);
 calc.selectFrameConstruction(state);calc.placeFrame(state);calc.selectFrameVariant(state);calc.frameParts(state);
 const next=calc.finishFrame(state).next;
 return {next,pump,result:state.result,assembly:model.buildAssembly(next,[pump],emptyProfiles)};
}

test('MH 10-4 shows M8 at the STEP slots and keeps the conflicting grid out of drilling and export',async()=>{
 const {row,pump}=reviewedPump('MH 10-4');
 const cad=native.models[row.variantId];
 const published={...pump,catalogSource:'pump_catalog_v2',model:cad.model,power:cad.powerKw,frequencyHz:cad.frequencyHz,
  weightKg:18.5,dimensions:{overall_length:448}};
 assert.deepEqual(pump.mounting.fastenersV1,{holeCount:4,holeDiameterMm:10,boltDiameterMm:8,clampHeightMm:3});
 assert.deepEqual(pump.mounting.holePattern.openingMm,[17,10]);
 assert.equal(pump.mounting.frameAssessment.fastenerStatus,'dimensions_ready');
 const {result:current,next:currentProject,assembly}=assembled(null,3,undefined,published,350);
 assert.equal(current.variant.id,'bent-frame-410-1000-4-blue');
 const centers=current.layout.holes.filter(h=>h.owner.startsWith('pump-'));
 assert.equal(centers.length,12);
 assert(centers.every(h=>h.diameterMm===null));
 assert(current.issues.some(i=>i.code==='mounting-reference'&&i.blocking&&/264.*248\.7/.test(i.message)));
 assert(!current.issues.some(i=>i.code==='pump-fasteners'));
 const bolts=current.parts.find(p=>p.id==='frame/pump-1-bolts');
 const rivets=current.parts.find(p=>p.id==='frame/pump-1-rivets');
 assert.deepEqual([bolts.componentId,bolts.quantity,bolts.fastening.clamp],['frame-hardware-bolt-m8-25',12,3]);
 assert.deepEqual([rivets.componentId,rivets.quantity],['frame-hardware-rivkle-23301080055',12]);
 const frame=assembly.components.find(c=>c.kind==='frame');
 assert(!frame.frameDrilling.holes.some(h=>h.owner.startsWith('pump-')));
 const groups=assembly.components.filter(c=>c.id.startsWith('frame-hardware-pump-'));
 assert.equal(groups.length,3);
 const slots=[[248.7,-80,-100],[248.7,80,-100],[388.7,-80,-100],[388.7,80,-100]];
 for(const group of groups){
  const parent=assembly.components.find(c=>c.id===group.frameMount.parentId);
  const hardware=group.frameHardware;
  assert.equal(hardware.previewOnly,true);
  assert.equal(hardware.centers.length,4);
  assert.equal(hardware.parts.bolt.id,bolts.componentId);
  assert.equal(hardware.parts.rivet.id,rivets.componentId);
  hardware.centers.forEach((center,i)=>{
   const seat=model.worldPoint(group,center);
   const contact=model.worldPoint(parent,slots[i]);
   close(seat[0],contact[0]);close(seat[1],contact[1]);close(seat[2],50);
   close(contact[2]-seat[2],hardware.head);
  });
 }
 const restored=model.normalizeEditor(JSON.parse(JSON.stringify({...model.emptyEditor(),assembly}))).assembly;
 const {cadContents}=await load('cad-export');
 const exported=cadContents(restored);
 assert(!exported.instances.some(part=>part.componentId.startsWith('frame-hardware-pump-')));
 assert(exported.warnings.some(message=>message.includes('справочным точкам STEP')));
 const thin=assembled(null,3,'3',published,350);
 assert.equal(thin.result.variant.thicknessMm,3);
 assert.equal(thin.result.parts.find(p=>p.id==='frame/pump-1-rivets').componentId,rivets.componentId);
 assert.equal(thin.assembly.components.filter(c=>c.frameHardware?.previewOnly).length,3);
 const old={...published,mounting:undefined};
 const {result:previous,next:previousProject,assembly:previousAssembly}=assembled(null,3,undefined,old,350);
 assert.equal(previous.variant.id,'bent-frame-410-1100-4-blue');
 assert.equal(previous.estimate.lengthMm,1100);
 assert.equal(previous.status,'incomplete');
 assert.equal(previous.layout.holes.length,0);
 assert.match(previous.estimate.note,/справочным STEP/);
 const blank=previousAssembly.components.find(c=>c.id==='frame');
 assert.equal(blank.equipmentId,previous.variant.id);
 assert.equal(blank.meshUrl,previous.variant.stl);
 assert.equal(blank.frameDrilling,undefined);
 assert.match(blank.sourceNote,/предварительной компоновки/);
 const bodies=previousAssembly.components.filter(c=>c.kind==='pump').map(c=>model.componentBounds(previousAssembly,c));
 const blankBounds=model.componentBounds(previousAssembly,blank);
 close(blankBounds[5],50);
 close(blank.position[0],(Math.min(...bodies.map(b=>b[0]))+Math.max(...bodies.map(b=>b[3])))/2);
 assert(bodies.every(b=>b[1]>=blankBounds[1]&&b[4]<=blankBounds[4]));
 const oldRow=previousProject.entities['station-spec'].items.find(row=>row.option==='frame');
 const currentRow=currentProject.entities['station-spec'].items.find(row=>row.option==='frame');
 assert(oldRow.price>0);
 assert.equal(oldRow.price,previous.variant.price.value);
 assert.equal(currentRow.price,4948.49);
 assert.equal(oldRow.technicalStatus,'incomplete');
 assert.equal(currentRow.technicalStatus,'incomplete');
 const {result:unmatched}=assembled(null,3,undefined,{...old,article:'other'},350);
 assert.equal(unmatched.variant,null);
});

test('reviewed drawing coordinates place the frame holes from the real inlet datum',async()=>{
 const {identity,pump}=reviewedPump('CMI 1-20T-BQCE');
 assert.equal(catalogHorizontalInstallation({...identity,motor:{...identity.motor,power_kw:999}}),undefined);
 assert.equal(catalogHorizontalInstallation({...identity,variant:{...identity.variant,manufacturer_article:'different'}}),undefined);
 const {resolvePumpSpatial}=await load('model-editor/pump-spatial');
 const geometry=resolvePumpSpatial(pump,{bounds:[20,-60,0,310,60,174],ports:[]});
 assert.equal(geometry.info.coordinateSystem,'inlet');
 assert.deepEqual(geometry.ports.map(p=>[p.point,p.axis,p.provisional]),[
  [[0,0,0],[-1,0,0],true],[[88,0,86],[0,0,1],true],
 ]);
 assert.equal(geometry.bounds[4]-geometry.bounds[1],158);
 const {assembly,result}=assembled(null,2,'3',pump);
 assert.equal(result.variant.thicknessMm,3);
 assert.equal(result.layout.holes.filter(h=>h.owner.startsWith('pump-')).length,8);
 const component=assembly.components.find(c=>c.kind==='pump');
 const inlet=model.worldPoint(component,component.ports.find(p=>p.id==='inlet').point);
 const first=result.layout.holes.find(h=>h.owner==='pump-1-0');
 close(first.y-inlet[0],pump.mounting.holePattern.firstRowFromInletMm);
});

test('provisional mounting dimensions can select hardware while drilling remains pending',async()=>{
 const {pumpMountingSection}=await load('node-tools/pump-mounting-card');
 const edh50=reviewedPump('EDH4-50').pump;
 assert.equal(edh50.mounting.frameV1.holes.length,4);
 assert.equal(edh50.mounting.frameV1.drillingRequiresReview,true);
 assert.equal(edh50.mounting.frameAssessment.fastenerStatus,'drawing_estimate');
 const rows=Object.fromEntries(pumpMountingSection(edh50).rows.map(r=>[r.key,r.value]));
 assert.deepEqual([rows.mountingPitchTransverse,rows.mountingPitchFlow,rows.mountingCount,rows.mountingBore],
  ['108 мм','138 мм','4','9 мм']);
 assert.match(pumpMountingSection(edh50).note,/EDH4-60/);
 const edh=reviewedPump('EDH20-30').pump;
 assert.equal(edh.mounting.holePattern.firstRowFromInletMm,300.5);
 assert.deepEqual(edh.mounting.frameV1.holes.map(h=>h.diameterMm),[12,12,12,12]);
 const {result}=assembled(null,1,'4',edh);
 assert(result.issues.some(i=>i.code==='mounting-reference'&&i.blocking));
 const mh=reviewedPump('MH 2-4').pump;
 assert.equal(mh.mounting.holePattern.referenceSlotWidthMm,11);
 assert.equal(mh.mounting.frameV1.drillingRequiresReview,true);
 assert.equal(mh.mounting.frameV1.boltDiameterMm,10);
 assert.equal(pumpMountingSection(mh).rows.find(r=>r.key==='mountingReferenceSlot').value,'11 мм');
 const echs=reviewedPump('ECH4-50S').pump;
 const {engineeringSections}=await load('node-tools/pump-card-presentation');
 const card=engineeringSections({pump:echs,provenance:{}}).find(section=>section.id==='connections');
 assert.equal(card.rows.find(r=>r.key==='outletElevation').value,'150 мм');
 assert.match(card.note,/Размеры для компоновки/);
});

test('EDH and VCM mount on the drawing datums with the selected frame hardware and reference 3D',async()=>{
 const {preparedPumpCadModel}=await load('model-editor/prepared-pump-cad');
 assert.equal(Object.values(drawingModels.models).filter(entry=>entry.series==='EDH').length,21);
 assert.equal(Object.values(drawingModels.models).filter(entry=>entry.series==='VCM').length,28);
 for(const [designation,diameter] of [['EDH4-50',8],['VCM 12-1C A-R-F-E',10]]){
  const {pump}=reviewedPump(designation);
  const profile=preparedPumpCadModel(pump)?.profile;
  assert(profile);
  assert.equal(preparedPumpCadModel({...pump,article:'other'}),undefined);
  const bytes=readMesh(profile.meshUrl);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),profile.meshHash);
  const {assembly,result}=assembled(null,2,'4',pump,350);
  const bolts=result.parts.find(p=>p.id==='frame/pump-1-bolts');
  assert.deepEqual([bolts.quantity,bolts.fastening.diameter],[8,diameter]);
  assert(result.parts.find(p=>p.id==='frame/pump-1-rivets').componentId);
  assert(assembly.components.filter(c=>c.kind==='pump').every(c=>c.meshUrl===profile.meshUrl));
  assert(assembly.components.filter(c=>c.id.startsWith('frame-hardware-pump-')).every(c=>c.frameHardware.previewOnly));
  assert.equal(assembly.components.filter(c=>c.id.startsWith('frame-hardware-pump-')).length,2);
  assert(result.layout.holes.filter(h=>h.owner.startsWith('pump-')).every(h=>h.diameterMm===null));
 }
});

test('ECH and MH use measured or drawing-bound openings to pick bolts for the configured base',()=>{
 for(const [designation,diameter] of [['ECH2-30',6],['ECH15-30',8],['MH 10-3',8]]){
  const {pump}=reviewedPump(designation);
  const {result}=assembled(null,1,'4',pump);
  assert.equal(result.parts.find(p=>p.id==='frame/pump-1-bolts').fastening.diameter,diameter);
  assert(result.layout.holes.filter(h=>h.owner.startsWith('pump-')).every(h=>h.diameterMm===null));
 }
 for(const [designation,diameter] of [['ECH20-40',10],['MH 10-1',8]]){
  const row=mountings.rows.find(r=>r.designation===designation);
  const {result}=assembled(row,1,'4');
  assert.equal(result.parts.find(p=>p.id==='frame/pump-1-bolts').fastening.diameter,diameter);
  assert(result.layout.holes.filter(h=>h.owner.startsWith('pump-')).every(h=>Number.isFinite(h.diameterMm)));
 }
});

test('pending ECH and ECHS joints display selected hardware at the STEP slots or drawing centers',async()=>{
 const {cadContents}=await load('cad-export');
 for(const designation of ['ECH2-30','ECH4-50S']){
  const {pump}=reviewedPump(designation),fromStep=designation==='ECH2-30';
  const {assembly,result}=assembled(null,2,'4',pump,350);
  const frame=assembly.components.find(c=>c.id==='frame');
  const groups=assembly.components.filter(c=>c.id.startsWith('frame-hardware-pump-'));
  const bolts=result.parts.find(p=>p.id==='frame/pump-1-bolts');
  assert.equal(bolts.quantity,8);
  assert.equal(groups.length,2);
  assert(!frame.frameDrilling.holes.some(h=>h.owner.startsWith('pump-')));
  for(const group of groups){
   const parent=assembly.components.find(c=>c.id===group.frameMount.parentId);
   const hardware=group.frameHardware;
   assert.equal(hardware.previewOnly,true);
   assert.equal(hardware.parts.bolt.id,bolts.componentId);
   assert.equal(hardware.centers.length,4);
   const grid=result.layout.holes.filter(h=>h.owner===group.id.slice('frame-hardware-'.length));
   const expected=fromStep?[[183.9,-56,-71],[183.9,56,-71],[273.9,-56,-71],[273.9,56,-71]]
    .map(p=>model.worldPoint(parent,p)):grid.map(h=>model.worldPoint(frame,[h.y,frame.frameDrilling.top,result.layout.lengthMm/2-h.x]));
   hardware.centers.forEach((center,i)=>{
    const seat=model.worldPoint(group,center);
    close(seat[0],expected[i][0]);close(seat[1],expected[i][1]);close(seat[2],50);
   });
  }
  assert(!cadContents(assembly).instances.some(part=>part.componentId.startsWith('frame-hardware-pump-')));
 }
});

test('all eight MH 15/20 factory models reach the editor and SolidWorks with the reviewed frame mounting',async()=>{
 const {preparedPumpCadModel}=await load('model-editor/prepared-pump-cad');
 const {cadContents}=await load('cad-export');
 const models=Object.values(mhFactoryModels.models);
 assert.equal(models.length,8);
 const missingPlate=new Set(['112041','112045','112046']);
 for(const entry of models){
  const {pump}=reviewedPump(entry.execution);
  const profile=preparedPumpCadModel(pump)?.profile;
  assert.equal(profile?.sourceHash,entry.profile.sourceHash);
  assert.equal(preparedPumpCadModel({...pump,power:pump.power+.25}),undefined);
  if(process.env.PSC_TEST_CAD_FILES==='1')assert.equal(createHash('sha256').update(readMesh(profile.meshUrl)).digest('hex'),profile.meshHash);
  const mount=pump.mounting.frameV1;
  assert(mount.drillingRequiresReview || mount.cad?.sourceHash===profile.sourceHash);
  for(const thickness of ['3','4']){
   const {assembly,result}=assembled(null,2,thickness,pump,350);
   const bolts=result.parts.find(p=>p.id==='frame/pump-1-bolts');
   const frame=assembly.components.find(c=>c.id==='frame');
   const groups=assembly.components.filter(c=>c.id.startsWith('frame-hardware-pump-'));
   if(!missingPlate.has(entry.article)){
    assert.deepEqual(pump.mounting.fastenersV1,{holeCount:4,holeDiameterMm:10,boltDiameterMm:8,clampHeightMm:3});
    assert.deepEqual([bolts.fastening?.diameter,bolts.quantity],[8,8],entry.execution);
    assert.equal(groups.length,2);
    assert(groups.every(c=>c.frameHardware.centers.length===4&&!!c.frameHardware.previewOnly===!!mount.drillingRequiresReview));
   }else{
    assert.equal(pump.mounting.fastenersV1,undefined);
    assert.equal(mount.drillingRequiresReview,true);
    assert.equal(bolts.componentId,undefined);
    assert.equal(bolts.fastening,undefined);
    assert.equal(bolts.quantity,8);
    assert.equal(groups.length,0);
    assert.equal(frame.ports.filter(p=>p.provisional&&p.id.startsWith('pump-')).length,8);
   }
   const frameHoles=result.layout.holes.filter(h=>h.owner.startsWith('pump-'));
   assert.equal(frameHoles.length,8);
   assert(frameHoles.every(h=>mount.drillingRequiresReview?h.diameterMm===null:h.diameterMm===bolts.fastening.hole));
   const pumps=assembly.components.filter(c=>c.kind==='pump');
   assert.equal(pumps.length,2);
   assert(pumps.every(c=>c.meshUrl===profile.meshUrl));
   const exported=cadContents(assembly);
   const instances=exported.instances.filter(part=>part.equipmentId===pump.id);
   assert.equal(instances.length,2);
   assert(instances.every(part=>part.geometry.kind==='native'&&part.geometry.hash===profile.sourceHash&&part.geometry.source===profile.source));
   assert.equal(exported.instances.some(part=>part.componentId.startsWith('frame-hardware-pump-')),!mount.drillingRequiresReview);
  }
 }
});

test('a pinned MH 15-1 drawing uses verified hardware on its factory STEP without releasing the drilling',async()=>{
 const {row,pump}=reviewedPump('MH 15-1');
 const legacy=structuredClone(pump);
 const source=row.evidence.path.split('/').at(-1);
 legacy.mounting.frameV1={
  verified:true,scope:'catalogue_layout',source:`${source}, стр. 2 · SHA-256 ${row.evidence.sha256}`,
  drillingRequiresReview:true,datumFromInletMm:188.5,boltDiameterMm:null,clampHeightMm:null,footThicknessMm:null,
  bounds:{minX:-79,maxX:79,minY:-188.5,maxY:188.5},
  holes:[[-62.5,1.5],[62.5,1.5],[-62.5,97.5],[62.5,97.5]].map(([x,y])=>({x,y,diameterMm:null})),
 };
 const {result,assembly}=assembled(null,3,'4',legacy,300);
 const frame=assembly.components.find(c=>c.kind==='frame');
 assert(frame.frameDrilling);
 assert.equal(legacy.mounting.frameV1.boltDiameterMm,null);
 assert(!frame.frameDrilling.holes.some(h=>h.owner.startsWith('pump-')));
 const bolts=result.parts.find(p=>p.id==='frame/pump-1-bolts');
 const rivets=result.parts.find(p=>p.id==='frame/pump-1-rivets');
 assert.deepEqual([bolts.componentId,bolts.quantity,rivets.componentId,rivets.quantity],
  ['frame-hardware-bolt-m8-25',12,'frame-hardware-rivkle-23301080055',12]);
 const groups=assembly.components.filter(c=>c.id.startsWith('frame-hardware-pump-'));
 assert.equal(groups.length,3);
 const {pointsMm}=row.mounting.cad;
 for(const group of groups){
  const parent=assembly.components.find(c=>c.id===group.frameMount.parentId);
  const hardware=group.frameHardware;
  assert.equal(hardware.previewOnly,true);
  assert.equal(hardware.centers.length,pointsMm.length);
  hardware.centers.forEach((point,index)=>{
   const seat=model.worldPoint(group,point);
   const foot=model.worldPoint(parent,pointsMm[index]);
   close(seat[0],foot[0]);
   close(seat[1],foot[1]);
   close(foot[2]-seat[2],hardware.head);
  });
 }
 const {cadContents}=await load('cad-export');
 assert(!cadContents(assembly).instances.some(part=>part.componentId.startsWith('frame-hardware-pump-')));
 const wrongGrid=structuredClone(legacy);
 wrongGrid.mounting.frameV1.holes[0].y+=2;
 for(const unmatched of [wrongGrid,{...legacy,voltage:'220'}]){
  const baseline=assembled(null,3,'4',unmatched,300);
  assert.equal(baseline.result.parts.find(p=>p.id==='frame/pump-1-bolts').fastening,undefined);
  assert(!baseline.assembly.components.some(c=>c.id.startsWith('frame-hardware-pump-')));
 }
});

test('explicit 3 mm uses the matching frame, its price, grip range and drilling in specification and 3D',()=>{
 const row=mountings.rows.find(r=>r.designation==='CHLF4-30LSWSC');
 const automatic=assembled(row);
 const {next,pump,result,assembly}=assembled(row,2,'3');
 assert.equal(automatic.result.variant.thicknessMm,4);
 assert.equal(result.variant.thicknessMm,3);
 assert.equal(result.variant.lengthMm,automatic.result.variant.lengthMm);
 assert.equal(result.variant.price.value,2900);
 assert.notEqual(result.variant.hash,automatic.result.variant.hash);
 const spec=next.entities['station-spec'].items.find(i=>i.option==='frame');
 assert.equal(spec.equipmentId,result.variant.id);
 assert.equal(spec.price,2900);
 assert.equal(spec.technicalStatus,'incomplete');
 assert.match(spec.technicalNotes.join(' '),/проверка несущей способности/);
 const frame=assembly.components.find(c=>c.id==='frame');
 assert.equal(frame.cadSource.hash,result.variant.hash);
 assert.equal(frame.frameDrilling.thickness,3);
 assert.equal(frame.frameDrilling.holes.filter(h=>h.owner.startsWith('pump-')).length,8);
 const fittings=assembly.components.find(c=>c.id==='frame-hardware-pump-1-0').frameHardware;
 assert.equal(fittings.sheet,3);
 assert.equal(fittings.centers.length,4);
 const restored=parseProjectConfig(JSON.parse(JSON.stringify(next)));
 assert.equal(restored.entities['station-settings'].bentFrameThickness,'3');
 assert.equal(model.buildAssembly(restored,[pump],emptyProfiles).components.find(c=>c.id==='frame').frameDrilling.thickness,3);
});

test('reviewed horizontal mountings validate by exact execution and preserve the local CAD axes',()=>{
 assert(mountings.rows.length>150);
 for(const row of mountings.rows){
  const {options,pump}=pumpInput(row),datum=row.mounting.cad;
  const mounting=calc.readMounting(pump.mounting.frameV1);
  assert(mounting,row.designation);
  assert.equal(mounting.cad.sourceHash,models[row.variantId].profile.sourceHash);
  assert.deepEqual(mounting.cad.pointsMm,datum.pointsMm);
  assert.equal(catalogMounting({...options,motor:{...row.motor,power_kw:999}}),undefined);
  const altered=structuredClone(pump.mounting.frameV1);
  altered.holes[0].x+=1;
  assert.equal(calc.readMounting(altered),null);
  const l=layoutFrame([{id:pump.id,name:pump.model,count:2,massKg:35,spacingMm:330,mounting,circuit:1}],600,null,rules);
  for(const p of l.pumps){
   close(l.holes.find(h=>h.owner===p.id).x-p.x,mounting.holes[0].x);
   assert.equal(p.equipmentId,pump.id);
  }
 }
});

test('each published set of centers falls inside the openings of its actual mesh', {skip:!sourceAvailable},()=>{
 const validated=new Set(),material=new MeshBasicMaterial({side:DoubleSide}),loader=new STLLoader();
 for(const row of mountings.rows){
  const profile=models[row.variantId].profile,{sourceHash,pointsMm}=row.mounting.cad;
  if(validated.has(sourceHash))continue;
  const bytes=readMesh(profile.meshUrl);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),profile.meshHash);
  const geometry=loader.parse(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
  const mesh=new Mesh(geometry,material);
  mesh.updateMatrixWorld();
  for(const [i,[x,y,z]] of pointsMm.entries()){
   const clamp=row.mounting.clampHeightMm??0;
   const ray=new Raycaster(new Vector3(x,y,z-.2),new Vector3(0,0,1),0,clamp+.1);
   assert.equal(ray.intersectObject(mesh).length,0,`${row.designation} ${sourceHash.slice(0,12)} foot ${i}`);
  }
  geometry.dispose();
  validated.add(sourceHash);
 }
 material.dispose();
 console.log(`Verified openings in ${validated.size} unique pump meshes`);
});

test('checked mountings and cut frame are coaxial with openings of the actual STL', {skip:!sourceAvailable}, async()=>{
 const compiled=await build({stdin:{resolveDir:fileURLToPath(new URL('../',import.meta.url)),
  contents:'export {drilledFrameGeometry} from "./app/model-editor/frame-renderer";'},
  bundle:true,platform:'node',format:'esm',write:false});
 const {drilledFrameGeometry}=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].text).toString('base64'));
 const ids=['CHLF4-30LSWSC','CMI 20-20T-BQCE','CUC 2-60T-BACE','MH 2-2','ECH4-50','NIS80-50-200/2.2SWH'];
 const material=new MeshBasicMaterial({side:DoubleSide});
 const loader=new STLLoader();
 const geometry=bytes=>loader.parse(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
 const output=[];
 for(const designation of ids){
  const row=mountings.rows.find(r=>r.designation===designation);
  assert(row,designation);
  const {assembly,next,pump,result}=assembled(row);
  const frame=assembly.components.find(c=>c.kind==='frame');
  assert(frame.frameDrilling,designation);
  assert.equal(frame.ports.length,8,designation);
  const rawFrame=geometry(readMesh(frame.meshUrl));
  const drilled=drilledFrameGeometry(rawFrame,frame.frameDrilling);
  const frameMesh=new Mesh(drilled,material);
  frameMesh.updateMatrixWorld();
  const first=assembly.components.find(c=>c.kind==='pump');
  assert.equal(first.cadSource.hash,row.mounting.cad.sourceHash);
  const bytes=readMesh(first.meshUrl);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),models[row.variantId].profile.meshHash);
  const pumpGeo=geometry(bytes),pumpMesh=new Mesh(pumpGeo,material);
  pumpMesh.updateMatrixWorld();
  let maxError=0;
  for(const [index,c] of assembly.components.filter(c=>c.kind==='pump').entries()){
   const owner=`pump-1-${index}`,group=assembly.components.find(p=>p.id===`frame-hardware-${owner}`)?.frameHardware;
   for(const [i,foot] of c.ports.filter(port=>port.id.startsWith('frame-foot-')).entries()){
    const f=frame.ports.find(p=>p.id===`${owner}/hole-${i}`);
    const station=model.worldPoint(c,foot.point),framePoint=model.worldPoint(frame,f.point);
    maxError=Math.max(maxError,Math.hypot(station[0]-framePoint[0],station[1]-framePoint[1]));
    close(station[0],framePoint[0]);close(station[1],framePoint[1]);close(station[2],framePoint[2]+(group?.supportLift??group?.head??0));
    const [x,y,z]=foot.point,clamp=row.mounting.clampHeightMm??0;
    assert.equal(new Raycaster(new Vector3(x,y,z-.2),new Vector3(0,0,1),0,clamp+.1).intersectObject(pumpMesh).length,0,designation+' pump foot '+i);
    if(group){
     const drilledHole=frame.frameDrilling.holes.find(h=>h.id===f.id);
     assert(drilledHole,designation);
     const ray=new Raycaster(new Vector3(f.point[0],f.point[1]+1,f.point[2]),new Vector3(0,-1,0),0,frame.frameDrilling.thickness+2);
     assert.equal(ray.intersectObject(frameMesh).length,0,designation+' frame '+i);
    }
   }
  }
  assert(!model.connectionIssues(assembly).some(i=>i.message.includes('крепления насоса и рамы не совмещены')));
  const moved=model.editComponent(assembly,{id:first.id,patch:{position:model.add(first.position,[1,2,0])}});
  assert(model.connectionIssues(moved).some(i=>i.id===first.id&&i.message.includes('2.24')));
  const saved=model.normalizeEditor(JSON.parse(JSON.stringify({...model.emptyEditor(),assembly}))).assembly;
  assert.equal(saved.components.find(c=>c.kind==='frame').ports.length,8);
  const otherProfiles={version:1,profiles:{[pump.id]:{
   ...models[row.variantId].profile,sourceHash:'a'.repeat(64)
  }}};
  const pinned=model.buildAssembly(next,[pump],otherProfiles);
  assert.equal(pinned.components.find(c=>c.kind==='pump').cadSource.hash,row.mounting.cad.sourceHash);
  const incompatible=structuredClone(next);
  for(const p of incompatible.entities['station-spec'].frameCalculation.layout.pumps)p.cad.sourceHash='b'.repeat(64);
  const stale=model.buildAssembly(incompatible,[pump],otherProfiles);
  assert.equal(stale.components.find(c=>c.kind==='frame').ports.length,0);
  assert(!stale.components.find(c=>c.kind==='frame').frameDrilling.holes.some(h=>h.owner.startsWith('pump-')));
  if(designation==='CMI 20-20T-BQCE'){
   const outside=structuredClone(next);
   const calculation=outside.entities['station-spec'].frameCalculation;
   const holes=calculation.layout.holes;
   const edgeHole=holes.find(h=>h.owner==='pump-1-0');
   edgeHole.y=calculation.variant.widthMm/2;
   const affected=model.buildAssembly(outside,[pump],emptyProfiles).components.find(c=>c.kind==='frame');
   assert(affected.ports.some(p=>p.id===edgeHole.id));
   assert(!affected.frameDrilling.holes.some(h=>h.owner==='pump-1-0'));
   assert.equal(affected.frameDrilling.holes.filter(h=>h.owner==='pump-1-1').length,4);
  }
  output.push({designation,holes:8,drilled:frame.frameDrilling.holes.filter(h=>h.owner.startsWith('pump-')).length,maxError,frame:result.variant.id});
  for(const geo of [rawFrame,drilled,pumpGeo])geo.dispose();
 }
 material.dispose();
 console.log(JSON.stringify(output));
});
