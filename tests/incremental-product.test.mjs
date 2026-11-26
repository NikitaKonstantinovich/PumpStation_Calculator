import assert from "node:assert/strict";
import test from "node:test";
import {loadTs} from "./load-ts.mjs";
const app=name=>new URL("../app/"+name+".ts",import.meta.url);
const {Calculation}=await loadTs(app("node-tools/product-execution"));
const {acceptedWorkspace,WorkspacePass}=await loadTs(app("node-tools/incremental-workspace"));
const {GraphEquality}=await loadTs(app("graph-value"));
const {provideRequestPublication}=await loadTs(app("engineering/runtime"));
const ctx={values:{},defaults:{},role:"admin"}, pins={version:"p1",baseVersions:{rule:"1"},sourceVersions:{catalog:"a"}};

test("equal ports stop propagation, detached pass-through fields keep their new values, unknown operations run again",()=>{
 const read={}, downstream={}, extension={};let expensive=0,unregistered=0;
 function evaluate(n,previous){
  const calc=new Calculation(previous);
  const out=calc.reuse(read,ctx,{n},()=>({fixed:{length:200},price:n}),"object");
  const dim=calc.reuse(downstream,ctx,{geometry:out.fixed},()=>{expensive++;return {diameter:125};},"object");
  calc.reuse(extension,ctx,{},()=>{unregistered++;return {};});
  return {calc,out,dim};
 }
 const a=evaluate(10),b=evaluate(12,a.calc.snapshot());
 assert.equal(a.out.fixed,b.out.fixed);assert.equal(b.out.price,12);assert.equal(a.out.price,10);assert.equal(a.dim,b.dim);
 assert.equal(expensive,1);assert.equal(unregistered,2);
 const eq=new GraphEquality().same;
 assert.equal(eq({x:undefined},{}),false);
 assert.equal(eq(new Array(1),[undefined]),false);
 assert.equal(eq({a:1,b:2},{b:2,a:1}),false);
});
test("fabrication fields and provenance remain dependencies of the physical project",async()=>{
 const {physicalProject}=await loadTs(app("collector-physical-inputs"));
 const {reviewedPhysicalRules}=await loadTs(app("engineering/physical-publication"));
 const day=new Date().toISOString();
 const card={configuration:{dn:125,material:"steel",execution:"welded"},calculation:{bom:[{componentId:"bolt",quantity:2}],branchLengthsMm:[200]},calculationConfirmedAt:day,database:{id:"collector",code:"pipe",price:100,priceUpdatedAt:day}};
 const project={project:{id:"one"},entities:{"station-spec":{items:[{option:"suctionCollector",price:100}]},
  "station-collectors":{suction:card,discharge:card}}};
 const normalized=physicalProject(project), next=structuredClone(project),alter=next.entities["station-collectors"].suction, eq=new GraphEquality().same;
 alter.database.price=135;next.entities["station-spec"].items[0].price=135;
 assert.ok(eq(normalized,physicalProject(next)));
 for(const change of [c=>c.configuration.material="stainless",c=>c.configuration.dn=150,c=>c.configuration.execution="loose",c=>c.calculation.bom[0].componentId="M16",c=>c.calculation.branchLengthsMm[0]++,c=>c.calculationConfirmedAt="2000-01-01"]){
  const modified=structuredClone(next);change(modified.entities["station-collectors"].suction);
  assert.equal(eq(normalized,physicalProject(modified)),false);
 }
 provideRequestPublication(()=>({version:"custom",plans:{unpublishedOperation:{steps:[]}},args:{}}));
 try{assert.equal(reviewedPhysicalRules(),false);}finally{provideRequestPublication(()=>undefined);}
});
test("the 30-day validity boundary invalidates an otherwise identical collector port",()=>{
 const id={}, old=Date.now, date="2026-10-01T00:00:00Z", args={state:{suction:{database:{priceUpdatedAt:date}}}};
 let count=0;
 try{
  Date.now=()=>Date.parse(date)+29*86400000;
  const a=new Calculation();a.reuse(id,ctx,args,()=>++count,"collector.resolve");
  Date.now=()=>Date.parse(date)+30*86400000;
  const b=new Calculation(a.snapshot());assert.equal(b.reuse(id,ctx,args,()=>++count,"collector.resolve"),2);
 }finally{Date.now=old;}
});
test("only the committed matching revision is visible, scoped to storage, owner, publication, pins, role and rules",()=>{
 const db={},program={},state={product:pins,tools:{}},nodes=new Map(),engine={version:"rules1",plans:{},args:{}};
 let rules=engine;provideRequestPublication(()=>rules);
 try{
  const seed=acceptedWorkspace(db,"a","project",4,state);seed.pass.finish(program,"admin",pins,nodes);seed.commit(5,state);
  const read=(storage=db,owner="a",id="project",revision=5,prior=state)=>acceptedWorkspace(storage,owner,id,revision,prior).pass;
  assert.equal(read().inputs(program,"admin",pins).nodes,nodes);
  for(const pass of [read({}),read(db,"b"),read(db,"a","other"),read(db,"a","project",4),read(db,"a","project",5,{...state,tools:{changed:true}})])
    assert.equal(pass.inputs(program,"admin",pins),undefined);
  assert.equal(read().inputs(program,"base",pins),undefined);
  assert.equal(read().inputs({}, "admin",pins),undefined);
  assert.equal(read().inputs(program,"admin",{...pins,sourceVersions:{catalog:"b"}}),undefined);
  assert.equal(read().inputs(program,"admin",{...pins,baseVersions:{rule:"2"}}),undefined);
  rules={...engine,version:"rules2"};assert.equal(read().inputs(program,"admin",pins),undefined);rules=engine;
  const rejected=read();rejected.finish(program,"admin",pins,new Map());assert.equal(read().inputs(program,"admin",pins).nodes,nodes);
  const late=acceptedWorkspace(db,"a","project",4,state);late.pass.finish(program,"admin",pins,new Map());late.commit(4,state);
  assert.equal(read().inputs(program,"admin",pins).nodes,nodes);
  assert.equal(new WorkspacePass().inputs(program,"admin",pins),undefined);
 }finally{provideRequestPublication(()=>undefined);}
});
