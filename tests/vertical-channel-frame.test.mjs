import test from 'node:test';import assert from 'node:assert/strict';
import {Vector3,Euler} from 'three';
import {load,json,fixture,choose,sync,resources} from './fixtures/station-specification.mjs';
const {calculateChannelFrame:calc}=await load('frame-calculation/channel');
const {VERTICAL_CHANNEL_REVISION}=await load('frame-calculation/vertical-channel');
const {channelCabinetForWidth}=await load('frame-calculation/channel-cabinet');
const {verticalChannelMount}=await load('frame-calculation/channel-mountings');
const {channelWelding}=await load('frame-calculation/channel-welding');
const {executeFrameOperation,FRAME_STAGES}=await load('node-tools/frame-nodes');
const model=await load('model-editor/model');
const {calculateCollector}=await load('collector-calculations');
const {floorTankAnchor}=await load('model-editor/tank-assemblies');
const {channelFrameSvg}=await load('frame-calculation/channel-drawing');
const {estimateChannelFrame}=await load('frame-calculation/channel-estimate');
const {baseSnapshot,initialBaseValues}=await load('base-values');
const imported=await json('data/frame-fasteners-import.json');
const tanks=await json('data/tank-frame-mountings.json'),assets=await json('data/tank-channel-models.json');
const m={verified:true,source:'test verified mounting',bounds:{minX:-150,maxX:150,minY:-200,maxY:200},holes:[-100,100].flatMap(x=>[-120,120].map(y=>({id:`${x}/${y}`,owner:'pump',x,y,diameterMm:10}))),boltDiameterMm:8,footThicknessMm:15};
const mount={verified:true,source:m.source,target:'feet',mounting:m,axisX:0,flowOffsetMm:0,bodyBounds:m.bounds,flangeFaceToFaceMm:362,flangeSource:'test flange planes'};
const pump={id:'318',name:'vertical fixture',type:'vertical_multistage',count:3,circuit:1,massKg:500,mounting:mount,spacing:{mm:530,status:'confirmed',source:'fixed interaxial'}};
const options={cabinet:channelCabinetForWidth('cabinet',800),foundationHoleMm:14,foundationSource:'test'};
const world=(c,p)=>new Vector3(...p).applyEuler(new Euler(...c.rotation.map(a=>a*Math.PI/180))).add(new Vector3(...c.position));

function checkTerminalSupport(result, owner) {
 const g=result.geometry;
 const crosses=g.members.filter(m=>m.axis==='y');
 const end=crosses.reduce((last,m)=>m.cross>last.cross?m:last);
 assert(Math.abs(g.lengthMm-end.cross-g.profile.width)<1e-6);
 assert(g.holes.some(h=>h.memberId===end.id&&h.owner===owner&&h.valid),`${owner} bears on the last crossmember`);
 for(const id of ['front','rear']){
  const rail=g.members.find(m=>m.id===id);
  assert.deepEqual([rail.start,rail.end],[0,g.lengthMm]);
 }
 const stock=g.members.reduce((sum,m)=>sum+(m.end-m.start),0);
 assert(Math.abs(stock-result.stockLengthMm)<1e-6);
 assert(Math.abs(stock/1000*g.profile.kgM-result.stockMassKg)<1e-6);
 return end;
}

test('two pumps preserve the pitch and the outer cabinet stand closes the frame at its own support',()=>{
 const lengths=[];
 for(const [massKg,code] of [[35,'8П'],[100,'8П'],[300,'10П'],[500,'12П'],[1000,'14П']]) {
  const r=calc([{...pump,count:2,massKg}],options),g=r.geometry;
  assert.equal(r.geometryStatus,'ready',JSON.stringify(r.issues));
  assert.equal(g.profile.name,code);
  assert.equal(g.widthMm%50,0);
  lengths.push(g.lengthMm);
  const first=g.members.find(m=>m.id==='pump-1-0-support-0'),end=checkTerminalSupport(r,'cabinet');
  assert.equal(first.cross,0);
  assert.equal(first.opening,-1);assert.equal(end.opening,1);
  assert(g.verticalClearances.terminalMm>=90);
  assert.equal(g.pumps[1].axisXMm-g.pumps[0].axisXMm,530);
  assert.equal(g.holes.filter(h=>h.owner.startsWith('pump-')&&h.memberId==='front').length,4);
  assert.equal(g.holes.filter(h=>h.owner.startsWith('pump-')&&h.memberId?.includes('-support-')).length,4);
  const stands=g.holes.filter(h=>h.owner==='cabinet');
  assert.deepEqual(stands.map(h=>h.memberId),['rear','cabinet-bridge-1','rear',end.id]);
  assert(Math.min(...g.verticalClearances.standGapsMm[0])>=70-.001);
  assert.equal(g.cabinet.side,'discharge');
  assert(g.cabinet.y+g.cabinet.data.bodyBounds.maxY>g.widthMm);
  assert(g.verticalClearances.motorMm>=100);
  assert(channelWelding(g,2400,'test').joints.length>=2*(g.members.length-2));
  assert.match(channelFrameSvg(r),/ШУ · дверцы наружу/);
  assert.match(channelFrameSvg(r),/Просвет до завершающего швеллера/);
 }
 assert(lengths.some(length=>length%50!==0));
});

test('width grows in 50 mm steps only as needed by credible envelopes and mounting',()=>{
 const apart={...options,cabinetSeparate:true};
 const wideMotor={...mount,motorBounds:{minX:-200,maxX:200,minY:-140,maxY:450}};
 const start=calc([{...pump,mounting:wideMotor}],apart);
 assert.equal(start.geometry.widthMm,500);
 const r=calc([{...pump,mounting:wideMotor}],options),g=r.geometry;
 assert(g.widthMm>500);assert.equal(g.widthMm%50,0);assert(g.verticalClearances.motorMm>=100-.001);
 assert(g.verticalClearances.motorMm<150);
 assert.equal(estimateChannelFrame([pump],g.profile,apart).widthMm,500);
 const estimate=estimateChannelFrame([{...pump,plan:{rowMm:299,depthMm:399}}],g.profile,apart);
 assert.equal(estimate.lengthMm,2*pump.spacing.mm+299+2*30);
 assert.equal(estimate.members.at(-1).cross+g.profile.width,estimate.lengthMm);
 assert.match(channelFrameSvg(r),/Зазор от ШУ до габарита двигателя/);
});

