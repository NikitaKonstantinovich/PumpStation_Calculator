import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,load,resources,parseProjectConfig} from './fixtures/station-specification.mjs';
const {normalizeProjectManualOptions,applyProjectManualOptions}=await load('project-manual-options');
const {numberSpecificationItems}=await load('specification-order');
const {coreVisibleSpecificationItems}=await load('specification-presentation');
const {coreAssessSpecification}=await load('specification-readiness');
const {calculateStationMarkup}=await load('station-markup');
const {specificationSourceFingerprint}=await load('station-specification');
const {specificationExportRows}=await load('specification-export');
const {SPECIFICATION_GROUPS}=await load('node-tools/specification-nodes');
const {componentMassData}=await load('node-tools/component-masses');
const row=(section,position)=>({section,position,name:section,quantity:1,price:10,details:'',status:'selected',technicalStatus:'ready'});

test('eight sections use the requested order with continuous hydraulic numbering in display and export',()=>{
 const input=['other','markup','labor','electrical','discharge','suction','frame','control','pump'].map((s,i)=>row(s,String(i))),before=structuredClone(input);
 const numbered=numberSpecificationItems(input);
 assert.deepEqual(numbered.map(i=>i.section),['pump','control','frame','suction','discharge','electrical','labor','markup','other']);
 assert.deepEqual(numbered.map(i=>i.position),['01.001','02.001','03.001','04.001','04.002','05.001','06.001','07.001','08.001']);
 assert.deepEqual(input,before);assert.deepEqual(numberSpecificationItems(numbered),numbered);
 const exported=specificationExportRows(input,SPECIFICATION_GROUPS);
 assert.deepEqual(exported.filter(i=>i.kind==='group').map(i=>i.cells[0]),[1,2,3,4,5,6,7,8]);
 assert.deepEqual(exported.filter(i=>i.kind==='item').map(i=>i.cells[0]),numbered.map(i=>i.position));
});

test('project options have only name/price input, allow duplicate names and zero price, and survive save/load without changing hydraulic identity',()=>{
 const p=fixture(),identity=specificationSourceFingerprint(p),before=structuredClone(p);
 p.entities['station-settings'].manualOptions=[{id:'one',name:'Доставка',price:1000},{id:'two',name:'Доставка',price:0}];
 assert.equal(specificationSourceFingerprint(p),identity);
 const calculated=applyProjectManualOptions(p),items=calculated.entities['station-spec'].items.filter(i=>i.option==='projectOption');
 assert.equal(items.length,2);assert.deepEqual(items.map(i=>[i.name,i.price,i.quantity]),[['Доставка',1000,1],['Доставка',0,1]]);
 assert.deepEqual(applyProjectManualOptions(calculated),calculated);
 const parsed=parseProjectConfig(JSON.parse(JSON.stringify(calculated)));
 assert.deepEqual(parsed.entities['station-settings'].manualOptions,p.entities['station-settings'].manualOptions);
 assert.equal(coreAssessSpecification(calculated).knownTotal-coreAssessSpecification(before).knownTotal,1000);
 const a=calculateStationMarkup(before),b=calculateStationMarkup(calculated);assert.equal(a.frameCostRub,b.frameCostRub);assert.equal(a.hydraulicCostRub,b.hydraulicCostRub);
 const visible=coreVisibleSpecificationItems(calculated.entities['station-spec'],calculated.entities['station-settings']);assert.deepEqual(visible.filter(i=>i.section==='other').map(i=>i.position),['08.001','08.002']);
 const exported=specificationExportRows(visible,SPECIFICATION_GROUPS);assert.equal(exported.filter(i=>i.kind==='item'&&i.cells[1]==='Доставка').length,2);
 const mass=componentMassData({project:calculated,resources,pumps:resources.pumps,issues:[]});assert.ok(mass.rows.every(i=>i.section!=='other'));
});

