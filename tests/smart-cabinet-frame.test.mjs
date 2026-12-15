import test from 'node:test';
import assert from 'node:assert/strict';
import {load,json,resources} from './fixtures/station-specification.mjs';
import {pump,inputs} from './fixtures/channel-frame.mjs';

const {smartCabinetMount,smartStandPitch,selectedSmartCabinet}=await load('frame-calculation/smart-cabinet');
const {smartBentCabinetParts,smartCabinetJoints}=await load('frame-calculation/smart-cabinet-hardware');
const {frameProfileSlots,frameProfileRoundHolesFit}=await load('model-editor/frame-hardware');
const {componentPrice}=await load('frame-calculation/components');
const {channelCabinetForWidth}=await load('frame-calculation/channel-cabinet');
const {fitVerticalCabinet}=await load('frame-calculation/vertical-channel-cabinet');
const {calculateChannelFrame}=await load('frame-calculation/channel');
const {channelFasteners}=await load('frame-calculation/channel-fasteners');
const {channelFrameParts}=await load('frame-calculation/channel-project');
const {finishFrame,frameParts,selectFrameVariant}=await load('frame-calculation/project');
const {layoutFrame}=await load('frame-calculation/layout');
const {DEFAULT_FRAME_RULES}=await load('frame-calculation/types');
const imported=await json('data/frame-fasteners-import.json');
const components=[...new Map([...resources.components.items,...imported.items].map(i=>[i.id,i])).values()];
const size=width=>({widthMm:width,heightMm:width,depthMm:200});
const smartID='SMART-2-1,6-2,2';

test('the specification totals two 850 mm cabinet profiles on bent and channel frames',async()=>{
 const {coreSpecificationLineTotal}=await load('specification-readiness');
 const {rows}=await json('data/horizontal-pump-installation-reviewed.json');
 const mounting=rows.find(row=>row.designation==='EDH20-20'&&row.manufacturer==='Aquastrong').mounting;
 const station={id:'pump',name:'EDH20-20',type:'horizontal_multistage',count:3,circuit:1,massKg:30,spacingMm:425,mounting};
 const layout=layoutFrame([station],600,null,DEFAULT_FRAME_RULES,false,size(400));
 assert.equal(layout.cabinetMount.profileLengthMm,850);
 const work={resources,next:{entities:{'station-settings':{stationType:'smart'},'station-spec':{items:[]}}}};
 const bent={work,pumps:[station],components,thicknessMm:4,result:{layout,rules:DEFAULT_FRAME_RULES,issues:[]}};
 const built=finishFrame(frameParts(selectFrameVariant(bent)));
 const matches=built.next.entities['station-spec'].items.filter(row=>row.assemblyRole==='frame/profile');
 assert.equal(matches.length,1);
 const [row]=matches;
 assert.match(row.name,/40×40×20, L=850 мм/);
 assert.equal(row.quantity,2);assert.equal(row.unit,'шт.');assert.equal(row.price,399.33);
 assert.equal(coreSpecificationLineTotal(row),798.66);
 assert(!built.frameResult.issues.some(issue=>issue.message.includes(row.name)&&/нет каталожных данных цены/.test(issue.message)));

 const cabinet=channelCabinetForWidth(smartID,400,400,200,true);
 const fitted=fitVerticalCabinet(cabinet,[0,800]);
 const channel=calculateChannelFrame([pump],{...inputs,cabinet:fitted.cabinet.data});
 assert.equal(channel.geometry.cabinetAdapter.widthMm,850);
 const result=finishFrame(channelFrameParts({work,pumps:[],components,result:{channel,issues:[]}}));
 const specification=result.next.entities['station-spec'].items;
 const frame=specification.find(item=>item.option==='frame');
 const profiles=frame.frameAssembly.parts.filter(part=>part.name===row.name);
 assert.equal(profiles.length,1);assert.equal(profiles[0].quantity,2);assert.equal(profiles[0].unitPriceRub,399.33);
 const withoutProfiles={...frame,frameAssembly:{...frame.frameAssembly,parts:frame.frameAssembly.parts.filter(part=>part.name!==row.name)}};
 assert.equal(Math.round((coreSpecificationLineTotal(frame)-coreSpecificationLineTotal(withoutProfiles))*100),79866);
 assert(!specification.some(item=>item.assemblyRole==='frame/profile'));
});

