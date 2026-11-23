import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,resources,load} from './fixtures/station-specification.mjs';
const {calculateStationMarkup,applyStationMarkup}=await load('station-markup');
const {coreFinalizeStation}=await load('station-specification');
const {coreAssessSpecification}=await load('specification-readiness');
const {legacyBaseSnapshot,validateBaseValues}=await load('base-values');
const {projectBaseChanges,applyProjectBaseUpdate}=await load('base-values-project');
const {specificationExportRows}=await load('specification-export');
const {SPECIFICATION_GROUPS}=await load('node-tools/specification-nodes');
const {componentMassData,componentMassExportRows}=await load('node-tools/component-masses');
const {specificationModels}=await load('model-editor/specification-models');

function completeAssembly(){
 const p=fixture(),s=p.entities['station-settings'];Object.assign(s,{stationType:'utility',membraneTank:false,vibrationCompensators:false,collectorPlugs:false,isolatingValves:false,baseValues:legacyBaseSnapshot()});
 let index=0;const row=(section,price,quantity=1,extra={})=>({position:'91.'+(++index),name:'Позиция '+index,section,details:'',price,quantity,unit:'шт.',status:'selected',technicalStatus:'ready',...extra});
 const items=[row('frame',1000,1,{option:'frame'}),row('frame',100,1,{option:'mountingKit'}),
  row('suction',200,1,{option:'suctionCollector'}),row('discharge',300,1,{option:'dischargeCollector'}),
  row('suction',10,3,{option:'primarySuctionValve'}),row('discharge',20,3,{option:'primaryDischargeValve'}),row('discharge',30,3,{option:'primaryCheckValve'})];
 for(const side of ['suction','discharge']){
  items.push(row(side,5,3,{generatedBy:side+'-line',assemblyRole:'primary-union'}));
  for(const role of ['gauge','instrument-valve',...(side==='suction'?['pressure-switch','резьбовые-фитинги-003-r0235','резьбовые-фитинги-002-r0225']:[])])items.push(row(side,2,1,{generatedBy:side+'-line',assemblyRole:role}));
 }
 items.push(row('discharge',50,1,{generatedBy:'hydraulic-options',assemblyRole:'discharge:transducer'}));
 p.entities['station-spec']={kind:'spec',items};return p;
}

test('markup is 30% of frame and both hydraulic lines, respects quantities and excludes other charges and disabled options',()=>{
 const p=completeAssembly(),items=p.entities['station-spec'].items;
 items.push(...['pump','control','electrical','labor','markup'].map(section=>({position:'99',name:section,section,option:section==='markup'?'markup':undefined,quantity:2,price:100000,details:'',status:'selected',technicalStatus:'ready'})),
  {position:'99',name:'Отключённый бак',section:'discharge',option:'membraneTank',quantity:1,price:100000,details:'',status:'selected',technicalStatus:'ready'});
 const result=calculateStationMarkup(p);
 assert.deepEqual(result.issues,[]);assert.equal(result.frameCostRub,1100);assert.equal(result.hydraulicCostRub,774);
 assert.equal(result.assemblyCostRub,1874);assert.equal(result.coefficient,.3);assert.equal(result.costRub,562.2);
 const before=structuredClone(p),applied=applyStationMarkup(p);assert.deepEqual(p,before);assert.deepEqual(applyStationMarkup(applied),applied);
 assert.equal(applied.entities['station-spec'].items.filter(r=>r.option==='markup').length,1);
});

test('nested frame stock and welding are included once using complete assembly costs',()=>{
 const p=completeAssembly(),frame=p.entities['station-spec'].items.find(r=>r.option==='frame');
 frame.price=999;frame.frameAssembly={version:1,parts:[{name:'Профиль',quantity:2,unit:'м',unitPriceRub:200,source:'test'},{name:'Сварка',quantity:3,unit:'м',unitPriceRub:100,source:'test'}]};
 assert.equal(calculateStationMarkup(p).assemblyCostRub,1574);assert.equal(calculateStationMarkup(p).costRub,472.2);
 frame.frameAssembly.parts[0].unitPriceRub=null;assert.equal(calculateStationMarkup(p).costRub,null);
});

