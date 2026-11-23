import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,resources,load} from './fixtures/station-specification.mjs';
const {laborBaseValues,validateLaborBaseValues}=await load('labor-base-values');
const {calculateStationLabor,applyStationLabor}=await load('station-labor');
const {legacyBaseSnapshot,validateBaseValues}=await load('base-values');
const {projectBaseChanges,applyProjectBaseUpdate}=await load('base-values-project');
const {coreFinalizeStation}=await load('station-specification');
const {coreAssessSpecification}=await load('specification-readiness');
const {specificationExportRows}=await load('specification-export');
const {SPECIFICATION_GROUPS}=await load('node-tools/specification-nodes');
const {componentMassData}=await load('node-tools/component-masses');

function work(mass=20,second){
 const project=fixture();project.entities['station-spec'].items=[];
 const settings=project.entities['station-settings'];settings.baseValues=legacyBaseSnapshot();
 settings.stationType=second?'combined':'utility';
 const main=project.entities['system-input'];
 const pumps=[{...resources.pumps.find(p=>p.id===main.selectedPumpId),weightKg:mass}];
 if(second){project.entities['system-input-2']={...project.entities['system-input-2'],...main,id:'system-input-2',selectedPumpId:'second',workingPumpCount:1,reservePumpCount:1};pumps.push({...pumps[0],id:'second',weightKg:second});}
 return {original:structuredClone(project),next:project,resources:{...resources,pumps},cabinetReady:true,reasons:[],nodeIssues:[],manualRows:[]};
}
test('all 18 bands include their upper bound and fractional masses have no gaps through 2400 kg',()=>{
 const rules=laborBaseValues();assert.equal(rules.bands.length,18);assert.deepEqual(rules.bands.at(-1),{upToKg:2400,coefficient:9});
 let previous=0;
 for(const band of rules.bands){for(const mass of [previous+0.001,band.upToKg]){const result=calculateStationLabor(work(mass));assert.equal(result.status,'ready');assert.equal(result.circuits[0].coefficient,band.coefficient,`mass ${mass}`);}previous=band.upToKg;}
 assert.equal(calculateStationLabor(work(2400.01)).costRub,null);
});
test('both active circuits include reserve pumps, use individual masses, and honor pinned editable rules',()=>{
 const w=work(25,180),result=calculateStationLabor(w);
 assert.deepEqual(result.circuits.map(c=>[c.count,c.coefficient]),[[3,1.1],[2,3.5]]);
 assert.equal(result.costRub,37080);assert(Math.abs(result.hours-41.2)<1e-9);
 const settings=w.next.entities['station-settings'];settings.stationType='utility';
 assert.equal(calculateStationLabor(w).costRub,11880);
 settings.stationType='fire';settings.jockeyPump=true;assert.equal(calculateStationLabor(w).costRub,37080);
 settings.jockeyPump=false;assert.equal(calculateStationLabor(w).costRub,11880);
 settings.baseValues.values.preferences.labor={hoursPerCoefficient:5,hourlyRateRub:1000,bands:[{upToKg:25,coefficient:2},{upToKg:3000,coefficient:6}]};
 assert.equal(calculateStationLabor(w).costRub,30000);
});
test('missing or invalid pump data cannot become zero labor cost',()=>{
 for(const mass of [undefined,null,0,-1,NaN,Infinity,2401]){const result=calculateStationLabor(work(mass===undefined?null:mass));assert.equal(result.status,'incomplete');assert.equal(result.costRub,null);assert(result.issues.length);}
 const w=work();w.next.entities['system-input'].selectedPumpId='missing';assert.match(calculateStationLabor(w).issues.join(' '),/насос не выбран/);
 w.next.entities['system-input'].reservePumpCount=-1;assert.match(calculateStationLabor(w).issues.join(' '),/количество/);
});
test('labor base values validate ranges and rates; project updates preserve the pinned original',()=>{
 const p=work().next,old=p.entities['station-settings'].baseValues,next=structuredClone(old);
 next.versions.preferences='labor-update';next.values.preferences.labor=laborBaseValues();
 assert.equal(projectBaseChanges(p,next).filter(c=>c.label.startsWith('Трудозатраты:')).length,0);
 next.values.preferences.labor.hourlyRateRub=1000;next.values.preferences.labor.hoursPerCoefficient=5;next.values.preferences.labor.bands[0].upToKg=19.5;
 assert.equal(projectBaseChanges(p,next).filter(c=>c.label.startsWith('Трудозатраты:')).length,3);
 assert.deepEqual(validateBaseValues(next.values),[]);
 const updated=applyProjectBaseUpdate(p,next,['preferences']);assert.equal(updated.entities['station-settings'].baseValues.values.preferences.labor.hourlyRateRub,1000);assert.equal(old.values.preferences.labor,undefined);
 for(const edit of [r=>r.hoursPerCoefficient=0,r=>r.hourlyRateRub=-1,r=>r.bands=[],r=>r.bands[1].upToKg=20,r=>r.bands[0].coefficient=0,r=>r.bands[0].upToKg=NaN]){const r=laborBaseValues();edit(r);assert(validateLaborBaseValues(r).length);}
 const free=laborBaseValues();free.hourlyRateRub=0;assert.deepEqual(validateLaborBaseValues(free),[]);
});
test('labor is immutable, idempotent, survives finalization and contributes once to totals and exports',()=>{
 const original=work(25,180),before=structuredClone(original),applied=applyStationLabor(original);
 assert.deepEqual(original,before);assert.deepEqual(applyStationLabor(applied),applied);assert.deepEqual(applied.nodeIssues,[]);
 const p=coreFinalizeStation(applied),spec=p.entities['station-spec'];
 const laborRows=spec.items.filter(r=>r.option==='labor');assert.equal(laborRows.length,1);assert.equal(laborRows[0].name,'Трудозатраты');assert.equal(laborRows[0].quantity,1);
 const readiness=coreAssessSpecification(p);assert.equal(readiness.knownTotal,37080);
 const rows=specificationExportRows(spec.items,SPECIFICATION_GROUPS,readiness);
 assert.equal(rows.filter(r=>r.kind==='item'&&r.cells[1]==='Трудозатраты').length,1);assert.equal(rows.find(r=>r.kind==='total').cells[5],37080);
 const invalid=work(null);assert.equal(coreAssessSpecification(coreFinalizeStation(applyStationLabor(invalid))).costComplete,false);
});
test('labor is not physical mass and cannot shift position labels of following mass rows',()=>{
 const w=applyStationLabor(work());
 w.next.entities['station-spec'].items.push({position:'08.01',name:'Насос для проверки',section:'pump',option:'primaryPump',equipmentId:w.resources.pumps[0].id,quantity:3,unit:'шт.',details:'Маркер насоса',price:100,status:'selected',technicalStatus:'ready'});
 const masses=componentMassData({project:w.next,resources:w.resources,pumps:w.resources.pumps,issues:[]});
 assert.equal(masses.rows.length,1);assert.equal(masses.rows[0].position,'01.001');assert.equal(masses.rows[0].details,'Маркер насоса');assert.equal(masses.rows[0].totalMassKg,60);
});
test('hidden labor instrument compiles, evaluates before finalization, and connects only once',async()=>{
 const {initialTools}=await load('node-tools/factory'),{addProductTool}=await load('node-tools/authoring');
 const {boundaryType,syncInstrument}=await load('node-tools/visualization-tools');
 const {addLaborCalculation}=await load('node-tools/labor-upgrade');
 const {compileTools}=await load('node-tools/compiler'),{evaluateProduct}=await load('node-tools/runtime');
 const {makeField}=await load('engineering/schema');
 const spec=addProductTool(initialTools(),'Спецификация'),doc=spec.document,g=doc.diagrams.find(g=>g.id===spec.diagram);
 const supply={id:'test.supply',name:'Состав',category:'Тест',operation:'merge',formulas:{},fields:[makeField('payload','Состав','object','stationSpecificationWork'),{...makeField('value','Состав','object','stationSpecificationWork'),direction:'output'}]};doc.types.push(supply);
 g.nodes=g.nodes.filter(n=>['source','result','form'].includes(n.id));g.edges=g.edges.filter(e=>e.from==='form'&&e.to==='result');
 g.nodes.push({id:'supply',type:supply.id,name:'Состав',x:0,y:200,values:{payload:work(25,180)}},{id:'finalize',type:'spec.finalize',name:'Спецификация',x:800,y:200,values:{}});
 g.edges.push({from:'supply',out:'value',to:'finalize',input:'work'},{from:'finalize',out:'result',to:'result',input:'value'});
 boundaryType(doc,g,'result').fields.find(f=>f.key==='value').meaning='stationSpecificationResult';syncInstrument(doc,g);
 const before=structuredClone(doc),added=addLaborCalculation(doc,spec.id);assert.deepEqual(doc,before);assert.deepEqual(addLaborCalculation(added.document,spec.id),added);
 const program=compileTools(added.document,'test-labor');assert.equal(program.tools.find(t=>t.id===added.id).workspaceVisible,false);
 const contexts=Object.fromEntries(program.tools.map(t=>[t.id,{values:{},defaults:{},role:'admin'}]));
 const result=evaluateProduct(program,spec.id,contexts);assert.equal(result.value.project.entities['station-spec'].laborCalculation.costRub,37080);
 const labor=evaluateProduct(program,added.id,contexts);assert.equal(labor.view.kind,'form');assert.equal(labor.value.next.entities['station-spec'].items.filter(r=>r.option==='labor').length,1);
});