test('a third pump places the second stand in the next gap and controls fallback to the C profiles',()=>{
 const withGap=calc([pump],options),g=withGap.geometry;
 for(const name of ['cabinet-bridge-1','cabinet-bridge-2'])assert(g.members.some(m=>m.id===name));
 assert(g.verticalClearances.standGapsMm.every(pair=>Math.min(...pair)>=70-.001));
 assert.equal(g.verticalClearances.terminalMm,null);
 const end=checkTerminalSupport(withGap,'pump-1-2');
 assert.equal(end.id,'pump-1-2-support-1');assert.equal(end.opening,1);
 assert(g.holes.some(h=>h.memberId===end.id&&h.owner==='pump-1-2'&&h.valid));
 assert(g.cabinetAdapter);
 const before=JSON.stringify([pump,options]);
 const modified=calc([pump],options,{verticalStandHoleClearanceMm:180});
 assert.equal(modified.geometry.verticalClearances.standMinimumMm,180);
 assert(modified.geometry.verticalClearances.standGapsMm.includes(null));
 assert(modified.geometry.cabinetAdapter);
 assert(modified.geometry.holes.filter(h=>h.owner==='cabinet').every(h=>h.valid));
 assert.equal(JSON.stringify([pump,options]),before);
 for(const invalid of [-1,Infinity,NaN,10001])
  assert.throws(()=>calc([pump],options,{verticalStandHoleClearanceMm:invalid}),/verticalStandHoleClearanceMm/);
});

test('a single mounting column keeps the outer pump support and room for the foundation anchors',()=>{
 const mounting={...m,holes:m.holes.filter(h=>h.x<0).map(h=>({...h,x:0}))};
 const single={...pump,count:1,mounting:{...mount,mounting}};
 for(const anchorEndMm of [50,100]){
  const r=calc([single],{...options,cabinetSeparate:true},{anchorEndMm}),g=r.geometry;
  assert.equal(r.geometryStatus,'ready',JSON.stringify(r.issues));
  const end=checkTerminalSupport(r,'pump-1-0');
  const crosses=g.members.filter(m=>m.axis==='y');
  assert.equal(crosses.length,2);
  assert.equal(crosses[0].cross,0);
  const mountingAxis=g.holes.find(h=>h.memberId===end.id).x;
  const outerSeat=g.lengthMm-mountingAxis;
  assert.equal(g.lengthMm,Math.max(-mounting.bounds.minX+outerSeat,2*anchorEndMm+options.foundationHoleMm,2*g.profile.width));
  const anchors=g.holes.filter(h=>h.owner==='foundation');
  assert.equal(anchors.length,4);
  assert(anchors.every(h=>h.valid));
 }
});

test('separate cabinets, one-stage pumps and missing mounting data use the appropriate frame path',()=>{
 const separate=calc([{...pump,type:'inline',count:1,massKg:35}],{...options,cabinetSeparate:true});
 assert.equal(separate.geometry.arrangement,'vertical');assert.equal(separate.geometry.cabinet,null);
 assert.equal(checkTerminalSupport(separate,'pump-1-0').opening,1);
 assert(!separate.geometry.members.some(m=>m.id.startsWith('cabinet')));
 const absent=calc([{...pump,mounting:null}],options);
 assert.equal(absent.geometry,null);assert(absent.issues.some(i=>i.code==='channel-mounting'));
 assert(estimateChannelFrame([{...pump,mounting:null,plan:{rowMm:250,depthMm:360}}],absent.profile,options).widthMm>=500);
 const tight=calc([{...pump,spacing:{...pump.spacing,mm:210}}],options);
 assert(tight.issues.some(i=>i.code==='channel-joint'));
 const inherited=verticalChannelMount({manufacturer:'test',model:'test',dimensions:{baseGeometry:{flange_face_to_face:362,dimensionSetId:'base'}}},m);
 assert.equal(inherited.flangeFaceToFaceMm,362);
});

test('pump-only frame length follows the last pump continuously when the pitch changes',()=>{
 for(const count of [2,3]){
  const frame=mm=>calc([{...pump,count,spacing:{...pump.spacing,mm}}],{...options,cabinetSeparate:true});
  const before=frame(530),after=frame(531);
  for(const r of [before,after]){
   assert.equal(r.geometryStatus,'ready',JSON.stringify(r.issues));
   checkTerminalSupport(r,`pump-1-${count-1}`);
   assert.equal(r.geometry.members.filter(m=>m.axis==='y').length,count*2);
  }
  assert(Math.abs(after.geometry.lengthMm-before.geometry.lengthMm-(count-1))<1e-6);
 }
 const missing=calc([{...pump,count:2}],{...options,cabinet:null});
 assert.equal(missing.dataStatus,'missing');
 checkTerminalSupport(missing,'pump-1-1');
});

test('50/80/100 litre tanks terminate the frame with two feet and use the adjustable channel gap',()=>{
 const lengths=[];
 for(const row of tanks.rows)for(const minimum of [150,225]){
  const r=calc([pump],{...options,tank:{id:row.equipmentId,volumeL:row.volumeL,mounting:row.mounting}},{verticalTankChannelGapMm:minimum}),g=r.geometry;
  assert.equal(r.geometryStatus,'ready',JSON.stringify(r.issues));
  const near=g.members.find(m=>m.id==='tank-support-0'),end=g.members.find(m=>m.id==='tank-support-1'),last=g.members.find(m=>m.id==='pump-1-2-support-1');
  assert.equal(checkTerminalSupport(r,'tank'),end);lengths.push(g.lengthMm);
  assert.equal(end.opening,1);
  const holes=g.holes.filter(h=>h.owner==='tank');
  assert(holes.every(h=>h.valid));assert.equal(holes.filter(h=>h.memberId===end.id).length,2);
  assert.equal(holes.filter(h=>h.memberId===near.id).length,1);
  assert(g.verticalClearances.tankMm>=minimum-.001);
  assert(Math.abs(g.verticalClearances.tankMm-(near.cross-last.cross-g.profile.width))<1e-6);
  assert.match(channelFrameSvg(r),new RegExp('бака .*мин. '+minimum+' мм'));
 }
 assert(lengths.some(length=>length%50!==0));
});

