import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {load,json,resources,createProject} from './fixtures/station-specification.mjs';
const {supportCount,supportRows}=await load('frame-calculation/catalog');
const {frameSupportCandidates,supportFasteners}=await load('frame-calculation/supports');
const {chooseLoadHardware}=await load('frame-calculation/hardware');
const {DEFAULT_FRAME_RULES}=await load('frame-calculation/types');
const {loadFrame,weighFrame,finishFrame}=await load('frame-calculation/project');
const {calculateChannelFrame}=await load('frame-calculation/channel');
const {channelFrameParts}=await load('frame-calculation/channel-project');
const {withComponentMasses}=await load('component-mass-catalog');
const model=await load('model-editor/model');
const {cadContents}=await load('cad-export');
const {coreAssessSpecification}=await load('specification-readiness');
const compiled=await build({stdin:{resolveDir:fileURLToPath(new URL('../',import.meta.url)),contents:'export {supportFittingsObject} from "./app/model-editor/frame-support-renderer";'},bundle:true,platform:'node',format:'esm',write:false});
const {supportFittingsObject}=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].text).toString('base64'));
const frames=(await json('data/frame-catalog-import.json')).items;
const items=withComponentMasses([...resources.components.items,...frames]);
const part=(id,kg,role=id)=>({id,name:id,role,quantity:1,unitMassKg:kg,unitPriceRub:1,massRole:role});
const base=[part('pumps',150,'primaryPump'),part('suction',25,'suctionCollector'),part('discharge',25,'dischargeCollector')];
const rules={...DEFAULT_FRAME_RULES};

test('support bands include intermediate lengths and every additional 600 mm',()=>{
 for(const [length,count]of [[600,4],[800,4],[810,6],[850,6],[900,6],[1300,6],[1310,8],[1400,8],[2000,8],[2010,10],[2600,10],[2601,12],[3200,12],[3800,14],[4400,16]]){
  assert.equal(supportCount(length),count);const rows=supportRows(length);assert.equal(rows.length*2,count);assert.equal(rows[0],50);assert.equal(rows.at(-1),length-50);
 }
 for(const bad of [0,-1,NaN,Infinity])assert.equal(supportCount(bad),0);
});

test('only approved models with compression ratings can be selected; water changes the selected capacity',()=>{
 const candidates=frameSupportCandidates(items),known=candidates.filter(s=>s.verified);
 assert.deepEqual(known.map(s=>[s.id,s.capacityKg]).sort(),[['frame-support-1',500],['frame-support-2',45],['frame-support-6',350]]);
 assert.equal(frameSupportCandidates([{...frames.find(i=>i.id==='frame-support-2'),id:'other-brand'}]).length,0);
 const pick=water=>chooseLoadHardware([part('station',100)],4,candidates,[],rules,(d,q)=>supportFasteners(d,q,items),[],water);
 assert.equal(pick(0).support.id,'frame-support-2');assert.equal(pick(150).support.id,'frame-support-6');
 for(const count of [4,6,8,10,12,14]){
  const chosen=chooseLoadHardware([part('station',1000)],count,candidates,[],rules,(d,q)=>supportFasteners(d,q,items),[],100);
  assert(chosen.support);assert(chosen.mass.loadKg/count<=chosen.support.capacityKg);
  const kit=chosen.parts.filter(p=>p.role==='support-hardware');assert.equal(kit.length,3);assert(kit.every(p=>p.quantity===2*count));
  assert(kit.every(p=>p.unitMassKg>0));assert.equal(chosen.mass.waterKg,100);
 }
});

