// Run with node tests/cad-export-browser.mjs. CHROME_BIN selects a Chromium executable.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { build } from "esbuild";

const page = `
import React from "react";
import {createRoot} from "react-dom/client";
import {CadProvider} from "./app/cad-build-state";
import {CadExportMenu} from "./app/cad-export-menu";
import {ModelTool} from "./app/model-editor/tool";
import {emptyEditor} from "./app/model-editor/model";
import {createProject} from "./app/project-config";
const root=createRoot(document.querySelector("main"));
const part=(id,x,missing)=>({id,name:id,kind:"equipment",position:[x,0,0],rotation:[0,0,0],parameters:{},hidden:false,ports:[],
  cadSource:missing?undefined:{hash:"a".repeat(64),path:"Equipment/test.step"}});
let picked;
function render(x, withComponent = false) {
  const components=[part("visible",x,false),part("missing",30,true)];
  if(withComponent) components.push({...part("insert",55,true),name:"Вставка DN50",
    insertion:{hiddenPieceIds:[],template:{issues:[],geometry:{pieces:[{
      id:"tube",componentId:"tube-dn50",name:"Труба",position:[0,0,0],rotation:[0,0,0],
      fidelity:"parametric",shape:{kind:"tube",lengthMm:120,outerMm:60,innerMm:54}
    }]}}}});
  const project=createProject("test",{id:"browser-test",timestamp:"2026-11-01"});
  const entity={...project.entities["station-model"],editor:{...emptyEditor(),assembly:{version:1,sourceFingerprint:"geometry",components}}};
  project.entities["station-model"]=entity;
  root.render(<CadProvider project={project} enabled><CadExportMenu compact/><ModelTool project={project} catalogue={[]} entity={entity} onChange={next=>{picked=next.editor?.selectedId}}/></CadProvider>);
}
const button=name=>[...document.querySelectorAll("button")].find(b=>b.textContent.includes(name));
const tab=name=>[...document.querySelectorAll(".model-tool [role=tab]")].find(b=>b.textContent===name);
const panel=()=>document.querySelector(".model-tool [role=tabpanel]");
const wait=async test=>{const end=performance.now()+8000;while(!test()){if(performance.now()>end)throw Error(test.toString() + " → " + document.body.innerText);await new Promise(r=>setTimeout(r,25));}};
async function check(){
  render(0);
  await wait(()=>button("Собрать в SOLIDWORKS")&&!button("Собрать в SOLIDWORKS").disabled);
  const save=()=>button("Экспорт сборки");
  if(!sessionStorage.getItem("built")){
    if(!save().disabled)throw Error("save available before build");
    button("Собрать в SOLIDWORKS").click();
    await wait(()=>document.body.innerText.includes("Тестовая сборка выполняется"));
    if(!save().disabled||!button("Идёт сборка в SOLIDWORKS").disabled)throw Error("duplicate build allowed");
    tab("Предупреждения SOLIDWORKS").click();
    render(100);
    await wait(()=>document.body.innerText.includes("Собрано 1 из 2"));
    if(!save().disabled)throw Error("stale assembly available");
    render(0);
    await wait(()=>!save().disabled);
    sessionStorage.setItem("built","1");
    location.reload();
    return;
  }
  tab("Предупреждения SOLIDWORKS").click();
  await wait(()=>!save().disabled && document.body.innerText.includes("Собрано 1 из 2 элементов. Не включено 1"));
  button("missing").click();
  await wait(()=>picked==="missing" && tab("Модель").getAttribute("aria-selected")==="true");
  let downloaded="";
  HTMLAnchorElement.prototype.click=function(){downloaded=this.href;};
  for(const [label,fmt] of [["Проект SOLIDWORKS","solidworks"],["Сборка eDrawings","edrawings"],["Автономный eDrawings","edrawings-exe"]]){
    save().click();await wait(()=>button(label));button(label).click();
    await wait(()=>downloaded && new URL(downloaded).searchParams.get("format")===fmt);
  }
  save().click();
  await wait(()=>["solidworks","edrawings","edrawings-exe"].every(fmt=>document.querySelector('.cad-export__options a[download][href*="format='+fmt+'&"]')));
  if(!document.querySelector('a[href*="format=report"]'))throw Error("missing report");
  render(0,true);
  const componentsTab=tab("Комплектующие");
  if(!componentsTab || document.querySelector(".cad-export").contains(componentsTab))throw Error("components tab is outside the model tool");
  if(panel().querySelector("table"))throw Error("component table shown on the model tab");
  componentsTab.click();
  const rowButton=name=>[...panel().querySelectorAll("tbody button")].find(b=>b.textContent.includes(name));
  await wait(()=>rowButton("Собрать в SOLIDWORKS")&&!rowButton("Собрать в SOLIDWORKS").disabled);
  if(panel().getAttribute("aria-labelledby")!==componentsTab.id || document.querySelector("dialog[open]") || panel().querySelector(".model-view"))throw Error("components did not open as the active model tab");
  if(!rowButton("Экспорт").disabled)throw Error("component export available too early");
  rowButton("Собрать в SOLIDWORKS").click();
  await wait(function afterBuild(){return rowButton("Пересобрать")&&!rowButton("Пересобрать").disabled;});
  rowButton("Экспорт").click();
  await wait(()=>panel().querySelector(".cad-export__options")?.textContent.includes("Автономный eDrawings"));
  tab("Модель").click();
  await wait(()=>panel().querySelector(".model-view"));
  tab("Модель").focus();
  tab("Модель").dispatchEvent(new KeyboardEvent("keydown",{key:"End",bubbles:true}));
  if(document.activeElement!==componentsTab)throw Error("keyboard did not focus the components tab");
  await wait(function afterSwitchingBack(){return rowButton("Пересобрать")&&!rowButton("Пересобрать").disabled;});
  await fetch("/result",{method:"POST",body:"ok"});
}
check().catch(e=>fetch("/result",{method:"POST",body:String(e)}));
`;
// Intercept downloads at the anchor boundary. The separate SOLIDWORKS smoke test verifies the actual file bytes.
const { outputFiles }=await build({stdin:{contents:page,resolveDir:process.cwd(),loader:"tsx"},bundle:true,write:false,outdir:"out",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'}});
let finish;
const done=new Promise(resolve=>{finish=resolve;});
let job=null, componentJob=null, builds=0, componentBuilds=0, exports=0;
const server=createServer(async(req,res)=>{
  const url=new URL(req.url,"http://localhost");
  if(url.pathname==="/"){res.setHeader("content-type","text/html;charset=utf-8");res.end('<link rel="stylesheet" href="/test.css"><main></main><script src="/test.js"></script>');return;}
  if(url.pathname==="/test.js"){res.setHeader("content-type","application/javascript;charset=utf-8");res.end(outputFiles.find(f=>f.path.endsWith(".js")).contents);return;}
  if(url.pathname==="/test.css"){res.setHeader("content-type","text/css;charset=utf-8");res.end(outputFiles.find(f=>f.path.endsWith(".css")).contents);return;}
  if(url.pathname==="/model-assets/manifest.json"){res.setHeader("content-type","application/json");res.end('{"version":1,"profiles":{}}');return;}
  if(url.pathname==="/api/line-geometry"){res.setHeader("content-type","application/json");res.end('{"version":1,"items":{},"issues":[]}');return;}
  const chunks=[];for await(const c of req)chunks.push(c);const body=Buffer.concat(chunks).toString();
  if(url.pathname==="/result"){res.end();finish(body);return;}
  if(!url.pathname.startsWith("/api/cad-export")){res.writeHead(404).end();return;}
  if(req.method==="POST"&&url.pathname.endsWith("/export")){
    exports++; job.artifacts[url.searchParams.get("format")]="ready";
  }else if(req.method==="POST"){
    const {snapshotKey,manifest}=JSON.parse(body);
    const building={id:"11111111-1111-1111-1111-111111111111",projectId:manifest.projectId,snapshotKey,status:"building",stage:"Тестовая сборка выполняется",
      artifacts:{},warnings:[],total:2,completed:0,omissions:[],createdAt:new Date().toISOString()};
    if(manifest.projectId.startsWith("cad-component/")){
      componentBuilds++;
      assert.equal(manifest.instances.length,1);
      componentJob={...building,id:"22222222-2222-2222-2222-222222222222",status:"completed",total:1,completed:1,stage:"Сборка готова"};
      res.setHeader("content-type","application/json");res.end(JSON.stringify({job:componentJob}));return;
    }
    builds++;job=building;
    setTimeout(()=>Object.assign(job,{status:"partial",stage:"Сборка готова с предупреждениями",completed:1,
      omissions:[{id:"instance-2",componentId:"missing",name:"missing",code:"source_missing",reason:"Нет модели",remedy:"Привязать CAD"}]}),600);
  }
  res.setHeader("content-type","application/json");res.end(JSON.stringify({job:url.searchParams.get("projectId")?.startsWith("cad-component/")?componentJob:job}));
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const dir=await mkdtemp(join(tmpdir(),"pumpstation-cad-ui-"));
const browser=spawn(process.env.CHROME_BIN||"C:/Program Files/Google/Chrome/Application/chrome.exe",
  ["--headless","--disable-gpu","--no-first-run","--disable-extensions","--user-data-dir="+dir,"http://127.0.0.1:"+server.address().port],{windowsHide:true,stdio:"ignore"});
const closed=new Promise(resolve=>browser.once("close",resolve));
browser.on("error",e=>finish(String(e)));
const timer=setTimeout(()=>finish("Browser test timed out"),30000);
try { assert.equal(await done,"ok");assert.equal(builds,1);assert.equal(componentBuilds,1);assert.equal(exports,3);console.log("PASS browser: inline components tab, keyboard navigation, component build, export and rebuild state"); }
finally {
  clearTimeout(timer);
  browser.kill();
  server.closeAllConnections();
  server.close();
  await closed;
  if (dirname(resolve(dir)) === resolve(tmpdir()) && basename(dir).startsWith("pumpstation-cad-ui-")) {
    await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:300});
  }
}