test('only the selected SMART cabinet and matching IEK enclosure get a documented rear mounting pattern',()=>{
 const make=(id,stationType='smart',catalog,explicit=size(400))=>({
  resources:{smartCabinets:catalog?[catalog]:[]},
  next:{entities:{'station-settings':{stationType},'station-spec':{items:[{option:'controlCabinet',quantity:1,equipmentId:id,cabinetDimensions:explicit}]}}}
 });
 const cabinet=resources.smartCabinets.find(c=>c.id===smartID);
 assert(cabinet);
 const fromCatalog=make(smartID,'smart',cabinet);
 delete fromCatalog.next.entities['station-spec'].items[0].cabinetDimensions;
 assert.deepEqual(selectedSmartCabinet(fromCatalog),size(400));
 for(const id of ['SMART-2-1,6-2,2','SMART-3-2,2','SMART-2-2'])assert.deepEqual(selectedSmartCabinet(make(id)),size(400));
 for(const [id,type]of [[smartID,'utility'],['BP-2-2,2','smart'],['SMART-box','smart']])assert.equal(selectedSmartCabinet(make(id,type)),undefined);
 const foreign={...cabinet,items:cabinet.items.map(i=>i.role==='enclosure'?{...i,component:{...i.component,article:'another-400x400'}}:i)};
 assert.equal(selectedSmartCabinet(make(smartID,'smart',foreign)).standsOnly,true);
 assert.equal(selectedSmartCabinet(make(smartID,'smart',cabinet,size(500))).standsOnly,true);
 assert.equal(smartCabinetMount({...size(400),standsOnly:true},337,'bent'),undefined);
 const pending=channelCabinetForWidth(smartID,400,400,200,'stands-only');
 assert.equal(pending.nativeParts.length,2);
 assert.equal(fitVerticalCabinet(pending,[0,560]).cabinet.data.cabinetMount,undefined);
});

test('both rear patterns retain at least 560 mm between actual upright holes and between the foot rows',()=>{
 for(const width of [400,500]) for(const frame of ['bent','channel']){
  assert.equal(smartStandPitch(size(width),frame),560);
  for (const span of [335,435,559,559.99])assert.equal(smartCabinetMount(size(width),span,frame),undefined);
  for(const span of [560,561,562,620]){
   const plan=smartCabinetMount(size(width),span,frame);
   assert.equal(plan.mode,'profiles');assert.equal(plan.cabinetColumnsMm[1]-plan.cabinetColumnsMm[0],width-65);
   assert.equal(plan.levelsMm[1]-plan.levelsMm[0],width-65);
   assert.deepEqual(plan.cabinetSize,size(width));
   for(const level of plan.levelsMm){
    const actual=['left','right'].map(side=>{
     const drilled=plan.newHoles.find(h=>h.side===side&&h.heightMm===level);
     const axis=(side==='left'?-1:1)*(span/2-1);
     if(!drilled){assert([921,1043.5,1479].some(y=>Math.abs(y-level)<=1.5));return axis;}
     assert.equal(drilled.diameterMm,9);
     assert([921,1043.5,1479].every(y=>Math.hypot(drilled.columnMm-axis,drilled.heightMm-y)>=(11.5+9)/2+3-.001));
     return drilled.columnMm;
    });
    assert(actual[1]-actual[0]>=560);assert.deepEqual(actual,plan.standColumnsMm);
   }
   assert(span>=562||plan.newHoles.length===4);
   const parts=smartBentCabinetParts(plan,components);
   const posts=parts.filter(p=>p.role.startsWith('stand-'));
   for(const post of posts){
    const ref=components.find(i=>i.id==='frame-hardware-'+post.role);
    assert(componentPrice(ref)>0);assert.equal(post.unitPriceRub,componentPrice(ref));
    assert.equal(post.unitMassKg,3.2);assert.match(post.name,/оцинкованная/);
   }
   assert(!parts.some(p=>/сверл/i.test(p.name)));
  }
 }
});

