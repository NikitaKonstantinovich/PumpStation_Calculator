globalThis.__PSC_RELEASE_PROFILE__ = "full";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadTs } from "./load-ts.mjs";
globalThis.__cadTest={env:{},user:{id:"owner",role:"pro"},calls:[],response:()=>Response.json({job:null})};
const url=new URL("../app/cad-export-server.ts",import.meta.url);
const source=(await readFile(url,"utf8")).replace('import { env } from "cloudflare:workers";','const env=globalThis.__cadTest.env;').replace('await fetch(','await globalThis.__cadTest.fetch(');
globalThis.__cadTest.fetch=async(url,options)=>{globalThis.__cadTest.calls.push({url,options});return globalThis.__cadTest.response();};
const {cadRequest,readCadBody,CAD_MAX_BYTES}=await loadTs(url,{[url.href]:source,[new URL("../app/auth-server.ts",import.meta.url).href]:'export async function currentUser(){return globalThis.__cadTest.user} export const json=(data,status=200,headers)=>Response.json(data,{status,headers});'});
test("CAD export requires login, geometry access, server configuration and same origin",async()=>{
  const s=globalThis.__cadTest,r=new Request("https://app.test/api/cad-export");
  s.user=null;assert.equal((await cadRequest(r,"/v1/jobs")).status,401);
  s.user={id:"owner",role:"plus"};assert.equal((await cadRequest(r,"/v1/jobs")).status,403);
  s.user={id:"owner",role:"pro"};assert.equal((await cadRequest(r,"/v1/jobs")).status,503);
  s.env.CAD_EXPORT_URL="https://cad.test";s.env.CAD_EXPORT_TOKEN="server-only-token";
  assert.equal((await cadRequest(new Request(r,{headers:{origin:"https://evil.test"}}),"/v1/jobs","{}")).status,403);
  assert.equal(s.calls.length,0);
  await cadRequest(r,"/v1/jobs",JSON.stringify({manifest:{projectId:"p",instances:[],warnings:[]}}));
  assert.equal(s.calls[0].options.headers["X-Cad-Owner"],"owner");assert.equal(s.calls[0].options.redirect,"manual");
});
test("station submission plans one component build for two translated insertions and uses the standalone snapshot key", async () => {
  const {snapshotKey} = await loadTs(new URL("../app/cad-export.ts", import.meta.url));
  const pose = x => [1,0,0,0,1,0,0,0,1,x,0,0,1,0,0,0];
  const instances = [0,2].map((x,i) => ({
    id:"part-"+i, name:"Труба", detailName:"Труба", componentId:"insert-"+i, group:"Контур", hidden:false,
    parameters:{}, geometry:{kind:"tube", outerMm:60, innerMm:54, lengthMm:100}, transform:pose(x),
    subassembly:{id:"insert-"+i,name:"Вставка "+i,kind:"insertion",transform:pose(x)},
  }));
  const manifest = {version:1,projectId:"station",instances,warnings:[]};
  const payload = {manifest,requestId:"build",snapshotKey:await snapshotKey(instances),componentBuilds:[{path:"from-client"}]};
  const state = globalThis.__cadTest;
  state.response=()=>Response.json({job:null});
  const r = new Request("https://app.test/api/cad-export");
  assert.equal((await cadRequest(r,"/v1/jobs",JSON.stringify(payload))).status,200);
  const plan = JSON.parse(state.calls.at(-1).options.body).componentBuilds;
  assert.equal(plan.length,1);
  const [child] = plan;
  assert.equal(child.snapshotKey,await snapshotKey(child.instances));
  assert.deepEqual(child.occurrences,[{id:"insert-0",partIds:["part-0"]},{id:"insert-1",partIds:["part-1"]}]);
  const standalone = {...manifest,projectId:"cad-component/insertion/"+child.snapshotKey,instances:child.instances};
  assert.equal((await cadRequest(r,"/v1/jobs",JSON.stringify({...payload,manifest:standalone,snapshotKey:child.snapshotKey}))).status,200);
  assert.equal(JSON.parse(state.calls.at(-1).options.body).componentBuilds,undefined);
});
test("download streams private bytes; redirect cannot leak credentials",async()=>{
  const s=globalThis.__cadTest,r=new Request("https://app.test/api/cad-export");
  s.response=()=>new Response(new Uint8Array([9,8,7]),{headers:{"Content-Type":"application/zip"}});
  const res=await cadRequest(r,"/v1/jobs/id/download",undefined,true);
  assert.deepEqual([...new Uint8Array(await res.arrayBuffer())],[9,8,7]);assert.match(res.headers.get("Cache-Control"),/private/);
  assert.match(res.headers.get("Content-Disposition"),/pumpstation.zip/);
  s.response=()=>new Response(new Uint8Array([77,90]),{headers:{"Content-Type":"application/octet-stream"}});
  for (const [format,ext] of [["edrawings","easm"],["edrawings-exe","exe"]]) {
    const file=await cadRequest(r,"/v1/jobs/id/download?format="+format,undefined,true);
    assert.equal(file.headers.get("Content-Disposition"),'attachment; filename="pumpstation.'+ext+'"');
    assert.equal(file.headers.get("X-Content-Type-Options"),"nosniff");
  }
  s.response=()=>new Response(null,{status:302,headers:{Location:"https://evil.test"}});
  assert.equal((await cadRequest(r,"/v1/jobs")).status,502);
});
test("manifest body rejects malformed and oversized requests before forwarding",async()=>{
  const req=body=>new Request("https://app.test/api/cad-export",{method:"POST",body});
  assert.equal((await readCadBody(req("bad"))).status,400);
  assert.equal((await readCadBody(req(" ".repeat(CAD_MAX_BYTES+1)))).status,413);
  const {snapshotKey} = await loadTs(new URL("../app/cad-export.ts",import.meta.url));
  const valid=JSON.stringify({snapshotKey:await snapshotKey([]),manifest:{version:1,instances:[]}});
  assert.equal((await readCadBody(req(valid.replace(/"snapshotKey":"[^"]+"/,'"snapshotKey":"wrong"')))).status,400);
  assert.equal(await readCadBody(req(valid)),valid);
});