function integration(useStationSize=false,mounting=m,massKg=500,minimum,widthFactor,profiles={version:1,profiles:{}},spacing=530,suctionOffset,frameValues={}){
 let p=choose(fixture(),'318',2,1);Object.assign(p.entities['station-settings'],{stationType:'utility',membraneTank:true,membraneTankVolume:100});
 const pumps=resources.pumps.map(p=>p.id==='318'?{...p,type:'vertical_multistage',weightKg:massKg,mounting:{frameV1:mounting},dimensions:{...p.dimensions,flange_face_to_face:mounting.flangeFaceToFaceMm??362}}:p);
 const components={...resources.components,items:[...new Map([...resources.components.items,...imported.items].map(i=>[i.id,i])).values()]};
 p=sync(p,{...resources,pumps,components});
 if(minimum!==undefined||widthFactor!==undefined||suctionOffset!==undefined){p.entities['station-settings'].baseValues=baseSnapshot('frame-test',initialBaseValues());p.entities['station-settings'].baseValues.values.preferences.frame={verticalMinClearGapMm:minimum??50,...(widthFactor!==undefined?{verticalWidthFactor:widthFactor}:{}),...(suctionOffset!==undefined?{verticalPumpSuctionOffsetMm:suctionOffset}:{})};}
 if(Object.keys(frameValues).length){
  const settings=p.entities['station-settings'];
  settings.baseValues??=baseSnapshot('frame-test',initialBaseValues());
  settings.baseValues.values.preferences.frame={...settings.baseValues.values.preferences.frame,...frameValues};
 }
 if(!useStationSize)delete p.entities['station-spec'].items.find(r=>r.option==='controlCabinet').cabinetDimensions;
 for(const side of ['suction','discharge'])Object.assign(p.entities['station-collectors'][side].configuration.primary,{spacing,spacingStatus:'confirmed'});
 for(const side of ['suction','discharge']){const card=p.entities['station-collectors'][side];card.calculation=calculateCollector(card.configuration,components.collectorCatalog);}
 let work={original:p,next:p,resources:{...resources,pumps,components},reasons:[]};
 for(const [operation]of FRAME_STAGES)work=executeFrameOperation({id:operation,operation,fields:[],values:{},links:[],expressions:{}},{work,...(operation==='frame.inputs'?{mountings:{318:mounting},channelInputs:{...options,cabinetEnclosureWidthMm:800}}:{})}).value;
 return {work,p:work.next,pumps,assembly:model.buildAssembly(work.next,pumps,profiles,{version:1,revision:'vertical-test',items:{},issues:[]})};
}