test('SMART stand prices follow their handed 1500×400 catalogue references in both specifications',()=>{
 const unitPrice=amount=>[{label:'Цена, руб./шт.',amount,currency:'RUB'}];
 const hands=['left','right'];
 const standardIDs=hands.map(side=>'frame-hardware-stand-'+side);
 const smartIDs=hands.map(side=>'frame-hardware-stand-smart-'+side);
 const original=standardIDs.map(id=>components.find(item=>item.id===id));
 assert(original.every(item=>componentPrice(item)>0));
 for(const amounts of [[2111.25,2555.75],[2432,2671]]){
  const catalogue=components.filter(i=>!standardIDs.includes(i.id)&&!smartIDs.includes(i.id));
  for(const [i,reference]of original.entries()){
   const mass={column:'Масса, кг',headerPath:['Масса, кг'],value:3.8};
   catalogue.push({...reference,fields:[...reference.fields,mass],prices:unitPrice(amounts[i])});
   catalogue.push({id:smartIDs[i],family:'Стойка SMART',catalogId:'метизы',fields:[{...mass,value:3.2}],prices:unitPrice(8000+i)});
  }
  const plan=smartCabinetMount(size(400),560,'bent');
  const cabinet=channelCabinetForWidth(smartID,400,400,200,true);
  const work={resources:{pumps:[]},next:{entities:{'station-spec':{items:[]}}}};
  const bent={result:{issues:[],parts:smartBentCabinetParts(plan,catalogue)},work};
  const channelState={result:{issues:[],channel:calculateChannelFrame([pump],{...inputs,cabinet})},components:catalogue,pumps:[],work};
  for(const state of [bent,channelFrameParts(channelState)]){
   const completed=finishFrame(state);
   const rows=completed.next.entities['station-spec'].items;
   for(const [i,id]of smartIDs.entries()){
    const part=completed.frameResult.parts.find(p=>p.componentId===id);
    const row=rows.find(p=>p.equipmentId===id);
    assert.equal(part.unitMassKg,3.2);
    assert.match(part.name,i===0?/PSs2l\b/:/PSs2r\b/);
    assert.equal(part.unitPriceRub,amounts[i]);
    assert.equal(row.price,amounts[i]);assert.equal(row.quantity,1);
    assert.equal(row.status,'selected');assert.equal(row.technicalStatus,'ready');assert.deepEqual(row.technicalNotes,[]);
    assert.doesNotMatch(row.details,/уточн\S* цен|цена не (?:найдена|определена)|нет цены/i);
   }
   assert(!rows.some(r=>standardIDs.includes(r.equipmentId)));
  }
 }
});

