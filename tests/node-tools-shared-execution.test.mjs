import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadTs } from "./load-ts.mjs";
import { engineeringStore } from "./fixtures/engineering-store.mjs";

const root = new URL("../app/node-tools/", import.meta.url);
const runtime = new URL("runtime.ts", root);
const marker = "function execute(step: Step, v: Values, context: ToolContext): Values {";
const source = await readFile(runtime, "utf8");
assert.equal(source.split(marker).length, 2);
const measurements = new AsyncLocalStorage();
globalThis.countProductExecution = (node, operation) => measurements.getStore()?.push([node, operation]);
const probes = { [runtime.href]: source.replace(marker, marker + "\n globalThis.countProductExecution(step.id, step.operation);") };
const { productEvaluator, evaluatePlan } = await loadTs(runtime, probes);
const { publicationGraph, publishedProgram } = await loadTs(new URL("product-execution.ts", root));
const { packTrace, unpackTrace } = await loadTs(new URL("trace-transport.ts", root));
const ids = ["spec", "frame", "geometry"];
const field = (key, direction, kind = "object") => ({key, direction, kind, name:key, meaning:key, unit:""});
const step = (id, fields, extra = {}) => ({id, fields, values:{}, links:[], expressions:{}, ...extra});
const link = (from, out, to, input) => ({from, out, to, input});
const output = (from, out) => step("result", [field("value","input")], {links:[link(from,out,"result","value")]});
const plan = (id, steps) => ({id:"root", productRoot:"root", toolId:id, steps});
function program(makePlan) {
  return {algorithmId:"product", version:"published-v1", product:{root:"root",dependencies:{}},
    tools:ids.map(id=>({id, name:id, diagram:id})), plans:Object.fromEntries(ids.map(id => [id,makePlan(id)]))};
}
function contexts(n = 1, role = "admin") {
  const defaults = {};
  return Object.fromEntries([...ids,"owner"].map(id => [id,{values:{n},defaults,role}]));
}
function shared(id) {
  const boundary = step("owner/source", [field("context","both")]);
  const source = step("owner/load", [field("source","input","string"),field("value","output")], {operation:"source",values:{source:"workspace2"}});
  const data = step("owner/data", [field("item","input"),field("label","input"),field("value","output")], {
    operation:"object",values:{label:{parts:[1,2]}}, links:[link(source.id,"value","owner/data","item")]});
  return plan(id, [boundary, source, data, output(data.id,"value")]);
}
const count = (events,node) => events.filter(([id])=>id===node).length;

test("published tools share actual dispatch in either order and every reader gets its own values and complete trace", () => {
  const p = JSON.parse(JSON.stringify(program(shared))), owner = contexts();
  publishedProgram(p);
  assert.equal(publicationGraph(p), publicationGraph(p));
  assert.notEqual(publicationGraph(p), publicationGraph(structuredClone(p)));
  const expected = Object.fromEntries(ids.map(id => [id, evaluatePlan(p.plans[id],owner[id],{},owner)]));
  for (const order of [ids,[...ids].reverse()]) {
    const events = [], read = productEvaluator(p,owner);
    measurements.run(events, () => {
      for (const id of [...order,...order]) {
        const result = read(id);
        assert.deepEqual(result,expected[id]);
        assert.equal(result.trace["owner/data"].outputs.value,result.value);
        assert.deepEqual(JSON.parse(JSON.stringify(unpackTrace(packTrace(result.trace)))),JSON.parse(JSON.stringify(expected[id].trace)));
        result.value.item.n=99;
        result.trace["owner/data"].outputs.value.label.parts.push(3);
        result.trace.result.sources.value="changed";
        result.issues.push({message:"local"});
      }
    });
    assert.equal(count(events,"owner/data"),1);
    assert.equal(count(events,"owner/load"),1);
    assert.equal(owner.owner.values.n,1);
  }
});