test('three CNP CDM65-3 pumps at 500 mm pitch place the FP-3-18,5 enclosure and both stands on the channel frame', async t => {
 const variantId = 'CNP:CDM:1100119832';
 const registered = (await json('data/vertical-pump-mountings-reviewed.json')).rows.find(row=>row.variantId===variantId);
 const profile = (await json('data/prepared-pump-cad-models.json')).models[variantId].profile;
 const catalogPump = resources.pumps.find(p=>p.manufacturer==='CNP'&&p.model==='CDM65-3');
 const selected = {...catalogPump,id:variantId,article:registered.article,mounting:{frameV1:registered.mounting}};
 const catalogs = {...resources,pumps:[selected]};
 const source = choose(fixture(),catalogPump.id,2,1);
 source.entities['system-input'].selectedPumpId=variantId;
 source.entities['station-settings'].stationType='fire';
 const p=sync(source,catalogs);
 for(const side of ['suction','discharge'])Object.assign(p.entities['station-collectors'][side].configuration.primary,{spacing:500,spacingStatus:'confirmed'});
 function buildFrame(project) {
  let work={original:project,next:project,resources:catalogs,reasons:[]};
  for(const [operation] of FRAME_STAGES)work=executeFrameOperation({id:operation,operation,fields:[],values:{},links:[],expressions:{}},{work}).value;
  return {work,assembly:model.buildAssembly(work.next,catalogs.pumps,{version:1,profiles:{[variantId]:profile}})};
 }
 const {work,assembly}=buildFrame(p);
 const enclosure=work.frameResult.channel.geometry?.cabinet;
 const cabinet=work.next.entities['station-spec'].items.find(row=>row.option==='controlCabinet');
 const priced=catalogs.cabinets.find(row=>row.id==='FP-3-18,5');
 assert.equal(cabinet.equipmentId,priced.id);
 assert.equal(cabinet.price,priced.price);
 assert.deepEqual(cabinet.cabinetDimensions,{heightMm:1000,widthMm:800});
 assert.ok(enclosure,JSON.stringify(work.frameResult.issues));
 assert.deepEqual([enclosure.data.heightMm,enclosure.data.widthMm],[1000,800]);
 const body=assembly.components.find(c=>c.frameMount?.role==='cabinet');
 assert.equal(body?.equipmentId,priced.id);
 assert.ok(body.meshUrl);
 assert.equal(assembly.components.filter(c=>c.frameMount?.role.startsWith('stand-')).length,2);

 await t.test('a separately installed cabinet stays priced and leaves both new and saved station models, then returns when remounted',async t=>{
  const input=structuredClone(source);
  input.entities['station-settings'].cabinetSeparate=true;
  const separateProject=sync(input,catalogs);
  for(const side of ['suction','discharge'])Object.assign(separateProject.entities['station-collectors'][side].configuration.primary,{spacing:500,spacingStatus:'confirmed'});
  const separate=buildFrame(separateProject);
  const specCabinet=separate.work.next.entities['station-spec'].items.find(row=>row.option==='controlCabinet');
  assert.deepEqual([specCabinet.equipmentId,specCabinet.price,specCabinet.quantity],[priced.id,priced.price,1]);
  const {specificationModels}=await load('model-editor/specification-models');
  assert(specificationModels(work.next).some(c=>c.equipmentId===priced.id));
  assert(!specificationModels(separate.work.next).some(c=>c.equipmentId===priced.id));
  const pumpIds=assembly.components.filter(c=>c.kind==='pump').map(c=>c.id).sort();
  function checkSeparate(scene) {
   assert(!scene.components.some(c=>c.equipmentId===priced.id||/^frame-(cabinet|stand-|profile-|hardware-(cabinet|stand|profile))/.test(c.id)), 'the cabinet, stands, mounting profiles and their hardware are absent');
   assert.deepEqual(scene.components.filter(c=>c.kind==='pump').map(c=>c.id).sort(),pumpIds);
   const channel=scene.components.find(c=>c.id==='frame').channelFrame;
   assert.equal(channel.cabinet,null);
   assert.equal(channel.cabinetSeparate,true);
   assert(!channel.holes.some(h=>h.owner==='cabinet'));
   assert(!channel.members.some(m=>/^cabinet-(bridge|front)/.test(m.id)));
  }
  checkSeparate(separate.assembly);
  const old=model.normalizeEditor(JSON.parse(JSON.stringify({...model.emptyEditor(),assembly}))).assembly;
  const moved=model.editComponent(old,{id:body.id,patch:{position:[321,456,789],locked:true}});
  const edited=model.editComponent(model.addManualPipe(moved,'user-pipe'),{id:'user-pipe',patch:{position:[88,12,47],locked:true}});
  const manual=edited.components.find(c=>c.id==='user-pipe');
  const cleaned=model.recoverMissingCabinet(edited,separate.assembly,separate.work.next);
  for(const scene of [cleaned, model.mergeAssembly(edited,separate.assembly)]) {
   checkSeparate(scene);
   assert.deepEqual(scene.components.find(c=>c.id===manual.id)?.position,manual.position);
   assert.equal(scene.components.find(c=>c.id===manual.id)?.locked,true);
  }
  assert.equal(model.recoverMissingCabinet(cleaned,separate.assembly,separate.work.next),cleaned);
  const parked={...body,frameMount:undefined,position:[2200,0,500]};
  const staged={...parked,id:`spec-${specCabinet.position}-equipment:${priced.id}-0`,sourceKey:`equipment:${priced.id}`};
  const accessory={...staged,equipmentId:'panel-instrument',id:'spec-manual-panel-equipment:panel-instrument-0',sourceKey:'equipment:panel-instrument',name:'Шкаф управления измерительными приборами'};
  const formerStandalone={...cleaned,components:[...cleaned.components,parked,staged,accessory]};
  const standaloneCleaned=model.recoverMissingCabinet(formerStandalone,separate.assembly,separate.work.next);
  checkSeparate(standaloneCleaned);
  assert(standaloneCleaned.components.some(c=>c.id===accessory.id));
  const snapshot=structuredClone(separate.work.next);
  const oldEditor={...model.emptyEditor(),assembly:edited,selectedId:body.id,selectedPieceId:'door',
   referencePoints:[{id:'cabinet-point',componentId:body.id,point:[0,0,0]},{id:'pump-point',componentId:pumpIds[0],point:[0,0,0]}]};
  snapshot.entities['station-model'].editor=oldEditor;
  const {parseProjectConfig}=await load('project-config');
  const {executeGeometry,GEOMETRY_OPERATION}=await load('node-tools/geometry-nodes');
  const bound=executeGeometry({id:'geometry',operation:GEOMETRY_OPERATION},
   {enabled:true,data:{project:snapshot,pumps:catalogs.pumps},binding:{value:snapshot.entities['station-model']}},{role:'pro'}).value.geometry.model;
  for(const editor of [bound.editor,parseProjectConfig(JSON.parse(JSON.stringify(snapshot))).entities['station-model'].editor]) {
   checkSeparate(editor.assembly);
   assert.equal(editor.selectedId,null);
   assert.equal(editor.selectedPieceId,undefined);
   assert.deepEqual(editor.referencePoints.map(p=>p.id),['pump-point']);
  }
  const {createCadManifest}=await load('cad-export');
  const exportIds=new Set(createCadManifest(snapshot).instances.map(instance=>instance.componentId));
  assert(!exportIds.has(body.id));
  assert(![...exportIds].some(id=>/^frame-(stand-|profile-|hardware-(cabinet|stand|profile))/.test(id)));
  assert(pumpIds.every(id=>exportIds.has(id)));
  assert(oldEditor.assembly.components.some(c=>c.id===body.id));
  const restored=model.recoverMissingCabinet(cleaned,assembly,work.next);
  assert.equal(restored.components.filter(c=>c.equipmentId===priced.id&&c.frameMount?.role==='cabinet').length,1);
  assert.equal(restored.components.filter(c=>c.frameMount?.role.startsWith('stand-')).length,2);
  assert.deepEqual(restored.components.find(c=>c.id===manual.id)?.position,manual.position);

  await t.test('turning off separate installation remounts an automatically parked legacy cabinet while respecting its manual position or lock',()=>{
   // Keep the saved pump-only frame and recreate the old automatic staging pose.
   const oldLayout=structuredClone(separate.work.next);
   oldLayout.entities['station-settings'].cabinetSeparate=false;
   const nearby=model.buildAssembly(oldLayout,catalogs.pumps,{version:1,profiles:{[variantId]:profile}}).components.find(c=>c.id==='frame-cabinet');
   assert.equal(nearby.frameMount,undefined);
   assert.deepEqual(nearby.position,nearby.autoPose.position);
   const legacy=structuredClone(separate.assembly);
   delete legacy.separateCabinetEquipmentId;
   legacy.components.push(nearby);
   const saved=model.normalizeEditor(JSON.parse(JSON.stringify({...model.emptyEditor(),assembly:legacy}))).assembly;
   assert.equal(saved.components.find(c=>c.id==='frame').channelFrame.cabinetSeparate,true);
   const remounted=model.recoverMissingCabinet(saved,assembly,work.next);
   const bodies=remounted.components.filter(c=>c.equipmentId===priced.id);
   assert.equal(bodies.length,1);
   assert.equal(bodies[0].frameMount?.role,'cabinet');
   assert.deepEqual(bodies[0].position,body.position);
   assert.equal(remounted.components.filter(c=>c.frameMount?.role.startsWith('stand-')).length,2);
   assert.equal(model.recoverMissingCabinet(remounted,assembly,work.next),remounted);
   for(const patch of [{position:[...nearby.position.slice(0,2),nearby.position[2]+100]},{locked:true}]) {
    const userPlaced=model.editComponent(saved,{id:nearby.id,patch});
    assert.equal(model.recoverMissingCabinet(userPlaced,assembly,work.next),userPlaced);
   }
  });
 });

 await t.test('reopening the earlier frame without cabinet dimensions restores its enclosure and stands once',()=>{
  const previous=structuredClone(p);
  delete previous.entities['station-spec'].items.find(row=>row.option==='controlCabinet').cabinetDimensions;
  const old=buildFrame(previous).assembly;
  const saved=model.normalizeEditor(JSON.parse(JSON.stringify({...model.emptyEditor(),assembly:old}))).assembly;
  const stands=scene=>scene.components.filter(c=>c.frameMount?.role.startsWith('stand-'));
  assert(!saved.components.some(c=>c.id==='frame-cabinet'));
  assert.equal(stands(saved).length,0);
  const recovered=model.recoverMissingCabinet(saved,assembly,work.next);
  assert.equal(recovered.components.filter(c=>c.equipmentId===priced.id).length,1);
  assert.equal(stands(recovered).length,2);
  assert.equal(model.recoverMissingCabinet(recovered,assembly,work.next),recovered);
  const moved=model.editComponent(recovered,{id:'frame-cabinet',patch:{hidden:true,position:[345,678,1234],locked:true}});
  assert.equal(model.recoverMissingCabinet(moved,assembly,work.next),moved);
  const manual=structuredClone(saved);
  manual.components.push({...body,id:'my-cabinet',sourceKey:'manual',frameMount:undefined,equipmentId:undefined});
  assert.equal(model.recoverMissingCabinet(manual,assembly,work.next),manual);
  const locked=model.editComponent(saved,{id:'frame',patch:{locked:true}});
  const beside=model.recoverMissingCabinet(locked,assembly,work.next);
  assert.equal(stands(beside).length,0);
  const parked=beside.components.find(c=>c.id==='frame-cabinet');
  assert.equal(parked?.equipmentId,priced.id);
  assert.equal(parked.frameMount,undefined);
  assert.equal(beside.components.find(c=>c.id==='frame').locked,true);
 });
});