test('the cabinet uses M6 rivet nuts in new round holes on two profiles; the posts retain their separate M8 through-joints',()=>{
 for(const [width,span,profile]of [[400,560,600],[400,570,600],[500,700,800],[500,900,950]]){
  const plan=smartCabinetMount(size(width),span,'channel');
  assert.equal(plan.mode,'profiles');assert.equal(plan.profileLengthMm,profile);
  for (const x of plan.cabinetColumnsMm)for(const base of [-span/2,span/2])assert(Math.abs(x-base)>=20+9);
  const parts=smartBentCabinetParts(plan,components);
  const body=plan.cabinetFastening;
  assert.equal(body.parts.rivet.id,'frame-hardware-rivkle-23301060030');
  assert.equal(body.parts.nut,undefined);assert.equal(body.joint,undefined);
  assert.deepEqual([body.hole,body.sheet,body.head,body.headDiameter,body.tail,body.supportLift,body.washer,body.length],[9,2,1.5,13,10,0,1.6,35]);
  const web={version:1,length:profile,holes:plan.standColumnsMm.map(x=>profile/2-x),roundHoles:plan.cabinetColumnsMm.map(x=>({centerMm:profile/2-x,diameterMm:9}))};
  assert.ok(frameProfileRoundHolesFit(web));
  for(const h of web.roundHoles)for(const [a,b] of frameProfileSlots(web))assert.ok(h.centerMm<=a-12||h.centerMm>=b+12);
  assert.equal(plan.standFastening.joint,'through');assert.equal(plan.standFastening.diameter,8);
  assert.equal(parts.find(p=>p.role==='profile').quantity,2);
  for(const [id,qty] of [[body.parts.bolt.id,4],[body.parts.washer.id,4],[body.parts.rivet.id,4],[plan.standFastening.parts.bolt.id,4],[plan.standFastening.parts.nut.id,4],[plan.standFastening.parts.washer.id,8]])assert.equal(parts.find(p=>p.componentId===id).quantity,qty);
  assert(!parts.some(p=>['smart-cabinet-washer-m6-wide','smart-cabinet-nut-m6'].includes(p.componentId)));
  const original=channelCabinetForWidth(smartID,width,width,200,true),fit=fitVerticalCabinet(original,[200,200+span]);
  assert.equal(fit.adapter.widthMm,plan.profileLengthMm);
  const offset=(plan.cabinetColumnsMm[0]+plan.cabinetColumnsMm[1])/2;
  assert.equal(fit.cabinet.data.nativeParts.find(p=>p.role==='cabinet').position[2],0-offset);
  assert.equal(fit.cabinet.data.bodyBounds.minX,original.bodyBounds.minX+offset);
 }
});
test('SMART rivet grip and prices follow the receiving sheet and the pinned project catalogue',()=>{
 const other='frame-hardware-rivkle-23301060055',profile='frame-hardware-rivkle-23301060030';
 const plan=smartCabinetMount(size(400),560,'bent');
 const base=components.filter(c=>c.id!==other&&c.id!==profile);
 const seed=components.find(i=>i.id===other),price=amount=>[{label:'Цена, руб./шт.',currency:'RUB',amount}];
 const workbookId='метизы-004-r0120',bralo=base.find(i=>i.id===workbookId);
 assert.equal(componentPrice(smartCabinetJoints(plan,base).cabinet.rivet),componentPrice(bralo));
 const withoutWorkbook=base.filter(i=>i.id!==workbookId&&!i.id.endsWith('23301060080'));
 const unapproved={...seed,prices:price(99),fields:seed.fields.filter(f=>f.column!=='FRAME_PRICE_SOURCE')};
 assert.equal(componentPrice(smartCabinetJoints(plan,[...withoutWorkbook,unapproved]).cabinet.rivet),6.3);
 assert.equal(componentPrice(smartCabinetJoints(plan,[...withoutWorkbook,{...seed,prices:price(7.77)}]).cabinet.rivet),7.77);
 assert.equal(componentPrice(smartCabinetJoints(plan,[...withoutWorkbook,{...seed,prices:price(7.77)},{...bralo,prices:price(8.88)}]).cabinet.rivet),8.88);
 const technical=smartCabinetJoints(plan,base).cabinet.rivet;
 const exact={...technical,prices:price(12),fields:[...technical.fields,{column:'Масса, кг',headerPath:['Масса, кг'],value:.004}]};
 const row=smartBentCabinetParts(plan,[...base,exact]).find(p=>p.componentId===profile);
 assert.equal(row.unitPriceRub,12);assert.equal(row.unitMassKg,.004);assert.equal(row.quantity,4);
 assert.equal(smartBentCabinetParts(plan,base).find(p=>p.componentId===profile).unitMassKg,null);
 const direct=smartCabinetJoints({...plan,mode:'drilled'},components).cabinet;
 assert.equal(direct.rivet.id,other);
 assert.equal(direct.hardware.sheet,3);assert.equal(direct.hardware.supportLift,1.5);
});