function setup(kind,type='vertical_multistage',channelInputs={},waterKg=100){
 const p=createProject('Supports'),pump={...resources.pumps.find(p=>p.id==='318'),type};
 Object.assign(p.entities['system-input'],{selectedPumpId:pump.id,workingPumpCount:2,reservePumpCount:0});Object.assign(p.entities['station-settings'],{stationType:'utility',membraneTank:false,cabinetSeparate:true});
 const result={version:'test',status:'incomplete',variant:null,layout:null,parts:[part('frame/body',40,'frame')],mass:null,issues:[],liftingApproved:false,rules,sourceFingerprint:'test'};
 const state={work:{original:p,next:p,resources:{...resources,pumps:[pump],components:{...resources.components,items}},reasons:[]},pumps:[{id:pump.id,type}],components:items,base:structuredClone(base),result};
 if(kind==='bent'){
  const v=frames.find(i=>i.id==='bent-frame-410-1000-4-blue').fields.find(f=>f.column==='FRAME_VARIANT').value;
  result.variant={...v,id:'bent-frame-410-1000-4-blue',lengthMm:1000,widthMm:410,thicknessMm:4};
  result.layout={lengthMm:1000,pumps:[],stands:[],holes:[],standDistanceMm:null,profiles:false,issues:[]};
 }else{
  const mounting={verified:true,source:'fixture',holes:[-100,100].flatMap(x=>[-120,120].map(y=>({id:`${x}/${y}`,owner:'pump',x,y,diameterMm:10}))),bounds:{minX:-150,maxX:150,minY:-200,maxY:200},footThicknessMm:15,boltDiameterMm:8};
  const mount={source:'fixture',verified:true,target:type==='end_suction'?'factory-base':'feet',mounting,axisX:0,flowOffsetMm:0,bodyBounds:mounting.bounds,flangeFaceToFaceMm:362,flangeSource:'fixture'};
  const c=calculateChannelFrame([{id:pump.id,type,name:'pump',count:type==='vertical_multistage'?5:2,circuit:1,massKg:150,mounting:mount,spacing:{mm:530,status:'confirmed',source:'fixture'}}],{cabinetSeparate:true,...channelInputs});
  result.channel=c;result.issues=[...c.issues];result.layout={lengthMm:c.geometry.lengthMm,pumps:c.geometry.pumps,stands:[],holes:c.geometry.holes,issues:[],standDistanceMm:null,profiles:false};state.channelProfileCode=c.profile.code;
  state.channelInputs=channelInputs;
  if(type!=='vertical_multistage')channelFrameParts(state);
 }
 weighFrame(state);result.mass.waterKg=waterKg;loadFrame(state);const finished=finishFrame(state);
 return {state,p:finished.next,pump,result};
}

test('bent and channel frames for vertical and horizontal pumps export the calculated wet-load supports',()=>{
 const scenarios=['bent','channel'].flatMap(kind=>['vertical_multistage','horizontal_multistage','end_suction'].map(type=>[kind,type]));
 for(const [kind,type] of scenarios){
  const {p,pump,result}=setup(kind,type),s=result.vibrationSupports;assert(s,`${kind}/${type}`);
  assert.equal(s.count,supportCount(result.layout.lengthMm));assert.equal(result.layout.supports.length,s.count);
  assert.equal(result.mass.waterKg,100);assert(s.loadPerSupportKg<=s.support.capacityKg);
  assert.equal(result.parts.find(p=>p.id==='frame/supports').quantity,s.count);
  const scene=model.buildAssembly(p,[pump],{version:1,profiles:{}});
  const bodies=scene.components.filter(c=>c.frameMount?.role==='support'),kits=scene.components.filter(c=>c.supportFittings);
  assert.equal(bodies.length,s.count,kind);assert.equal(kits.length,s.count);
  const frame=scene.components.find(c=>c.id==='frame'),bearing=frame.channelFrame?0:frame.bounds[1];
  if(frame.channelFrame){
   const holes=frame.channelFrame.holes.filter(h=>h.owner==='foundation');
   assert.equal(holes.length,s.count);assert(holes.every(h=>h.valid&&h.diameterMm>s.support.threadMm&&['front','rear'].includes(h.memberId)));
   assert(!result.parts.some(p=>p.id==='frame/channel-anchor-kit'));
   for(const role of ['washer','spring','nut'])assert.equal(p.entities['station-spec'].items.find(r=>r.assemblyRole==='frame/support-'+role).quantity,2*s.count);
   if(type==='end_suction'){
    const saved=structuredClone(scene);saved.components=saved.components.filter(c=>!c.id.startsWith('frame-vibration-'));
    saved.components.find(c=>c.id==='frame').channelFrame.revision='previous';
    assert.equal(model.refreshSavedVerticalFrame(saved,scene).components.filter(c=>c.supportFittings).length,s.count);
    saved.components.find(c=>c.id==='frame').locked=true;assert.equal(model.refreshSavedVerticalFrame(saved,scene),saved);
   }
  }
  for(const [i,body]of bodies.entries()){
   const hole=result.layout.supports[i],local=[hole.y,bearing,frame.channelFrame?-hole.x:result.layout.lengthMm/2-hole.x];
   assert(model.distance(model.worldPoint(body,[0,s.support.heightMm/2,0]),model.worldPoint(frame,local))<1e-6,'body bears against the drilled frame surface');
   if(!frame.channelFrame){assert(Math.abs(hole.y)>result.variant.widthMm/2);assert.equal(result.layout.holes.find(h=>h.id===hole.id).face,'foot');}
  }
  for(const c of kits){const object=supportFittingsObject(c.supportFittings);assert.equal(object.children.length,6);object.traverse(o=>o.geometry?.dispose());}
  const restored=model.normalizeEditor({version:1,assembly:JSON.parse(JSON.stringify(scene))}).assembly;
  assert.equal(restored.components.filter(c=>c.supportFittings).length,s.count);
  const exported=cadContents(scene,p.entities['station-spec'].items);
  assert.equal(exported.instances.filter(i=>i.componentId.startsWith('frame-vibration-')&&i.geometry.kind==='native').length,s.count);
  for(const hardware of ['washer','spring-washer','nut'])assert.equal(exported.instances.filter(i=>i.componentId.startsWith('frame-vibration-')&&i.geometry.hardware===hardware).length,s.count*2,hardware);
  const before=scene.components.find(c=>c.frameMount?.role==='support'),moved=model.editComponent(scene,{id:'frame',patch:{position:[100,200,300]}}).components.find(c=>c.id===before.id);
  assert.notDeepEqual(moved.position,before.position);
  const fresh=model.refreshModelAssets(scene,p,[pump],{version:1,profiles:{}});assert.equal(fresh.components.filter(c=>c.supportFittings).length,s.count);
 }
});

