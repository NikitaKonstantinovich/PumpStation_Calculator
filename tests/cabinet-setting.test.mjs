import test from 'node:test';import assert from 'node:assert/strict';import {loadTs} from './load-ts.mjs';
const load=p=>loadTs(new URL('../app/'+p+'.ts',import.meta.url));
const {initialTools}=await load('node-tools/factory'),{upgradeDocument}=await load('node-tools/product'),{compileTools}=await load('node-tools/compiler'),{evaluateProduct}=await load('node-tools/runtime');
const {addCabinetProjectSetting,migrateCabinetProjectSetting}=await load('node-tools/cabinet-setting-upgrade');
const {addBentFrameProjectSetting}=await load('node-tools/bent-frame-setting');
test('cabinet setting is an equipment option with an editable boolean binding and survives explicit document upgrade',()=>{
 const doc=upgradeDocument(initialTools()),program=compileTools(doc,'cabinet-setting-test');assert.deepEqual(addCabinetProjectSetting(doc,'settings'),doc);
 const all=v=>[v,...(v.children??[]).flatMap(all)];
 for(const value of [false,true]){const result=evaluateProduct(program,'settings',{settings:{values:{cabinetSeparate:value},defaults:{},role:'admin'}});assert.equal(result.value.cabinetSeparate,value);const section=all(result.view).find(v=>v.kind==='section'&&v.label==='Комплектация'),binding=all(section).find(v=>v.binding?.key==='cabinetSeparate').binding;assert.equal(binding.value,value);assert.equal(binding.permission,'options');assert(binding.editable);}
});
test('legacy true and false migrate once; explicit project settings win and other frame inputs survive',()=>{
 const program={tools:[{id:'settings'},{id:'frame'}],plans:{settings:{steps:[{id:'settings/option',parameter:{key:'cabinetSeparate'}},{id:'settings/tank',parameter:{key:'membraneTank'}}]},frame:{steps:[{id:'frame/in',operation:'frame.inputs'}]}}};
 for(const value of [false,true])for(const explicit of [undefined,false,true]){const contexts={settings:{values:explicit===undefined?{}:{cabinetSeparate:explicit}},frame:{values:{channelInputs:{cabinetSeparate:value,cabinetEnclosureWidthMm:800},other:14}}};migrateCabinetProjectSetting(program,contexts);assert.equal(contexts.settings.values.cabinetSeparate,explicit??value);assert.deepEqual(contexts.frame.values,{channelInputs:{cabinetEnclosureWidthMm:800},other:14});const before=structuredClone(contexts);migrateCabinetProjectSetting(program,contexts);assert.deepEqual(contexts,before);}
});

test('an existing settings graph gains the saved 3 mm option with the standard options permissions',()=>{
 const doc=upgradeDocument(initialTools()), legacy=structuredClone(doc);
 const graph=legacy.diagrams.find(g=>g.id==='tool.settings');
 const key='bentFrameThickness', fieldId='field_'+key;
 const parameter=graph.nodes.find(n=>n.id===key), record=legacy.types.find(t=>t.id===graph.nodes.find(n=>n.id==='settings').type);
 graph.nodes=graph.nodes.filter(n=>n.id!==key&&n.id!==fieldId);
 graph.edges=graph.edges.filter(e=>![key,fieldId].includes(e.from)&&![key,fieldId].includes(e.to));
 record.fields=record.fields.filter(f=>f.key!==key);
 for(const f of record.fields)if(f.shape)f.shape=f.shape.filter(p=>p.key!==key);
 legacy.types=legacy.types.filter(t=>t.id!==parameter.type);
 const snapshot=structuredClone(legacy), upgraded=addBentFrameProjectSetting(legacy,'settings');
 assert.deepEqual(legacy,snapshot);
 assert.equal(addBentFrameProjectSetting(upgraded,'settings'),upgraded);
 for(const version of [doc,upgraded]){
  const program=compileTools(version,'bent-frame-setting-test');
  for(const [role,value,expected,editable] of [['plus',undefined,'auto',true],['plus','3','3',true],['base',undefined,'auto',false]]){
   const values=value===undefined?{}:{[key]:value};
   const result=evaluateProduct(program,'settings',{settings:{values,defaults:{},role}});
   const binding=result.view.children.find(v=>v.label==='Комплектация').children.find(v=>v.binding?.key===key).binding;
   assert.deepEqual(binding.field.optionNames,{auto:'Автоматически','3':'3 мм'});
   assert.equal(binding.editable,editable);
   assert.equal(result.value[key],expected);
  }
 }
});