test('reviewed CDM flow correction keeps the pinned mounting aligned with all pump feet in new and saved scenes',async()=>{
 const rows=await json('data/vertical-pump-mountings-reviewed.json'),models=await json('data/prepared-pump-cad-models.json');
 const row=rows.rows.find(r=>r.variantId==='CNP:CDM:1100120430'),profile=models.models[row.variantId].profile;
 const mounting={...structuredClone(row.mounting),flangeFaceToFaceMm:320},before=JSON.stringify(mounting);
 const profiles={version:1,profiles:{318:profile}},lines={version:1,revision:'vertical-test',items:{},issues:[]};
 const {work,p,pumps,assembly}=integration(false,mounting,150,50,1.8,profiles);
 const check=scene=>{
  const frame=scene.components.find(c=>c.id==='frame'),g=frame.channelFrame;
  for(const placement of g.pumps){
   const pump=scene.components.find(c=>c.id===`pump-1-318-${placement.id.split('-').at(-1)}`);
   assert.equal(pump.cadSource.hash,profile.sourceHash);assert.equal(placement.cad.sourceHash,profile.sourceHash);
   const feet=pump.ports.filter(port=>port.id.startsWith('frame-foot-'));assert.equal(feet.length,4);
   const holes=g.holes.filter(h=>h.owner===placement.id).map(h=>world(frame,[h.y,g.heightMm,-h.x]));
   for(const foot of feet)assert(holes.some(h=>h.distanceTo(world(pump,foot.point))<.001),'CAD foot meets its drilled frame hole');
  }
 };
 check(assembly);assert.equal(work.frameResult.channel.geometry.widthMm%50,0);assert.equal(JSON.stringify(mounting),before);
 const stale=structuredClone(assembly);
 for(const [i,pump]of stale.components.filter(c=>c.kind==='pump').entries()){
  pump.position=[0,i*530,pump.position[2]];pump.autoPose={position:[...pump.position],rotation:[...pump.rotation]};
  pump.ports=pump.ports.filter(port=>!port.id.startsWith('frame-foot-'));
 }
 for(const corrected of [model.refreshModelAssets(stale,p,pumps,profiles,lines),model.mergeAssembly(stale,assembly)]){
  check(corrected);check(model.normalizeEditor({version:1,assembly:JSON.parse(JSON.stringify(corrected))}).assembly);
 }
 const manual=structuredClone(stale),pump=manual.components.find(c=>c.kind==='pump');pump.position=[123,456,789];pump.locked=true;
 for(const corrected of [model.refreshModelAssets(manual,p,pumps,profiles,lines),model.mergeAssembly(manual,assembly)])assert.deepEqual(corrected.components.find(c=>c.id===pump.id).position,pump.position);
});

