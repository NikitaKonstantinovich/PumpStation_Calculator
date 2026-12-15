import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { readCatalogSnapshot } from '../services/local-storage/node-catalog.mjs';
import { loadTs } from './load-ts.mjs';

const root = process.env.PSC_CAD_ROOT_URL ?? new URL('../../../../', import.meta.url);
const path = fileURLToPath(new URL('database/catalog-v2/pumps.sqlite', root));
const testOptions = { skip: !existsSync(path) && 'Local canonical catalogue is unavailable' };
const load = path => loadTs(new URL(path, import.meta.url));

test('The working catalogue connects only reviewed inline grids, flange faces and mass sources', testOptions, async () => {
  const snapshot = readCatalogSnapshot(path);
  const td = snapshot.items.filter(({pump:p})=>p.manufacturer==='CNP' && p.series==='TD');
  const epp = snapshot.items.filter(({pump:p})=>p.manufacturer==='Aquastrong' && p.series==='EPP');
  const {readMounting} = await load('../app/frame-calculation/project.ts');
  const {preparedPumpCadModel} = await load('../app/model-editor/prepared-pump-cad.ts');
  for (const [rows, count, gridCount, facesCount] of [[td,287,90,196],[epp,124,119,89]]) {
    assert.equal(rows.length,count);
    assert.equal(rows.filter(({pump:p})=>p.mounting.frameV1).length,gridCount);
    assert.equal(rows.filter(({pump:p})=>p.mounting.cadConnectionFaces).length,facesCount);
    for(const {pump} of rows){
      const {frameV1,cadConnectionFaces} = pump.mounting;
      assert(pump.weightKg>0);
      if(frameV1) assert(readMounting(frameV1));
      if(!cadConnectionFaces) continue;
      const profile = preparedPumpCadModel(pump)?.profile;
      assert.equal(profile.sourceHash,cadConnectionFaces.sourceHash);
      const layout=pump.mounting.cadConnectionFaces.layoutMatchesDrawing;
      assert.deepEqual(new Set(profile.ports.map(p=>p.id)),new Set(layout?['inlet','outlet']:['port-a','port-b']));
      assert(profile.ports.every(p=>p.dn===pump.inletDn));
      assert.equal(profile.ports.find(p=>p.id==='inlet')?.axis[0],layout?(cadConnectionFaces.inletFace==='port-a'?-1:1):undefined);
      if(pump.series==='EPP'){
        assert(profile.ports.every(p=>p.pn===(layout?pump.fluid.maxWorkingPressureBar:undefined)));
        if(!layout||pump.inlet.flange_drilling_conflict)assert(profile.ports.every(p=>p.provisional));
      }
      assert.equal(preparedPumpCadModel({...pump,frequencyHz:60}),undefined);
    }
  }
  assert.equal(epp.filter(({pump:p})=>p.selectable).length,120);
  const selectable=td.filter(({pump:p})=>p.selectable).map(({pump})=>pump);
  assert.equal(selectable.length,106);
  assert(selectable.every(p=>p.inlet.pn_nominal_bar===16&&p.outlet.pn_nominal_bar===16));
  assert.equal(selectable.filter(p=>p.mounting.optionalFoundationPlate?.frameV1).length,75);
  const td32=selectable.find(p=>p.model==='TD32-40G/2');
  assert.equal(td32.mounting.optionalFoundationPlate.frameV1.foundationPlate.type,'A');
  assert.equal(td32.mounting.optionalFoundationPlate.pumpMountingPitch.valueMm,144);
  assert.equal(td32.dimensions.sourceValues.find(v=>v.symbol==='B5').valueMm,144);
  assert.equal(td32.dimensions.sourceValues.find(v=>v.symbol==='B5').catalogueReportedValueMm,44);
  const td40=selectable.filter(p=>p.inletDn===40);
  assert.equal(td40.length,8);
  for(const p of td40)for(const port of [p.inlet,p.outlet]){
    assert.equal(port.flange_drilling.boltCircleMm,110);
    assert.equal(port.flange_drilling.boltHoleMm,18);
    assert.equal(port.flange_drilling.boltHoles,4);
    assert.equal(port.drawing_drilling.pdfPage,23);
    assert.equal(port.superseded_drawing_drilling.boltCircleMm,100);
    assert.equal(port.flange_drilling_conflict,undefined);
  }
  assert.equal(epp.filter(({pump:p})=>p.inlet.flange_drilling_conflict).length,3);
  assert.equal(epp.filter(({pump:p})=>p.inlet.drawing_drilling).length,121);
  for(const {pump:p,provenance} of epp)for(const port of [p.inlet,p.outlet]){
    assert.equal(port.pn_nominal_bar,p.fluid.maxWorkingPressureBar);
    assert.equal(port.pn_designation,`PN${port.pn_nominal_bar}`);
    assert.equal(port.pn_status,'owner_accepted_pump_working_pressure');
    assert(provenance.sources.some(s=>s.id===port.flange_pn_evidence.assignment.workingPressureSourceId));
  }
  assert.equal(epp.filter(({pump:p})=>p.selectable&&p.inlet.pn_nominal_bar===12).length,5);
  for(const {pump:p} of epp.filter(({pump:p})=>p.inlet.flange_drilling_conflict)){
    assert.equal(p.inlet.drawing_drilling.boltHoleMm,19);
    assert.equal(p.inlet.step_drilling_reference.boltHoleMm,18);
    assert.equal(p.outlet.step_drilling_reference.boltCircleMm,160);
    assert.equal(p.inlet.step_drilling_reference.sourceHash,p.mounting.cadConnectionFaces.sourceHash);
    assert.equal(p.inlet.flange_drilling,undefined);
  }
  assert.equal(epp.filter(({provenance:p})=>p.mass?.basis==='gross').length,11);
  assert.equal(epp.filter(({provenance:p})=>p.mass?.basis==='analogue').length,3);
  const reference=epp.find(({pump:p})=>p.id==='AQUASTRONG:EPP:selector:15355').pump;
  assert.equal(reference.mounting.frameV1.boltDiameterMm,16);
  assert.equal(reference.mounting.frameV1.clampHeightMm,null);
  assert.equal(reference.mounting.frameV1.cad,undefined);
  const threaded=epp.find(({pump:p})=>p.id==='AQUASTRONG:EPP:selector:325').pump;
  assert.equal(threaded.mounting.mountingThreadReference.thread,'M12');
  assert.equal(threaded.mounting.frameV1,undefined);
});

