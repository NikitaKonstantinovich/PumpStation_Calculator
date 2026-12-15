import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { resolveObjectURL } from "node:buffer";
import ExcelJS from "exceljs";
import { loadTs } from "./load-ts.mjs";
import { engineeringStore } from "./fixtures/engineering-store.mjs";

const app = new URL("../app/", import.meta.url);
const { measureStation } = await loadTs(new URL("node-tools/result-dimensions.ts", app));
const { calculateStationResults, stationPositionKey } = await loadTs(new URL("node-tools/station-results.ts", app));
const part = (id, kind, position, bounds, extra = {}) => ({
  id, kind, position, bounds, rotation:[0,0,0], ports:[], parameters:{}, ...extra,
});
const header = (id, x, z, length) => part("collector-"+id, "collector", [x,0,z], [-length/2,-20,-20,length/2,20,20],
  { rotation:[0,0,90], collector:{manualGeometry:true, template:{main:{lengthMm:length}}} });

test("station envelope and centre lines use mounted parts and the vibration-support body", () => {
  const pump = part("pump-1", "pump", [0,0,200], [-200,-250,-100,200,250,600]);
  const cabinet = part("frame-cabinet", "equipment", [0,0,600], [-50,-50,-50,50,50,650], {frameMount:{role:"cabinet"}, hidden:true});
  const suction = header("suction", -300, 210, 1100), discharge = header("discharge", 500, 510, 1200);
  const support = part("support", "equipment", [0,0,-10], [-10,-100,-10,10,100,10], {rotation:[90,0,0],frameMount:{role:"support"}});
  const parked = part("spec-staged", "equipment", [2000,3000,6000], [0,0,0,500,500,500]);
  const detached = part("old", "pump", [9999,9999,9999], [0,0,0,400,400,400], {orphaned:true});
  const tank = part("tank", "equipment", [0,0,2000], [-50,-50,-50,50,50,100], {tankMount:{}});
  const assembly = {components:[pump,cabinet,suction,discharge,support,parked,detached,tank]};
  assert.deepEqual(measureStation(assembly, 40, true), {B:840,B1:800,L:1200,L1:[1100,1200],H:1280,Hp:240,H2:300,note:""});
  cabinet.position[2] = 0;
  assert.equal(measureStation(assembly,40,true).H,830);
  discharge.position[2] = 1000;
  assert.equal(measureStation(assembly,40,true).H,1050);
  assert.equal(measureStation(assembly,undefined,true).Hp,null);
  assert.equal(measureStation(assembly,undefined,true).B,840);
});

function summary(price=123.45, optionId="manual-a", dn=40) {
  const headerConfig = {connection:"threaded",dn,pn:16,material:"aisi304",stationType:"utility",primary:{dn:25,pn:16,connection:"threaded",working:2,reserve:1,spacing:200},secondary:null};
  const card = {status:"uncalculated",configuration:headerConfig};
  const rows = [{name:"Манометр", assemblyRole:"project-option:"+optionId, option:"projectOption", details:"Ручная опция проекта", section:"other", price, quantity:1, unit:"шт.", status:"selected",position:"09.001"}];
  const project = {project:{id:"station",name:"Расчёт"},entities:{
    "station-settings":{kind:"settings",stationType:"utility",vibrationCompensators:true,dendorValves:true},
    "system-input":{kind:"input",flowRate:5,head:10,selectedPumpId:"p",workingPumpCount:2,reservePumpCount:1},
    "station-collectors":{suction:card,discharge:{...card,configuration:{...headerConfig,dn:80,connection:"flanged"}}},
    "station-spec":{items:rows},
  }};
  const spec = {items:rows,readiness:{compositionComplete:true,technicalReady:true,costComplete:true,knownTotal:price,findings:[]}};
  return calculateStationResults({project,pumps:[],resources:{}},spec,{mass:{dryKg:45}},undefined,undefined,undefined,undefined,"Имя проекта");
}

test("identity follows fabrication, independent of the project name, option IDs and updated prices", async () => {
  const result = summary(), repriced = summary(432.1,"manual-b");
  assert.equal(result.projectName,"Имя проекта");
  assert.equal(result.dryKg,45);
  assert.deepEqual(result.options,["Виброкомпенсаторы","Арматура Дендор","Манометр"]);
  assert.equal(result.suctionDn,"1½″"); assert.equal(result.dischargeDn,"DN 80");
  assert.deepEqual(result.dimensions.L1, [600,600]);
  assert.equal(result.identity,repriced.identity);
  assert.notEqual(result.identity,summary(123.45,"manual-a",25).identity);
  assert.match(await stationPositionKey(result.identity),/^[a-f0-9]{64}$/);
});