test('CDM120 and CDM150 schematic fallbacks follow the calculated frame through refresh, merge and reopening',async()=>{
 const rows=await json('data/vertical-pump-mountings-reviewed.json'),models=await json('data/prepared-pump-cad-models.json');
 for(const id of ['CNP:CDM:1100104957','CNP:CDM:1100105226']){
  const row=rows.rows.find(r=>r.variantId===id),profile=models.models[id].profile;
  const profiles={version:1,profiles:{318:profile}},lines={version:1,revision:'vertical-test',items:{},issues:[]};
  const {p,pumps,assembly}=integration(false,row.mounting,500,50,1.8,profiles,900);
  const check=scene=>{
   const frame=scene.components.find(c=>c.id==='frame');assert(frame.channelFrame,id);
   for(const placement of frame.channelFrame.pumps){
    const c=scene.components.find(c=>c.id===`pump-1-318-${placement.id.split('-').at(-1)}`);
    assert.equal(c.cadSource,undefined);assert.equal(c.meshUrl,undefined);
    assert(!c.ports.some(port=>port.id.startsWith('frame-foot-')));
    assert.match(c.sourceNote,/нет подтверждённой привязки/);
    const a=c.ports.find(port=>port.id==='inlet'),b=c.ports.find(port=>port.id==='outlet');
    const hardware=p.entities['station-spec'].frameCalculation.channel.hardwareGroups.find(g=>g.owner===placement.id)?.hardware;
    const lift=hardware?.supportLift??hardware?.head??0;
    assert(Math.abs(c.position[0]+(a.point[0]+b.point[0])/2-placement.y)<.001,id);
    assert(Math.abs(c.position[1]-placement.x)<.001,id);
    assert(Math.abs(c.position[2]+c.bounds[2]-frame.channelFrame.heightMm-lift)<.001,id);
   }
  };
  check(assembly);
  const stale=structuredClone(assembly);
  for(const [i,c]of stale.components.filter(c=>c.kind==='pump').entries()){
   c.position=[0,i*900,c.position[2]];c.autoPose={position:[...c.position],rotation:[...c.rotation]};
  }
  for(const scene of [model.refreshModelAssets(stale,p,pumps,profiles,lines),model.mergeAssembly(stale,assembly)]){
   check(scene);check(model.normalizeEditor({version:1,assembly:JSON.parse(JSON.stringify(scene))}).assembly);
  }
  for(const locked of [false,true]){
   const manual=structuredClone(stale),c=manual.components.find(c=>c.kind==='pump');c.position=[123,456,789];c.locked=locked;
   for(const scene of [model.refreshModelAssets(manual,p,pumps,profiles,lines),model.mergeAssembly(manual,assembly)])assert.deepEqual(scene.components.find(p=>p.id===c.id).position,c.position);
  }
 }
});

test('pinned frame clearances reach node calculation, serialization and the 3D assembly',()=>{
 const values={verticalStandHoleClearanceMm:85,verticalTankChannelGapMm:210};
 const {work,p,assembly}=integration(false,m,500,undefined,undefined,undefined,530,undefined,values),g=work.frameResult.channel.geometry;
 assert.equal(work.frameResult.rules.channel.verticalStandHoleClearanceMm,85);
 assert.equal(g.verticalClearances.standMinimumMm,85);
 assert.equal(g.verticalClearances.tankMinimumMm,210);assert(g.verticalClearances.tankMm>=210);
 const stored=JSON.parse(JSON.stringify(p)).entities['station-settings'].baseValues.values.preferences.frame;
 for(const [key,value] of Object.entries(values))assert.equal(stored[key],value);
 const normalized=model.normalizeEditor({version:1,assembly}).assembly;
 assert.deepEqual(normalized.components.find(c=>c.id==='frame').channelFrame,g);
});

test('legacy offset snapshots retain their values while the new longitudinal rail determines the pump placement',()=>{
 for(const mass of [50,500])for(const offset of [-100,0,100]){
  const {work,p,assembly}=integration(false,m,mass,undefined,undefined,undefined,530,offset);
  const result=work.frameResult,g=result.channel.geometry;
  assert.equal(result.rules.channel.verticalPumpSuctionOffsetMm,offset);
  assert.equal(result.layout.pumps.length,3);
  for(const placement of result.layout.pumps){
   const holes=result.layout.holes.filter(h=>h.owner===placement.id);
   for(const [i,hole]of holes.entries())assert.equal(hole.y,placement.y+m.holes[i].y);
   assert.equal(holes.filter(h=>h.memberId==='front').length,2);
  }
  const saved=model.normalizeEditor({version:1,assembly:JSON.parse(JSON.stringify(assembly))}).assembly;
  for(const [i,pump] of saved.components.filter(c=>c.kind==='pump').entries()){
   const a=pump.ports.find(p=>p.id==='inlet'),b=pump.ports.find(p=>p.id==='outlet');
   assert(Math.abs((world(pump,a.point).x+world(pump,b.point).x)/2-g.pumps[i].y)<.001);
  }
  assert.equal(JSON.parse(JSON.stringify(p)).entities['station-settings'].baseValues.values.preferences.frame.verticalPumpSuctionOffsetMm,offset);
 }
 for(const offset of [-1000,1000])assert.doesNotThrow(()=>calc([pump],options,{verticalPumpSuctionOffsetMm:offset}));
 for(const offset of [-1000.01,1000.01,NaN,Infinity])assert.throws(()=>calc([pump],options,{verticalPumpSuctionOffsetMm:offset}),/verticalPumpSuctionOffsetMm/);
});

test('a saved project with the old width factor uses the same new frame as a project with default rules',()=>{
 const {work,p,assembly}=integration(false,m,500,120,2.15),g=work.frameResult.channel.geometry;
 assert.equal(work.frameResult.rules.channel.verticalWidthFactor,2.15);
 assert.equal(g.widthMm,integration().work.frameResult.channel.geometry.widthMm);
 assert.equal(JSON.parse(JSON.stringify(p)).entities['station-settings'].baseValues.values.preferences.frame.verticalWidthFactor,2.15);
 const normalized=model.normalizeEditor({version:1,assembly}).assembly;
 assert.equal(normalized.components.find(c=>c.id==='frame').channelFrame.widthMm,g.widthMm);
});

test('opening an older automatic 3D frame displays the new revision and keeps manual placement',()=>{
 const {assembly}=integration();
 const previous=structuredClone(assembly),frame=previous.components.find(c=>c.id==='frame');
 frame.channelFrame.revision='vertical-channel-frame-v4';
 const oldLength=Math.ceil(frame.channelFrame.lengthMm/50)*50;
 frame.channelFrame.lengthMm=oldLength;
 for(const rail of frame.channelFrame.members.filter(m=>m.id==='front'||m.id==='rear'))rail.end=oldLength;
 const previousFirst=frame.channelFrame.members.find(m=>m.id==='pump-1-0-support-0');
 const previousLast=frame.channelFrame.members.find(m=>m.id==='tank-support-1');
 previousFirst.opening=1;previousLast.opening=-1;
 previous.components.push({...model.addManualPipe(previous,'manual-preview').components.at(-1)});
 const before=JSON.stringify(previous);
 const upgraded=model.refreshSavedVerticalFrame(previous,assembly);
 const updatedFrame=upgraded.components.find(c=>c.id==='frame').channelFrame;
 assert.equal(updatedFrame.revision,VERTICAL_CHANNEL_REVISION);
 assert.notEqual(updatedFrame.lengthMm,oldLength);
 assert.equal(updatedFrame.lengthMm,assembly.components.find(c=>c.id==='frame').channelFrame.lengthMm);
 assert.equal(updatedFrame.members.find(m=>m.id===previousFirst.id).opening,-1);
 assert.equal(updatedFrame.members.find(m=>m.id===previousLast.id).opening,1);
 assert(upgraded.components.some(c=>c.id==='manual-preview'));
 assert.equal(JSON.stringify(previous),before);
 frame.locked=true;
 assert.equal(model.refreshSavedVerticalFrame(previous,assembly),previous);
});