const smartParts=await json('data/smart-cabinet-fasteners.json');
const m6Reference=smartParts.find(i=>i.id==='frame-hardware-rivkle-23301060030');
const incompatible=structuredClone(m6Reference);
Object.assign(incompatible.fields.find(f=>f.column==='FRAME_RIVET').value,{gripMinMm:4,gripMaxMm:8});
const unitPrice=amount=>[{label:'Цена, руб./шт.',currency:'RUB',amount}];
test('a physically compatible certified M6 always precedes a priced through-bolt, and old geometry alone never triggers a fallback',()=>{
 const plan=smartCabinetMount(size(400),560,'bent');
 const alternative={...m6Reference,id:'certified-M6-other',family:'Fixture certified alternative M6',prices:[]};
 assert.equal(smartCabinetJoints(plan,[incompatible,alternative]).cabinet.rivet.id,alternative.id);
 assert.equal(componentPrice(smartCabinetJoints(plan,[incompatible,alternative]).cabinet.rivet),null);
 const legacy={...plan};delete legacy.profileRivetBoreMm;
 assert.equal(smartCabinetJoints(legacy,[]).cabinet,null);
 assert.match(legacy.cabinetFasteningIssue,/Пересчитайте/);
 const noAccess={...plan,cabinetThroughAccess:false};
 assert.equal(smartCabinetJoints(noAccess,[incompatible]).cabinet,null);
 assert.match(noAccess.cabinetFasteningIssue,/доступ инструмента/);
});
test('fallback on both frames has positive prices on every part, uses a priced longer bolt and reports missing prices',()=>{
 const plan=smartCabinetMount(size(400),560,'bent');
 const reserve=smartCabinetJoints(plan,[incompatible]).cabinet;
 assert.equal(reserve.hardware.joint,'through');assert.equal(reserve.hardware.hole,9);assert.equal(reserve.hardware.washerOuterMm,18);
 assert([reserve.bolt,reserve.nut,reserve.washer].every(i=>componentPrice(i)>0));
 const row=structuredClone(smartParts.find(i=>i.id==='smart-cabinet-bolt-m6-35'));
 row.prices=unitPrice(0);
 const longer=structuredClone(row);longer.id='longer-priced';longer.family=longer.family.replace('×35','×40');longer.prices=unitPrice(8);
 longer.fields.find(f=>f.column==='Длина болта, мм').value=40;longer.fields.find(f=>f.column==='Наименование').value=longer.family;
 assert.equal(smartCabinetJoints(plan,[incompatible,row,longer]).cabinet.bolt.id,longer.id);
 const unpriced={...reserve.nut,prices:unitPrice(0)};
 for(const priced of [true,false]){
  const items=[...components.filter(i=>i.id!==incompatible.id&&i.id!==unpriced.id),incompatible,...(priced?[]:[unpriced])];
  const bent=smartBentCabinetParts(plan,items);
  const channel=calculateChannelFrame([pump],{...inputs,cabinet:channelCabinetForWidth(smartID,400,400,200,true)});
  const state={result:{issues:[],channel},components:items,pumps:[],work:{resources:{pumps:[]}}};
  const result=channelFasteners(state);
  for(const rows of [bent,result.parts]){
   if(priced){
    for(const [id,n] of [[reserve.bolt.id,4],[reserve.nut.id,4],[reserve.washer.id,8]]){
     const r=rows.find(p=>p.componentId===id);assert.equal(r.quantity,n);assert.ok(r.unitPriceRub>0);
    }
   }else{
    assert(rows.some(p=>!p.specified&&/отсутствуют подтверждённые цены.*Гайка М6/.test(p.name)));
    assert(!rows.some(p=>p.componentId===unpriced.id));
   }
  }
  assert.equal(result.groups.filter(g=>g.owner.startsWith('profile-')).length,priced?2:0);
 }
});