test('Reviewed inline mounting works across catalogue brands and retains the factory plate B gap', testOptions, async () => {
  const snapshot=readCatalogSnapshot(path);
  const {createProject}=await load('../app/project-config.ts');
  const {beginFrame,selectFrameConstruction,placeFrame}=await load('../app/frame-calculation/project.ts');
  const {channelFasteners}=await load('../app/frame-calculation/channel-fasteners.ts');
  const catalog=await import('node:fs/promises').then(fs=>fs.readFile(new URL('../public/binding-components.json',import.meta.url),'utf8')).then(JSON.parse);
  const active=snapshot.items.map(r=>r.pump).filter(p=>p.type==='inline'&&p.selectable);
  assert.equal(active.length,665);
  assert.equal(active.filter(p=>p.manufacturer==='VANDJORD'&&p.mounting.frameV1.clampHeightMm>0).length,206);
  assert.equal(active.filter(p=>p.manufacturer==='ONIS'&&p.mounting.frameV1?.boltDiameterMm>0).length,86);
  assert.equal(active.filter(p=>p.series==='TL'&&p.mounting.frameV1?.boltDiameterMm===12).length,14);
  const calculate=pump=>{
    const project=createProject();
    project.entities['station-settings'].cabinetSeparate=true;
    Object.assign(project.entities['system-input'],{selectedPumpId:pump.id,workingPumpCount:1,reservePumpCount:0});
    return placeFrame(selectFrameConstruction(beginFrame({next:project,resources:{pumps:[pump],components:catalog}})));
  };
  const epp=active.find(p=>p.model==='EPP125-10-7.5/4N');
  const eppFrame=calculate(epp);
  const group=channelFasteners(eppFrame).groups.find(g=>g.owner==='pump-1-0');
  assert.equal(group.hardware.diameter,18);
  assert.equal(group.hardware.length,70);
  assert.equal(group.hardware.centers.length,4);
  assert(eppFrame.result.channel.geometry.profile.width>=52);
  const low=active.find(p=>p.model==='EPP65-40-5.5/2N');
  assert(low.weightKg<100);
  assert.equal(calculate(low).result.channel.geometry.profile.name,'10П');
  const large=active.find(p=>p.series==='TPV'&&p.mounting.frameV1.boltDiameterMm===24);
  assert.equal(calculate(large).result.channel.geometry.profile.name,'16П');
  const a=active.find(p=>p.manufacturer==='CNP'&&p.model==='TD50-59G/2');
  assert.equal(a.mounting.optionalFoundationPlate.frameV1.clampHeightMm,10);
  assert.equal(a.mounting.optionalFoundationPlate.frameV1.foundationPlate.heightMm,35);
  const b=active.find(p=>p.id==='CNP:TD:part:21615');
  const bFrame=calculate(b);
  assert.equal(b.mounting.optionalFoundationPlate.frameV1.boltDiameterMm,18);
  assert.equal(b.mounting.optionalFoundationPlate.frameV1.clampHeightMm,null);
  assert.equal(channelFasteners(bFrame).groups.some(g=>g.owner==='pump-1-0'),false);
  assert(bFrame.result.issues.some(i=>/TD100-35G\/2: М18, плита B, нужна высота зажима/.test(i.message)));
});