test('missing water or mandatory mass never selects a guessed support',()=>{
 for(const water of [null]){
  const chosen=chooseLoadHardware(base,4,frameSupportCandidates(items),[],rules,(d,q)=>supportFasteners(d,q,items),[],water);
  assert.equal(chosen.support,null);
 }
});

test('horizontal channel keeps specified anchors and rejects unknown or overloaded supports',()=>{
 const run=(inputs,water)=>setup('channel','end_suction',inputs,water).result;
 const anchors=run({foundationHoleMm:14,foundationSource:'Fixture anchor'});
 assert(anchors.parts.some(p=>p.id==='frame/channel-anchor-kit'));assert(!anchors.vibrationSupports);
 assert(anchors.channel.geometry.holes.filter(h=>h.owner==='foundation').every(h=>h.diameterMm===14&&h.valid));
 const selected=run({vibrationSupportId:'frame-support-6'});
 assert.equal(selected.vibrationSupports.support.id,'frame-support-6');assert.equal(selected.parts.filter(p=>p.id==='frame/supports').length,1);
 for(const r of [run({},null),run({vibrationSupportId:'frame-support-2'},1000),run({vibrationSupportId:'missing'})]){
  assert(!r.vibrationSupports);assert(r.issues.some(i=>i.code==='support-selection'));
  assert.equal(r.parts.find(p=>p.id==='frame/supports').quantity,supportCount(r.layout.lengthMm));
  assert(r.channel.geometry.holes.filter(h=>h.owner==='foundation').every(h=>!h.valid&&h.diameterMm===null));
 }
});

test('detailed bent and channel frame BOMs satisfy mounting readiness without a duplicate kit',()=>{
 for(const kind of ['bent','channel']){
  const {p}=setup(kind),spec=p.entities['station-spec'];
  spec.items=spec.items.filter(i=>i.option!=='mountingKit');
  assert(!spec.items.some(i=>i.option==='mountingKit'));
  const frameFindings=project=>coreAssessSpecification(project).findings.filter(f=>f.id==='spec/readiness/mountingKit'||f.id.startsWith('spec/readiness/frame-part/'));
  assert.deepEqual(frameFindings(p),[],kind);
  const original=structuredClone(spec.items),row=spec.items.find(i=>i.assemblyRole==='frame/support-spring');
  assert(row);
  spec.items=spec.items.filter(i=>i!==row);
  assert(frameFindings(p).some(f=>f.id==='spec/readiness/frame-part/frame/support-spring'),'another fastener cannot hide a missing part');
  spec.items=structuredClone(original);spec.items.find(i=>i.assemblyRole===row.assemblyRole).quantity--;
  assert(frameFindings(p).some(f=>f.id.endsWith('frame/support-spring/count')));
  spec.items=structuredClone(original);
  const bound=spec.items.find(i=>i.assemblyRole==='frame/supports');bound.equipmentId='wrong-support';
  assert(frameFindings(p).some(f=>f.id==='spec/readiness/frame-part/frame/supports'));
  spec.items=structuredClone(original);const unpriced=spec.items.find(i=>i.assemblyRole===row.assemblyRole);unpriced.price=null;
  assert(coreAssessSpecification(p).findings.some(f=>f.category==='price'&&f.message.startsWith(unpriced.name+':')));
 }
});

test('a manually selected frame still requires its mounting kit despite a saved automatic calculation',()=>{
 const {p}=setup('channel'),spec=p.entities['station-spec'];
 spec.items=spec.items.filter(i=>!i.assemblyRole?.startsWith('frame/')&&i.option!=='frame'&&i.option!=='mountingKit');
 spec.items.push({position:'05.01',name:'Пользовательская рама',option:'frame',section:'frame',quantity:1,price:100,status:'selected',technicalStatus:'ready',details:''});
 assert(coreAssessSpecification(p).findings.some(f=>f.id==='spec/readiness/mountingKit'));
 spec.items.push({position:'05.02',name:'Комплект крепежа',option:'mountingKit',section:'frame',quantity:1,price:10,status:'selected',technicalStatus:'ready',details:''});
 assert(!coreAssessSpecification(p).findings.some(f=>f.id==='spec/readiness/mountingKit'||f.id.startsWith('spec/readiness/frame-part/')));
});