test("position API verifies the saved calculation, creates once and refreshes only the matched revision", async () => {
  const store = await engineeringStore(), key = "__stationApi"+crypto.randomUUID().replaceAll("-","");
  const result = summary(), hash = await stationPositionKey(result.identity);
  const config = {project:{id:"p",name:result.projectName},workspace2:{product:{version:"v",baseVersions:{},sourceVersions:{}}}};
  const state = globalThis[key] = {config,result};
  const probes = Object.fromEntries(Object.entries({
    "release-server": "export const guardDisabledBetaFeature=async()=>null;",
    "project-storage-server": `export const storageOperation=async(owner,command)=>owner==="fixture" && command.id==="p" && command.action==="load"?Response.json({config:globalThis.${key}.config}):Response.json({error:"нет проекта"},{status:404});`,
    "node-tools/storage-server": 'export {ToolError} from "./errors";export const toolProgram=async()=>({tools:[{id:"results"}],plans:{results:{steps:[{id:"results/panel",operation:"ui.stationResults"}]}}});export const toolDefaults=async()=>({defaults:{}});export const toolResources=async()=>({resources:{}});',
    "node-tools/product-state": "export const productContexts=()=>({});",
    "node-tools/runtime": `export const evaluateProduct=()=>({view:{kind:"station-results",stationResults:globalThis.${key}.result}});`,
  }).map(([path,source])=>[new URL(path+".ts",app).href,source]));
  try {
    const api=await store.load("api/station-positions/route",probes);
    async function call(body, extra={}, signedIn=true) {
      const method=body===undefined?"GET":"POST";
      const response=await api[method](new Request("http://fixture/api/station-positions?key="+hash,{method,
        headers:{...(signedIn?{"x-test-role":"manager"}:{}),...extra},...(method==="POST"?{body:JSON.stringify(body)}:{})}));
      return {status:response.status,body:await response.json()};
    }
    const request={action:"create",projectId:"p",toolId:"results",projectName:result.projectName,priceKopecks:12345};
    assert.equal((await call(undefined,{},false)).status,401);
    assert.equal((await call()).body.position,null);
    assert.equal((await call(null)).status,400);
    assert.equal((await call(request,{origin:"http://other"})).status,403);
    assert.equal((await call({...request,projectId:"different"})).status,404);
    assert.equal((await call({...request,priceKopecks:1})).status,409);
    const attempts=await Promise.all([call(request),call(request)]);
    assert.deepEqual(attempts.map(r=>r.status).sort(),[201,409]);
    const created=attempts.find(r=>r.status===201).body.position;
    assert.equal(created.name,result.projectName); assert.equal(created.price,123.45);
    const old=store.sql.prepare("SELECT parameters_json FROM station_positions").get().parameters_json;
    state.result=summary(432.1,"reopened"); config.project.name="Второй проект";
    const refresh={...request,action:"refresh",projectName:config.project.name,priceKopecks:43210,revision:created.revision};
    const updated=await call(refresh);
    assert.equal(updated.status,200);
    assert.deepEqual(updated.body.position,{...created,price:432.1,revision:2});
    assert.equal((await call(refresh)).status,409);
    state.result={...state.result,price:null};
    assert.equal((await call({...refresh,revision:2})).status,422);
    assert.deepEqual((await call()).body.position,updated.body.position);
    const [row]=await (await store.load("station-position-store-server")).stationPositionCatalog();
    assert.equal(row.price,432.1); assert.equal(row.weightKg,45);
    assert.equal(store.sql.prepare("SELECT parameters_json FROM station_positions").get().parameters_json,old);
  } finally {delete globalThis[key]; store.close();}
});

test("the results download contains the displayed specification in an Excel workbook", async () => {
  const path=new URL("specification-export.ts",app), source=(await readFile(path,"utf8")).replace('import("exceljs")',`import(${JSON.stringify(import.meta.resolve("exceljs"))})`);
  const {downloadSpecification}=await loadTs(new URL("node-tools/download-specification.ts",app),{[path.href]:source});
  const before=globalThis.document;
  let blob,filename;
  globalThis.document={createElement:()=>({click(){filename=this.download;blob=resolveObjectURL(this.href)}})};
  try {
    await downloadSpecification(summary().specification,"xlsx","Спецификация — Имя проекта");
    assert.equal(filename,"Спецификация — Имя проекта.xlsx");
    const workbook=new ExcelJS.Workbook();
    await workbook.xlsx.load(await blob.arrayBuffer());
    const row=workbook.worksheets[0].getSheetValues().find(r=>r?.includes("Манометр"));
    assert(row?.includes(123.45));
  } finally {if(before)globalThis.document=before;else delete globalThis.document;}
});