test('M12 pump washers fit 8P flat flanges and all four through kits reach 3D and the BOM',()=>{
 const mounting={...m,boltDiameterMm:12,holes:m.holes.map(h=>({...h,diameterMm:14}))};
 const {work,assembly}=integration(false,mounting,150),g=work.frameResult.channel.geometry;
 assert.equal(g.profile.name,'8П');
 const groups=work.frameResult.channel.hardwareGroups.filter(group=>group.owner.startsWith('pump-'));
 assert.equal(groups.length,3,JSON.stringify(work.frameResult.channel.issues));
 for(const group of groups){
  assert.equal(group.hardware.joint,'through');assert.equal(group.hardware.diameter,12);assert.equal(group.hardware.centers.length,4);
  const hardware=assembly.components.find(c=>c.id===group.id);assert(hardware);
  const frame=assembly.components.find(c=>c.id==='frame');
  const centers=hardware.frameHardware.centers.map(p=>world(hardware,p));
  for(const hole of g.holes.filter(h=>h.owner===group.owner)){
   assert(centers.some(p=>p.distanceTo(world(frame,[hole.y,g.heightMm,-hole.x]))<.001));
   const member=g.members.find(m=>m.id===hole.memberId),cross=member.axis==='x'?hole.y:hole.x;
   const offset=member.opening===1?cross-member.cross:member.cross+g.profile.width-cross;
   assert(offset-hole.clearanceMm>=g.profile.web+g.profile.rootRadius-.001);
   assert(offset+hole.clearanceMm<=g.profile.width-g.profile.toeRadius+.001);
  }
 }
 const kit=groups[0].hardware.parts,parts=work.frameResult.parts;
 assert.equal(parts.find(p=>p.componentId===kit.bolt.id).quantity,12);
 assert.equal(parts.find(p=>p.componentId===kit.nut.id).quantity,12);
 assert.equal(parts.find(p=>p.componentId===kit.washer.id).quantity,24);
 assert(!work.frameResult.channel.issues.some(i=>i.code.startsWith('channel-fastener-pump-')));
});

test('square 800 body and stand holes align through the vertical channel adapters',async()=>{
 const {work,assembly}=integration(true),g=work.frameResult.channel.geometry;
 assert(g.cabinetAdapter);
 const native=await json('data/square-cabinet-models.json');
 const cabinet=assembly.components.find(c=>c.id==='frame-cabinet');
 assert.equal(cabinet.cadSource.hash,native.cabinets['800'].sourceHash);
 const groups=assembly.components.filter(c=>c.id.startsWith('frame-hardware-cabinet-profile-'));
 assert.equal(groups.length,2);
 assert(groups.every(c=>c.frameHardware.clamp===22.2&&c.frameHardware.length>=40));
 const axes=groups.flatMap(c=>c.frameHardware.centers.map(p=>world(c,p)));
 for(const p of native.cabinets['800'].mountingPoints){
  const point=world(cabinet,p);
  assert(axes.some(axis=>Math.abs(axis.y-point.y)<1e-5&&Math.abs(axis.z-point.z)<1e-5));
 }
});

test('the outward cabinet overhang keeps native feet and through fasteners aligned after saving',async()=>{
 const {work,assembly}=integration(),g=work.frameResult.channel.geometry;
 assert.equal(g.cabinet.side,'discharge');
 const standModels=await json('data/frame-stand-models.json');
 for(const scene of [assembly,model.normalizeEditor({version:1,assembly:JSON.parse(JSON.stringify(assembly))}).assembly]){
  const frame=scene.components.find(c=>c.id==='frame'),cabinet=scene.components.find(c=>c.id==='frame-cabinet');
  const corners=[0,3].flatMap(i=>[1,4].flatMap(j=>[2,5].map(k=>world(cabinet,[cabinet.bounds[i],cabinet.bounds[j],cabinet.bounds[k]]))));
  assert(Math.max(...corners.map(p=>p.x))>g.widthMm,'cabinet extends beyond the structural frame');
  const holes=g.holes.filter(h=>h.owner==='cabinet').map(h=>world(frame,[h.y,g.heightMm,-h.x]));
  const base=scene.components.find(c=>c.id==='frame-hardware-stand-bases');
  assert.equal(base.frameHardware.joint,'through');
  const lift=base.frameHardware.supportLift??base.frameHardware.head;
  const axes=base.frameHardware.centers.map(p=>world(base,p));
  for(const side of ['left','right']){
   const stand=scene.components.find(c=>c.id===`frame-stand-${side}`);
   const asset=Object.values(standModels.assets).find(a=>a.sourceHash===stand.cadSource.hash);
   for(const point of asset.mountingPoints){
    const actual=world(stand,point).add(new Vector3(0,0,-lift));
    assert(holes.some(h=>h.distanceTo(actual)<.001),'native base hole meets drilled beam');
    assert(axes.some(h=>h.distanceTo(actual)<.001),'base fastener meets drilled beam');
   }
  }
  for(const c of scene.components.filter(c=>c.kind==='pump')){
   const placement=g.pumps.find(p=>c.id.endsWith('-'+p.id.split('-').at(-1)));
   const inlet=c.ports.find(p=>p.id==='inlet'),outlet=c.ports.find(p=>p.id==='outlet');
   assert(Math.abs((world(c,inlet.point).x+world(c,outlet.point).x)/2-placement.y)<.001);
  }
 }
 assert.match(channelFrameSvg(work.frameResult.channel),/ШУ · дверцы наружу/);
});