test('CNP matched support and EPP drawing-aligned CAD keep the measured ports in a station scene', testOptions, async () => {
  const snapshot = readCatalogSnapshot(path);
  const {preparedPumpCadModel} = await load('../app/model-editor/prepared-pump-cad.ts');
  const {resolveStationPumpLayout} = await load('../app/model-editor/pump-spatial.ts');
  const {reviewedChannelMount} = await load('../app/frame-calculation/channel-mountings.ts');
  const {readMounting} = await load('../app/frame-calculation/project.ts');
  const {mergePreparedPumpLibrary} = await load('../app/model-editor/library.ts');
  const td = snapshot.items.find(({pump:p})=>p.series==='TD' && p.manufacturer==='CNP' && p.mounting.frameV1?.cad).pump;
  const epp = snapshot.items.find(({pump:p})=>p.model==='EPP50-35-3/2N' && p.mounting.cadConnectionFaces?.layoutMatchesDrawing).pump;
  const tdProfile = preparedPumpCadModel(td).profile;
  const eppProfile = preparedPumpCadModel(epp).profile;
  for(const [pump,profile] of [[td,tdProfile],[epp,eppProfile]]){
    const layout = resolveStationPumpLayout(pump,profile);
    assert.equal(layout.info.envelope,'cad');
    assert.deepEqual(layout.ports.map(p=>p.id),profile.ports.map(p=>p.id));
    assert.equal(layout.info.schematic,undefined);
  }
  const mount = reviewedChannelMount(td,readMounting(td.mounting.frameV1));
  assert.equal(mount.mounting.cad.sourceHash,tdProfile.sourceHash);
  assert.equal(mount.mounting.holes.length,4);
  const eppMount = readMounting(epp.mounting.frameV1);
  assert.deepEqual(eppMount.bounds, {minX:-127.5, maxX:127.5, minY:-200, maxY:200});
  assert.deepEqual(reviewedChannelMount(epp,eppMount).bodyBounds,eppMount.bounds);
  // A horizontal installation needs a CAD footprint before the body can be placed.
  const horizontal = {...epp, mounting:{...epp.mounting, orientation:'horizontal'}};
  assert.equal(reviewedChannelMount(horizontal,eppMount).bodyBounds,null);
  const existing={id:tdProfile.sourceHash,sourceHash:tdProfile.sourceHash,source:tdProfile.source,
    sources:[tdProfile.source],categories:[],warnings:[],ports:[],name:'TD',units:'mm',status:'ready',
    bounds:tdProfile.bounds,meshUrl:tdProfile.meshUrl};
  const library=mergePreparedPumpLibrary({version:1,models:[existing]});
  assert.deepEqual(library.models.find(m=>m.id===tdProfile.sourceHash).ports.map(p=>p.point),tdProfile.ports.map(p=>p.point));
});