test('more than 500 options are preserved and deleting an option removes its cost without duplicate rows',()=>{
 const p=fixture(),options=Array.from({length:750},(_,i)=>({id:'option-'+i,name:'Опция '+i,price:i+.5}));
 assert.equal(normalizeProjectManualOptions(options).length,750);p.entities['station-settings'].manualOptions=options;
 const result=applyProjectManualOptions(p),before=coreAssessSpecification(result).knownTotal;
 result.entities['station-settings'].manualOptions=options.filter(i=>i.id!=='option-0');
 const removed=applyProjectManualOptions(result);assert.equal(removed.entities['station-spec'].items.filter(i=>i.option==='projectOption').length,749);assert.equal(before-coreAssessSpecification(removed).knownTotal,.5);
 result.entities['station-settings'].manualOptions=[];assert.equal(applyProjectManualOptions(result).entities['station-spec'].items.filter(i=>i.option==='projectOption').length,0);
});

test('blank names and unknown or invalid prices remain incomplete and do not silently become paid zero-price options',()=>{
 const p=fixture();p.entities['station-settings'].manualOptions=[{id:'a',name:'',price:null},{id:'b',name:'Цена',price:-5}];
 const options=applyProjectManualOptions(p).entities['station-spec'].items.filter(i=>i.option==='projectOption');
 assert.ok(options.every(i=>i.technicalStatus==='incomplete'&&i.price===null));assert.ok(options[0].technicalNotes.some(t=>t.includes('название')));
 assert.throws(()=>normalizeProjectManualOptions([{id:'same',name:'a',price:1},{id:'same',name:'b',price:2}]),/повторяется/);
});

test('existing settings graph upgrade is idempotent and exposes manual options after existing equipment fields',async()=>{
 const {initialTools}=await load('node-tools/factory'),{addManualProjectOptions}=await load('node-tools/manual-options-upgrade');
 const {compileTools}=await load('node-tools/compiler'),{evaluateProduct}=await load('node-tools/runtime');
 const {defaultProjectSettings}=await load('default-settings');
 const {upgradeDocument}=await load('node-tools/product');
 const doc=upgradeDocument(initialTools()),program=compileTools(doc,'manual-options-test'),settings=program.tools.find(t=>program.plans[t.id].steps.some(s=>s.parameter?.key==='manualOptions'));
 assert.ok(settings);const upgraded=addManualProjectOptions(doc,settings.id);assert.deepEqual(upgraded,doc);
 const contexts=Object.fromEntries(program.tools.map(t=>[t.id,{values:{},defaults:defaultProjectSettings(),role:'admin'}]));
 const value=[{id:'manual',name:'Упаковка',price:350.5}];contexts[settings.id].values.manualOptions=value;
 const result=evaluateProduct(program,settings.id,contexts);assert.deepEqual(result.value.manualOptions,value);
 const equipment=result.view.children.find(v=>v.label==='Комплектация');assert.equal(equipment.children.at(-1).binding.field.meaning,'projectManualOptions');
 const legacy=structuredClone(doc),g=legacy.diagrams.find(g=>g.id===settings.diagram);
 const parameter=g.nodes.find(n=>legacy.types.find(t=>t.id===n.type)?.parameter?.key==='manualOptions'),ui=g.edges.find(e=>e.from===parameter.id&&e.out==='binding').to;
 const record=g.nodes.find(n=>n.id==='settings'),type=legacy.types.find(t=>t.id===record.type);
 type.fields=type.fields.filter(f=>f.key!=='manualOptions');for(const field of type.fields)if(field.shape)field.shape=field.shape.filter(f=>f.key!=='manualOptions');
 g.nodes=g.nodes.filter(n=>![parameter.id,ui].includes(n.id));g.edges=g.edges.filter(e=>![parameter.id,ui].includes(e.from)&&![parameter.id,ui].includes(e.to));legacy.types=legacy.types.filter(t=>t.id!==parameter.type);
 const added=addManualProjectOptions(legacy,settings.id);assert.deepEqual(addManualProjectOptions(added,settings.id),added);assert.ok(compileTools(added,'manual-options-upgraded'));
});