test('hidden pipeline includes C-profiles, tank hardware, welding and paint in one frame assembly; native mount axes coincide in 3D',async()=>{
 const {work,p,assembly}=integration(),g=work.frameResult.channel.geometry;assert.equal(g.arrangement,'vertical');assert(g.cabinetAdapter);assert(g.tank);
 const pumpFasteners=work.frameResult.channel.hardwareGroups.filter(group=>group.owner.startsWith('pump-'));
 assert.equal(pumpFasteners.length,3);
 assert(pumpFasteners.every(group=>group.hardware.joint==='through'&&group.hardware.parts.nut&&!group.hardware.parts.rivet&&group.hardware.length===40));
 const frame=assembly.components.find(c=>c.id==='frame'),cabinet=assembly.components.find(c=>c.id==='frame-cabinet'),profiles=assembly.components.filter(c=>c.frameProfile);assert.equal(profiles.length,2);assert.equal(assembly.components.filter(c=>c.id.startsWith('frame-hardware-cabinet-profile-')).length,2);
 const native=await json('data/frame-cabinet-models.json'),stands=await json('data/frame-stand-models.json');
 const lift=owner=>{const h=work.frameResult.channel.hardwareGroups.find(g=>g.owner===owner).hardware;return h.supportLift??h.head;};
 for(const point of native.assets['800'].mountingPoints){const q=world(cabinet,point);assert(profiles.some((c,i)=>c.frameProfile.holes.some(z=>world(c,[20+lift(`profile-${i}`),0,z]).distanceTo(q)<.001)),'cabinet hole meets C-profile with rivet head allowance');}
 for(const side of ['left','right']){const stand=assembly.components.find(c=>c.id===`frame-stand-${side}`),asset=Object.values(stands.assets).find(a=>a.sourceHash===stand.cadSource.hash);for(const point of asset.cabinetPoints){const q=world(stand,point);assert(profiles.some(c=>c.frameProfile.holes.some(z=>world(c,[-lift(`stand-${side}`),0,z]).distanceTo(q)<.001)),'stand hole meets C-profile with rivet head allowance');}}
 const tank=assembly.components.find(c=>c.tankMount?.role==='tank'),asset=assets.rows.find(a=>a.volumeL===100);assert(tank);assert.equal(tank.cadSource.hash,asset.sourceHash);const holes=g.holes.filter(h=>h.owner==='tank').map(h=>world(frame,[h.y,g.heightMm+lift('tank'),-h.x]));for(const point of asset.mountingPoints)assert(holes.some(h=>h.distanceTo(world(tank,point))<.001));
 const hardware=assembly.components.find(c=>c.id==='frame-hardware-tank');assert(hardware,JSON.stringify(work.frameResult.channel.issues));assert.equal(hardware.frameHardware.centers.length,3);
 const saved=model.normalizeEditor({version:1,assembly}).assembly;assert.deepEqual(saved.components.find(c=>c.id==='frame').channelFrame,g);
 assert(Math.abs(frame.bounds[5]-frame.bounds[2]-g.lengthMm)<1e-6);
 const frameRow=p.entities['station-spec'].items.find(row=>row.option==='frame');
 const cuts=frameRow.frameAssembly.parts.filter(part=>part.lengthMm&&part.name.startsWith(`Швеллер ${g.profile.name},`));
 const rails=cuts.find(part=>Math.abs(part.lengthMm-g.lengthMm)<1e-6);
 assert.equal(rails?.quantity,2);
 const totalCut=cuts.reduce((sum,part)=>sum+part.lengthMm*part.quantity,0);
 assert(Math.abs(totalCut-work.frameResult.channel.stockLengthMm)<1e-5);
 assert(Math.abs(totalCut/1000*g.profile.kgM-work.frameResult.channel.stockMassKg)<1e-5);
 const parent=p.entities['station-spec'].items.filter(r=>r.option==='frame');assert.equal(parent.length,1);assert(!p.entities['station-spec'].items.flatMap(r=>r.hydraulicAssembly?.parts??[r]).some(r=>/tank-mount-/.test(r.assemblyRole??'')));assert.equal(cuts.reduce((s,p)=>s+p.quantity,0),g.members.length);assert(work.frameResult.parts[0].children.some(p=>p.role==='profile'&&p.quantity===2&&p.lengthMm===g.cabinetAdapter.widthMm));assert(work.frameResult.parts[0].children.some(p=>p.role==='frame-painting'));
 const moved={...frame,position:[20,40,70],rotation:[90,0,30]};const anchor=floorTankAnchor({...assembly,components:assembly.components.map(c=>c===frame?moved:c)},assembly.components.find(c=>c.kind==='pump'),tank);assert(world(moved,tank.tankMount.frameAnchor).distanceTo(new Vector3(...anchor.position))<.001);
});
import {readFile} from 'node:fs/promises';
import {STLLoader} from 'three/examples/jsm/loaders/STLLoader.js';
import {Mesh,MeshBasicMaterial,DoubleSide,Raycaster} from 'three';
test('normalized tank STEP meshes have actual open foot holes and bearing faces at calculated axes',async()=>{
 for(const asset of assets.rows){const raw=await readFile(new URL('../public'+asset.meshUrl,import.meta.url));const mesh=new Mesh(new STLLoader().parse(raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.byteLength)),new MeshBasicMaterial({side:DoubleSide}));mesh.updateMatrixWorld();const cast=(x,y)=>new Raycaster(new Vector3(x,y,4),new Vector3(0,0,-1),0,6).intersectObject(mesh);
 for(const [x,y]of asset.mountingPoints){assert.equal(cast(x,y).length,0,`WAV${asset.volumeL} has through hole`);assert([[8,0],[-8,0],[0,8],[0,-8]].some(([dx,dy])=>cast(x+dx,y+dy).some(h=>Math.abs(h.point.z)<1.6)),`WAV${asset.volumeL} rests on frame`);}mesh.geometry.dispose();mesh.material.dispose();
 }
});