test('Station placement uses the separate TD plate and oriented faces from the pinned catalogue', testOptions, async () => {
  const {createProject} = await load('../app/project-config.ts');
  const {corePlaceStationPumps,rotate} = await load('../app/model-editor/model.ts');
  const {addLineAssemblies} = await load('../app/model-editor/line-assembly.ts');
  const {beginFrame,placeFrame} = await load('../app/frame-calculation/project.ts');
  const pumps=readCatalogSnapshot(path).items.map(({pump})=>pump).filter(p=>p.selectable);
  const first=pumps.find(p=>p.manufacturer==='CNP'&&p.model==='TD32-18G/2');
  const epp=pumps.find(p=>p.model==='EPP80-22-7.5/4N');
  const contested=pumps.find(p=>p.manufacturer==='CNP'&&p.model==='TD40-16G/2');
  const project=createProject();
  const profiles={version:1,profiles:{}}, emptyLines={version:1,items:{}};
  project.entities['station-settings'].cabinetSeparate=true;
  const place=pump=>{
    const input=project.entities['system-input'];
    Object.assign(input,{selectedPumpId:pump.id,workingPumpCount:1,reservePumpCount:0});
    return corePlaceStationPumps(project,[pump],profiles,emptyLines,{}).pumpComponents[0];
  };
  assert.equal(pumps.filter(p=>p.manufacturer==='CNP'&&p.series==='TD'&&place(p).inlineConnectionStatus==='reviewed').length,63);
  const eppReady=pumps.filter(p=>p.manufacturer==='Aquastrong'&&p.series==='EPP'&&place(p).inlineConnectionStatus==='reviewed');
  assert.deepEqual(eppReady.map(p=>p.model).sort(),['EPP200-32-37/4N','EPP200-38-45/4N']);
  const withoutPlate=place(first);
  assert.equal(withoutPlate.inlineConnectionStatus,'reviewed');
  const state=placeFrame(beginFrame({next:project,resources:{pumps:[first]}}));
  assert.deepEqual(state.result.layout.pumps[0].foundationPlate,{type:'A',heightMm:35});
  assert.deepEqual(state.result.layout.holes.filter(h=>h.owner==='pump-1-0').map(h=>[h.y,h.diameterMm]),[[-97.5,14],[97.5,14],[-97.5,14],[97.5,14]]);
  assert(state.result.issues.some(i=>i.code==='pump-foundation-plate'&&i.blocking));
  project.entities['station-spec'].frameCalculation=state.result;
  const withPlate=place(first);
  assert.equal(withPlate.position[2]-withoutPlate.position[2],35);
  const inlet=withPlate.ports.find(p=>p.id==='inlet');
  assert.equal(inlet.pn,16);
  assert.equal(inlet.boltCircleMm,100);
  assert(Math.abs(rotate(inlet.axis,withPlate.rotation)[0]+1)<1e-6);
  const equipmentId='test-inline-flange';
  project.entities['station-spec'].items=[{position:'03.1',section:'suction',assemblyRole:'primary-pump-flange',
    equipmentId,name:'Ответный фланец',details:'PN16',quantity:1,status:'selected'}];
  const connect=(pump,count)=>addLineAssemblies({version:1,components:[pump]},project,profiles,{...emptyLines,
    items:{[equipmentId]:{equipmentId,fidelity:'parametric',issues:[],source:'test',length:20,ports:[
      {...pump.ports.find(p=>p.id==='inlet'),id:'left',point:[0,0,0],axis:[-1,0,0],boltHoles:count},
      {id:'right',point:[20,0,0],axis:[1,0,0],provisional:false},
    ]}}});
  assert.equal(connect(withPlate,4).lineJoints[0].provisional,false);
  assert.equal(connect(withPlate,8).lineJoints[0].provisional,true);
  assert.equal(place(epp).inlineConnectionStatus,'pending');
  assert.equal(connect(place(epp),4).lineJoints.length,0);
  const eppComponent=place(eppReady[0]);
  assert.equal(eppComponent.ports.find(p=>p.id==='inlet').pn,16);
  assert.equal(connect(eppComponent,12).lineJoints[0].provisional,false);
  assert.equal(place(contested).inlineConnectionStatus,'pending');
  assert.equal(place(pumps.find(p=>p.model==='TD40-20G/2')).inlineConnectionStatus,'reviewed');
});

