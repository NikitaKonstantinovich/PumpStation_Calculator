import test from 'node:test';import assert from 'node:assert/strict';
import {load,fixture} from './fixtures/station-specification.mjs';
const {componentMassData,componentMassExportRows}=await load('node-tools/component-masses');
const {nodeSpecificationPresentation,applySpecificationNotices}=await load('node-tools/specification-notices');
const {executeSpecificationOperation}=await load('node-tools/specification-runtime');
const {coreVisibleSpecificationItems}=await load('specification-presentation');
const {configurationFingerprint}=await load('collector-calculations');
const item=(id,values,catalogId='test')=>({id,catalogId,family:id,fields:Object.entries(values).map(([column,value])=>({column,headerPath:[column],value})),prices:[]});
const spec=(position,name,equipmentId,quantity=1,unit='шт.',section='discharge')=>({position,name,equipmentId,quantity,unit,section,price:900000,details:'',status:'selected',technicalStatus:'ready'});
function result(){
 const p=fixture();p.entities['station-spec'].items=[spec('01','Насос','pump',3,'шт.','pump'),spec('02','Шкаф','cabinet',1,'шт.','control'),spec('03','Труба','pipe',2.5,'м'),{...spec('04','Сборка','assembly',2),hydraulicAssembly:{accounting:'assembly',parts:[spec('04.1','Деталь','part',3),{...spec('04.2','Интерфейс','part',99),assemblyRole:'collector-interface'}]}},{...spec('05','Рама',undefined,1,'шт.','frame'),option:'frame',assemblyRole:'frame/body',generatedBy:'station'},spec('06','Нет массы','unknown'),spec('07','Работа','work')];
 p.entities['station-spec'].frameCalculation={parts:[{id:'frame/body',role:'frame',name:'Рама',quantity:1,unitMassKg:null,massAccounting:'self',children:[{id:'frame/stock',role:'frame-member',name:'Заготовка',quantity:2,unitMassKg:8},{id:'frame/bolt',role:'frame-fastener',name:'Болт',quantity:4,unitMassKg:.5},{id:'frame/weld',role:'frame-welding',name:'Сварка',quantity:1,unitMassKg:null}]}]};
 return {project:p,pumps:[],issues:[],resources:{pumps:[{id:'pump',weightKg:10}],cabinets:[{id:'cabinet',weightKg:5}],components:{items:[item('pipe',{'Масса 1 м, кг':2,'Масса, кг':100}),item('part',{'Масса, кг':4}),item('unknown',{}),item('work',{},'работы')]}}};
}
test('mass ledger preserves specification quantity/order, unit basis, assembly accounting and unknowns',()=>{
 const r=result(),before=structuredClone(r),d=componentMassData(r);assert.deepEqual(r,before);
 assert.deepEqual(Object.fromEntries(d.rows.map(r=>[r.name,r.totalMassKg])),{'Насос':30,'Шкаф':5,'Труба':5,'Сборка':24,'Рама':null,'Нет массы':null,'Работа':0});assert.equal(d.rows.find(r=>r.name==='Труба').unitMassKg,2);assert.equal(d.rows.find(r=>r.name==='Труба').unit,'м');
 assert.equal(d.rows.find(r=>r.name==='Сборка').children.length,1);assert.equal(d.rows.find(r=>r.name==='Сборка').unitMassKg,12);
 assert.equal(d.rows.find(r=>r.name==='Рама').knownMassKg,18);assert.equal(d.knownMassKg,82);assert.equal(d.totalMassKg,null);assert.equal(d.missingCount,2);
 assert.deepEqual(d.rows.map(r=>r.position),coreVisibleSpecificationItems(r.project.entities['station-spec'],r.project.entities['station-settings']).map(r=>r.position));
 const exported=componentMassExportRows(d);assert.deepEqual(exported[0].cells.slice(4,6),['Масса ед., кг','Масса всего, кг']);assert(!JSON.stringify(exported).includes('900000'));assert.equal(exported.at(-1).cells[5],82);
 r.project.entities['station-spec'].items=r.project.entities['station-spec'].items.filter(i=>i.position!=='05'&&i.position!=='06');
 assert.equal(componentMassData(r).knownMassKg,64);
 assert.equal(componentMassData(r).mass.status,'incomplete');
 r.resources.components.items.push(item('assembly',{'Масса сборки, кг':20}));
 assert.equal(componentMassData(r).rows.find(r=>r.name==='Сборка').totalMassKg,40);
 const empty=componentMassData(null);assert.equal(empty.status,'empty');assert.equal(empty.totalMassKg,null);
});
test('mass table and export expose the three statuses and the actual basis for the hardware load',()=>{
 const r=result(),s=r.project.entities['station-spec'];
 s.items[0].option='primaryPump';
 s.frameCalculation.parts[0].unitMassKg=20;
 s.frameCalculation.mass={waterKg:900};
 s.items.push({...spec('08','Всасывающий коллектор','part'),option:'suctionCollector'},
  {...spec('09','Напорный коллектор','part'),option:'dischargeCollector'},
  {...spec('10','Вставка','part',2),assemblyRole:'primary-reducer'});
 const collectors=r.project.entities['station-collectors'];
 r.resources.components.items.find(row=>row.id==='part').fields.push({column:'Масса сборки, кг',headerPath:['Масса сборки, кг'],value:4});
 r.resources.components.collectorCatalog={version:'fixture',components:[
  {id:'main',kind:'pipe',innerDiameter:100,outerDiameter:110},
  {id:'branch',kind:'pipe',innerDiameter:20,outerDiameter:24},
 ]};
 for(const type of ['suction','discharge']){
  const configuration={type,stationType:'utility',eccentric:false,primary:{working:2,reserve:1},secondary:null};
  Object.assign(collectors[type],{configuration,status:'incomplete',calculation:{
   catalogVersion:'fixture',fingerprint:configurationFingerprint(configuration),lengthMm:1000,branchLengthsMm:[150],
   bom:[{role:'collector-pipe',kind:'pipe',componentId:'main',quantity:1,unit:'м'},
    {role:'branch1-pipe',kind:'pipe',componentId:'branch',quantity:.45,unit:'м'}],
  }});
 }
 const water=5.06*Math.PI;
 const approx=(actual,expected)=>assert(Math.abs(actual-expected)<1e-9,`${actual} should equal ${expected}`);
 const a=componentMassData(r);
 const dryEstimate=(30+4+4+8+20)*1.3;
 assert.equal(a.mass.status,'assumed');assert.equal(a.knownMassKg,100);
 approx(a.mass.estimatedDryKg,dryEstimate);approx(a.mass.waterKg,water);
 approx(a.mass.operatingKg,dryEstimate+water);approx(a.mass.loadKg,dryEstimate+water);
 const exported=componentMassExportRows(a);
 approx(exported.find(row=>row.cells[1]==='Оценка сухой массы').cells[5],dryEstimate);
 approx(exported.find(row=>row.cells[1]==='Завершён с допущениями').cells[5],dryEstimate+water);
 approx(exported.at(-1).cells[5],dryEstimate+water);
 s.items=s.items.filter(row=>row.position!=='06');
 const c=componentMassData(r);
 assert.equal(c.mass.status,'complete');assert.equal(c.totalMassKg,100);
 approx(c.mass.operatingKg,100+water);approx(c.mass.loadKg,(100+water)*1.05);
 collectors.suction.currentCatalogVersion='changed';
 const wetIncomplete=componentMassData(r);
 assert.equal(wetIncomplete.totalMassKg,100);
 assert.equal(wetIncomplete.mass.status,'incomplete');assert.equal(wetIncomplete.mass.waterKg,null);
 assert.equal(wetIncomplete.mass.loadKg,null);assert(wetIncomplete.mass.requiredMissing.includes('Вода в коллекторах'));
 delete collectors.suction.currentCatalogVersion;
 delete s.items.find(row=>row.position==='10').equipmentId;
 const i=componentMassData(r);
 assert.equal(i.mass.status,'incomplete');assert.equal(i.mass.loadKg,null);assert.deepEqual(i.mass.requiredMissing,['Вставка']);
});
test('notice node hides only requested notices and preserves original technical facts and price warnings',()=>{
 const tank={...spec('1','Кран DN20','tank-ld-pride-dn20-drain'),assemblyRole:'discharge:tank/tank-valve',technicalStatus:'unverified',technicalNotes:['Точный артикул LD Pride DN20 требует подтверждения; стоимость принята ориентировочно по аналогу.'],description:'Точный артикул требует проверки'},frame={...spec('2','Рама'),option:'frame',technicalStatus:'incomplete',technicalNotes:['Тип и диаметр крепления к основанию не подтверждены; показаны предварительные оси','anchor-front-0: диаметр отверстия не определён']};
 const policy={tankValveArticle:false,frameAnchorDiameters:false},before=structuredClone([tank,frame]);
 assert(nodeSpecificationPresentation(tank).hasWarning);assert(!nodeSpecificationPresentation(tank,policy).hasWarning);assert(!nodeSpecificationPresentation(frame,policy).hasWarning);
 assert(nodeSpecificationPresentation({...frame,technicalNotes:[...frame.technicalNotes,'pump-0: диаметр отверстия не определён']},policy).hasWarning);
 const d={status:'ready',items:[tank,frame],manualRows:[],readiness:{technicalReady:false,findings:[{id:'spec/readiness/item/0',message:'Кран',category:'technical'},{id:'spec/readiness/item/1',message:'Рама',category:'technical'},{id:'spec/readiness/price/0',message:'Нет цены',category:'price'}]}};
 const filtered=applySpecificationNotices(d,policy);assert.equal(filtered.readiness.findings.length,1);assert.equal(filtered.readiness.technicalReady,false);assert.deepEqual([tank,frame],before);
 const step={id:'mass',operation:'spec.masses'},out=executeSpecificationOperation(step,{result:result()},{});assert.equal(out.data.knownMassKg,82);
});
test('the priced frame row has no confirmation badge while engineering findings remain available',()=>{
 const frame={...spec('05.001','Рама-основание','frame',1,'шт.','frame'),price:15253.63,option:'frame',
  generatedBy:'station',assemblyRole:'frame/body',technicalStatus:'incomplete',
  technicalNotes:['Крепление насоса: отверстия крепления не подтверждены'],
  frameAssembly:{version:1,parts:[{name:'Состав основания',quantity:1,unit:'шт.',unitPriceRub:15253.63,source:'Расчёт'}]}};
 const policy={tankValveArticle:false,frameAnchorDiameters:false};
 assert.equal(nodeSpecificationPresentation(frame,policy).hasWarning,false);
 const finding={id:'spec/readiness/item/0',message:frame.technicalNotes[0],category:'technical',severity:'warning'};
 const notices=applySpecificationNotices({items:[frame],readiness:{technicalReady:false,findings:[finding]}},policy);
 assert.deepEqual(notices.readiness.findings,[finding]);
 assert.equal(notices.readiness.technicalReady,false);
 assert.equal(nodeSpecificationPresentation({...frame,technicalStatus:'error'},policy).hasWarning,true);
 assert.equal(nodeSpecificationPresentation({...frame,technicalStatus:'stale'},policy).hasWarning,true);
 assert.equal(nodeSpecificationPresentation({...frame,price:null},policy).hasWarning,true);
 const partial={...frame,frameAssembly:{version:1,parts:[{...frame.frameAssembly.parts[0],unitPriceRub:null}]}};
 assert.equal(nodeSpecificationPresentation(partial,policy).hasWarning,true);
 assert.equal(frame.price,15253.63);
});