test('incomplete prices, stale items, missing fittings and incorrect counts never yield a final markup',()=>{
 const edits=[p=>p.entities['station-spec'].items[1].price=null,p=>p.entities['station-spec'].items[1].price=-1,
  p=>p.entities['station-spec'].items[1].quantity=NaN,p=>p.entities['station-spec'].items[1].technicalStatus='stale',
  p=>p.entities['station-spec'].items.splice(1,1),p=>p.entities['station-spec'].items.find(r=>r.option==='primaryCheckValve').quantity=2];
 for(const edit of edits){const p=completeAssembly();edit(p);const result=calculateStationMarkup(p);assert.equal(result.status,'incomplete');assert.equal(result.assemblyCostRub,null);assert.equal(result.costRub,null);assert.ok(result.issues.length);}
});

test('coefficient is editable, zero is valid, old snapshots default to 0.3 and base updates are explicit',()=>{
 const p=completeAssembly(),base=p.entities['station-settings'].baseValues;delete base.values.preferences.markupCoefficient;
 assert.equal(calculateStationMarkup(p).costRub,562.2);
 const latest=structuredClone(base);latest.versions.preferences='markup-update';latest.values.preferences.markupCoefficient=.4;
 assert.equal(projectBaseChanges(p,latest).filter(c=>c.label==='Наценка: коэффициент').length,1);
 const updated=applyProjectBaseUpdate(p,latest,['preferences']);assert.equal(updated.entities['station-settings'].baseValues.values.preferences.markupCoefficient,.4);
 assert.equal(base.values.preferences.markupCoefficient,undefined);
 const explicit=completeAssembly();explicit.entities['station-settings'].baseValues.values.preferences.markupCoefficient=.4;assert.equal(calculateStationMarkup(explicit).costRub,749.6);
 explicit.entities['station-settings'].baseValues.values.preferences.markupCoefficient=0;assert.equal(calculateStationMarkup(explicit).costRub,0);
 for(const invalid of [-1,Infinity,NaN,null,'0.3']){base.values.preferences.markupCoefficient=invalid;assert.ok(validateBaseValues(base.values).length);assert.equal(calculateStationMarkup(p).costRub,null);}
});

test('finalization, specification totals and export include one markup row; masses and CAD requests omit it',()=>{
 const p=completeAssembly(),work={original:structuredClone(p),next:p,resources,cabinetReady:true,reasons:[]};
 const finalized=coreFinalizeStation(work),spec=finalized.entities['station-spec'],markup=spec.items.find(r=>r.option==='markup');
 assert.equal(markup.price,562.2);assert.equal(coreAssessSpecification(finalized).knownTotal,2436.2);
 const again=coreFinalizeStation({...work,original:finalized,next:finalized});assert.deepEqual(again,finalized);
 const rows=specificationExportRows(spec.items,SPECIFICATION_GROUPS,coreAssessSpecification(finalized));
 assert.equal(rows.filter(r=>r.kind==='item'&&r.cells[1]==='Наценка').length,1);assert.equal(rows.find(r=>r.kind==='total').cells[5],2436.2);
 const mass=componentMassData({project:finalized,resources,pumps:resources.pumps,issues:[]});
 assert.ok(mass.rows.every(r=>r.section!=='markup'));assert.ok(componentMassExportRows(mass).every(r=>r.cells[1]!=='Наценка'));
 assert.ok(specificationModels(finalized).every(r=>r.name!=='Наценка'));
 const noCatalog=coreFinalizeStation({...work,resources:{...resources,components:undefined}});
 assert.equal(noCatalog.entities['station-spec'].items.find(r=>r.option==='markup').price,null);
});