test("port wiring, owners, root source and catalog/role snapshots distinguish lookalike nodes", () => {
  function make(id) {
    const from = id === "frame" ? "owner/alternative" : "owner/literal";
    const literal = step(from,[field("v","both")],{values:{v:{n:id==="geometry"?3:1}}});
    const node = step("owner/read",[field("x","input"),field("value","output")],{
      operation:"object",links:[link(from,"v","owner/read","x")]});
    const local = step("source",[field("context","both")]);
    const pair = step(id+"/result",[field("data","both"),field("context","both"),field("value","output")],{
      operation:"merge",links:[link(node.id,"value",id+"/result","data"),link("source","context",id+"/result","context")]});
    return plan(id,[literal,node,local,pair,output(pair.id,"value")]);
  }
  const p=program(make), ctx=contexts();
  ctx.frame={...ctx.frame,role:"base",values:{n:2},resources:{pump_catalog_v2:{id:"a",items:[]}}};
  const read=productEvaluator(p,ctx), events=[];
  measurements.run(events,()=>{
    assert.equal(read("spec").value.x.n,1);
    const frame=read("frame").value;
    assert.equal(frame.role,"base");assert.equal(frame.values.n,2);assert.equal(frame.resources.pump_catalog_v2.id,"a");
    assert.equal(read("geometry").value.x.n,3);
    assert.equal(read("spec").value.values.n,1);
  });
  assert.equal(count(events,"owner/read"),3);
  const next=productEvaluator({...p,version:"v2"},{...ctx,frame:{...ctx.frame,values:{n:7},role:"pro",resources:{pump_catalog_v2:{id:"b",items:[]}}}});
  const frame=next("frame").value;
  assert.deepEqual([frame.values.n,frame.role,frame.resources.pump_catalog_v2.id,frame.algorithmVersion],[7,"pro","b","v2"]);
});

test("inactive circuit and unused ports never execute the suspended dependency", () => {
  const p=program(id=>{
    const trap=step("owner/missing",[field("source","input","string"),field("value","output")],{operation:"source",values:{source:"unregistered"}});
    const guard=step("owner/guard",[field("active","input","boolean"),field("in_data","input"),field("in_form","input"),field("data","output"),{...field("form","output"),meaning:"view"}],
      {operation:"circuit.guard",values:{active:false},links:[link(trap.id,"value","owner/guard","in_form")]});
    return plan(id,[trap,guard,output(guard.id,id==="frame"?"form":"data")]);
  });
  const events=[];
  measurements.run(events,()=>{
    const read=productEvaluator(p,contexts());
    assert.equal(read("spec").value,null);
    assert.equal(read("frame").value.enabled,false);
    assert.equal(read("geometry").trace["owner/missing"],undefined);
    const enabled=structuredClone(p);
    for(const entry of Object.values(enabled.plans))entry.steps[1].values.active=true;
    const open=productEvaluator(enabled,contexts());
    assert.equal(open("spec").value,undefined);
    assert.throws(()=>open("frame"),/Неизвестный зарегистрированный источник/);
    assert.throws(()=>open("frame"),/Неизвестный зарегистрированный источник/);
  });
  assert.equal(count(events,"owner/missing"),1);
});

test("two parallel verifications of a published version execute independently with their own inputs",async()=>{
  const store=await engineeringStore();
  try{
    const storage=await store.load("node-tools/storage-server",probes);
    const {upgradeDocument}=await store.load("node-tools/product");
    const {migrateProduct}=await store.load("node-tools/product-state");
    const state=await storage.toolState(), doc=upgradeDocument(state.draft);
    const base=await storage.toolDefaults();
    const values={stationType:"utility","main.flowRate":10,"main.head":20,"main.workingPumpCount":1,"main.reservePumpCount":0};
    const published=await storage.toolCommand({action:"publish",revision:state.revision,document:doc,values,contexts:{settings:values}},"Тест");
    const [p,other]=await Promise.all([storage.toolProgram(published.active),storage.toolProgram(published.active)]);
    assert.equal(p,other);
    const prior=migrateProduct(p,undefined,base.defaults,base.baseVersions,"admin").data;
    const events=[[],[]],numbers=["001-0023-1","001-0023-2"];
    const names=await Promise.all(numbers.map((requestNumber,i)=>{
      const next=structuredClone(prior);next.tools.settings.values={...values,requestNumber};
      return measurements.run(events[i],()=>storage.verifyWorkspace(next,prior,"admin"));
    }));
    for(const [i,entry] of events.entries()){
      const request=p.plans.settings.steps.find(s=>s.parameter?.key==="requestNumber");
      assert.equal(count(entry,request.id),1);
      assert.ok(names[i].name.endsWith(numbers[i]));
    }
  }finally{store.close();}
});