test('The two TD100-35G/2 placeholders recover as CAD without changing their frame positions or adding piping', testOptions, async () => {
  const pump=readCatalogSnapshot(path).items.find(r=>r.variantId==='CNP:TD:part:21615').pump;
  const {createProject}=await load('../app/project-config.ts');
  const {corePlaceStationPumps,recoverInlinePumpModels}=await load('../app/model-editor/model.ts');
  const {addLineAssemblies}=await load('../app/model-editor/line-assembly.ts');
  const {preparedPumpCadModel}=await load('../app/model-editor/prepared-pump-cad.ts');
  const project=createProject(), profiles={version:1,profiles:{}}, lines={version:1,items:{}};
  Object.assign(project.entities['system-input'],{selectedPumpId:pump.id,workingPumpCount:1,reservePumpCount:1});
  const rows=[235,935].map((x,index)=>({id:`pump-1-${index}`,equipmentId:pump.id,x,y:234.5,foundationPlate:{type:'B',heightMm:35}}));
  project.entities['station-spec'].frameCalculation={issues:[],parts:[],layout:{pumps:rows},channel:{geometry:{heightMm:80}}};
  const pending=pump.dimensions.overall_height;
  const oldPump={...pump,dimensions:{...pump.dimensions,overall_height:pending+1}};
  assert.equal(preparedPumpCadModel(oldPump),undefined);
  const place=p=>corePlaceStationPumps(project,[p],profiles,lines,{}).pumpComponents;
  const current=place(oldPump), fresh=place(pump);
  assert(current.every(c=>!c.meshUrl&&c.pumpGeometry.envelope==='incomplete'));
  assert.equal(preparedPumpCadModel(pump).scope,'drawing_reference');
  const saved={version:1,sourceFingerprint:'saved-scene',components:current};
  const available={version:1,sourceFingerprint:'new',components:fresh};
  const recovered=recoverInlinePumpModels(saved,available);
  assert.deepEqual(recovered.components.map(c=>c.position),[[234.5,235,115],[234.5,935,115]]);
  for(const part of recovered.components){
    assert(part.meshUrl.endsWith('-v1.stl'));
    assert.equal(part.parameters.height,897);
    assert.equal(part.pumpGeometry.envelope,'cad');
    assert.equal(part.inlineConnectionStatus,'pending');
    assert.deepEqual(part.ports.map(p=>p.id),['port-a','port-b']);
    assert(part.ports.every(p=>p.provisional));
  }
  project.entities['station-spec'].items=[{position:'03.1',section:'suction',assemblyRole:'primary-pump-flange',
    name:'Фланец',quantity:2,status:'selected'}];
  assert.equal(addLineAssemblies(recovered,project,profiles,lines).lineJoints.length,0);
  const edited={...saved,components:[{...current[0],locked:true,position:[200,300,115],rotation:[0,0,20]},current[1]]};
  const placed=recoverInlinePumpModels(edited,available).components[0];
  assert.deepEqual(placed.position,[200,300,115]);
  assert.deepEqual(placed.rotation,[0,0,20]);
  assert.equal(recoverInlinePumpModels(recovered,available),recovered);
});