test('normal bent and horizontal channel layouts receive the small feet and actual fastener groups',()=>{
 const mount={verified:true,source:'fixture',bounds:{minX:-60,maxX:60,minY:-120,maxY:120},holes:[-50,50].flatMap(x=>[-100,100].map(y=>({id:`${x}/${y}`,owner:'pump',x,y,diameterMm:11}))),footThicknessMm:8,boltDiameterMm:10};
 const station={id:'p',name:'P',count:2,massKg:30,spacingMm:300,mounting:mount,circuit:1};
 const bent=layoutFrame([station],600,null,DEFAULT_FRAME_RULES,false,size(400));
 assert.equal(bent.smartStands,true);assert.equal(bent.cabinetMount.mode,'profiles');assert.equal(bent.standDistanceMm,560);
 assert.deepEqual(bent.holes.filter(h=>h.owner==='stand-1').map(h=>h.y),[-100,100]);
 assert.equal(layoutFrame([station],600,null,DEFAULT_FRAME_RULES,true,size(400)).stands.length,0);
 const cabinet=channelCabinetForWidth(smartID,400,400,200,true);
 const channel=calculateChannelFrame([pump],{...inputs,cabinet});
 assert(channel.geometry);
 const state={result:{issues:[],channel},components,pumps:[],work:{resources:{pumps:[]}}};
 const {groups,parts}=channelFasteners(state);
 assert.deepEqual(groups.filter(g=>g.owner.startsWith('stand-')).map(g=>[g.hardware.diameter,g.hardware.centers.length]),[[8,2],[8,2]]);
 assert.deepEqual(groups.filter(g=>g.owner.startsWith('profile-')).map(g=>[g.hardware.diameter,g.hardware.centers.length]),[[6,2],[6,2]]);
 assert.equal(parts.find(p=>p.componentId==='smart-cabinet-bolt-m6-35').quantity,4);
 assert.equal(parts.find(p=>p.componentId==='frame-hardware-rivkle-23301060030').quantity,4);
 assert.equal(parts.find(p=>p.componentId==='smart-cabinet-washer-m6').quantity,4);
 assert(!parts.some(p=>p.componentId==='smart-cabinet-nut-m6'));
 assert(!state.result.issues.some(i=>/сверл|корпуса ШУ к стойкам/.test(i.message)));
});

test('vertical channel frames retain the pump row and support both SMART stands at least 560 mm apart',()=>{
 const grid={verified:true,source:'fixture',bounds:{minX:-150,maxX:150,minY:-200,maxY:200},holes:[-100,100].flatMap(x=>[-120,120].map(y=>({id:`${x}/${y}`,owner:'pump',x,y,diameterMm:10}))),boltDiameterMm:8,footThicknessMm:15};
 const mount={verified:true,source:'fixture',target:'feet',mounting:grid,axisX:0,flowOffsetMm:0,bodyBounds:grid.bounds,flangeFaceToFaceMm:362,flangeSource:'fixture'};
 for(const count of [1,2,3])for(const step of [430,620]){
  const p={...pump,count,type:'vertical_multistage',mounting:mount,spacing:{mm:step,status:'confirmed',source:'fixture'}};
  const cabinet=channelCabinetForWidth(smartID,500,500,200,true);
  const channel=calculateChannelFrame([p],{...inputs,cabinet});
  const g=channel.geometry;
  assert(g?.cabinetAdapter,JSON.stringify(channel.issues));
  assert.equal(g.cabinetAdapter.cabinetColumnsMm[1]-g.cabinetAdapter.cabinetColumnsMm[0],435);
  assert(g.cabinetAdapter.standColumnsMm[1]-g.cabinetAdapter.standColumnsMm[0]>=560);
  const holes=g.holes.filter(h=>h.owner==='cabinet');
  assert.equal(holes.length,4);assert(holes.every(h=>h.valid&&h.memberId));
  assert(Math.max(...holes.map(h=>h.x))-Math.min(...holes.map(h=>h.x))>=560);
  for(let i=1;i<count;i++)assert(Math.abs(g.pumps[i].axisXMm-g.pumps[i-1].axisXMm-step)<1e-8);
 }
});
