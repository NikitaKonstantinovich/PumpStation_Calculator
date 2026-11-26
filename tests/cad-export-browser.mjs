// Run with node tests/cad-export-browser.mjs. CHROME_BIN selects a Chromium executable.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { build } from "esbuild";
import { loadTs } from "./load-ts.mjs";

const { cadComponentRows, snapshotKey: componentSnapshotKey } = await loadTs(new URL("../app/cad-export.ts", import.meta.url));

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
function render(x, withComponent = false, projectId = "browser-test", length = 120) {
  const components=[part("visible",x,false),part("missing",30,true)];
  if(withComponent) components.push({...part("insert",55,true),name:"Вставка DN50",
    insertion:{hiddenPieceIds:[],template:{issues:[],geometry:{pieces:[{
      id:"tube",componentId:"tube-dn50",name:"Труба",position:[0,0,0],rotation:[0,0,0],
      fidelity:"parametric",shape:{kind:"tube",lengthMm:length,outerMm:60,innerMm:54}
    }]}}}});
  if(withComponent) {
    components.push({...structuredClone(components.at(-1)),id:"insert-copy",position:[500,200,40],rotation:[0,0,90]});
    components.push({...part("frame",0,false),name:"Гнутая рама",kind:"frame"});
    components.push({...part("collector",0,true),name:"Коллектор DN100",collector:{hiddenPieceIds:[],template:{side:"suction",circuit:1,
      main:{componentId:"collector-pipe",lengthMm:600,outerMm:108,innerMm:102},branches:[],pieces:[],ports:[],issues:[],assumptions:[],
      bounds:[-300,-54,-54,300,54,54],geometryKey:"fixture"}}});
  }
  const project=createProject("test",{id:projectId,timestamp:"2026-11-01"});
  const entity={...project.entities["station-model"],editor:{...emptyEditor(),assembly:{version:1,sourceFingerprint:"geometry",components}}};
  project.entities["station-model"]=entity;
  root.render(<div data-project-id={projectId}><CadProvider project={project} enabled><CadExportMenu compact/><ModelTool project={project} catalogue={[]} entity={entity} onChange={next=>{picked=next.editor?.selectedId}}/></CadProvider></div>);
}
const button=name=>[...document.querySelectorAll("button")].find(b=>b.textContent.includes(name));
const tab=name=>[...document.querySelectorAll(".model-tool [role=tab]")].find(b=>b.textContent===name);
const panel=()=>document.querySelector(".model-tool [role=tabpanel]");
const componentRows=()=>[...(panel()?.querySelectorAll("tbody tr")??[])];
const componentRow=name=>componentRows().find(row=>row.querySelector("th").textContent.includes(name));
const rowAction=(row,name)=>[...(row?.querySelectorAll("button")??[])].find(b=>b.textContent.includes(name));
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
  const rowButton=name=>rowAction(componentRow("Вставка DN50"),name);
  await wait(()=>rowButton("Собрать в SOLIDWORKS")&&!rowButton("Собрать в SOLIDWORKS").disabled);
  if(componentRows().length!==3 || componentRow("Вставка DN50").querySelector("td").textContent!=="2")throw Error("identical inserts are not grouped with quantity two");
  if(!componentRow("Гнутая рама")?.querySelector("small")?.textContent.includes("Рама"))throw Error("native frame is absent from components");
  if(panel().getAttribute("aria-labelledby")!==componentsTab.id || document.querySelector("dialog[open]") || panel().querySelector(".model-view"))throw Error("components did not open as the active model tab");
  if(!rowButton("Экспорт").disabled)throw Error("component export available too early");
  rowButton("Собрать в SOLIDWORKS").click();
  await wait(function afterBuild(){return rowButton("Пересобрать")&&!rowButton("Пересобрать").disabled;});
  if(componentRow("Вставка DN50").querySelector('[role="status"]').textContent!=="Собран")throw Error("missing assembled status");
  rowButton("Экспорт").click();
  await wait(()=>panel().querySelector(".cad-export__options")?.textContent.includes("Автономный eDrawings"));
  tab("Модель").click();
  await wait(()=>panel().querySelector(".model-view"));
  tab("Модель").focus();
  tab("Модель").dispatchEvent(new KeyboardEvent("keydown",{key:"End",bubbles:true}));
  if(document.activeElement!==componentsTab)throw Error("keyboard did not focus the components tab");
  await wait(function afterSwitchingBack(){return rowButton("Пересобрать")&&!rowButton("Пересобрать").disabled;});
  if(!rowAction(componentRow("Гнутая рама"),"Экспорт 3D").disabled)throw Error("unbuilt frame can export");
  const started=performance.now();
  button("Собрать в SOLIDWORKS").click();
  await wait(()=>componentRows().every(row=>row.querySelector('[role="status"]').textContent==="Собран" && !rowAction(row,"Экспорт 3D").disabled));
  if(performance.now()-started>4500)throw Error("component states were not refreshed immediately after the full assembly");
  for(const row of componentRows()) {
    rowAction(row,"Экспорт 3D").click();
    await wait(()=>rowAction(row,"Проект SOLIDWORKS"));
    downloaded="";
    rowAction(row,"Проект SOLIDWORKS").click();
    await wait(()=>downloaded && new URL(downloaded).searchParams.get("format")==="solidworks");
  }
  render(0,true,"browser-test",130);
  await wait(()=>componentRow("Вставка DN50") && rowAction(componentRow("Вставка DN50"),"Собрать в SOLIDWORKS") && !rowAction(componentRow("Вставка DN50"),"Собрать в SOLIDWORKS").disabled);
  if(!rowAction(componentRow("Вставка DN50"),"Экспорт 3D").disabled)throw Error("changed insert retained the old assembled status");
  render(0,true,"browser-other");
  await wait(()=>document.querySelector('[data-project-id="browser-other"]') && !button("Собрать в SOLIDWORKS").disabled);
  if(!save().disabled)throw Error("new project exposed the previous project's assembly");
  button("Собрать в SOLIDWORKS").click();
  await wait(()=>document.querySelector(".cad-export__status").textContent.includes("Передача запроса"));
  render(0,true,"browser-third");
  await wait(()=>document.querySelector('[data-project-id="browser-third"]') && !button("Собрать в SOLIDWORKS").disabled);
  await new Promise(resolve=>setTimeout(resolve,1100));
  if(!save().disabled || button("Собрать в SOLIDWORKS").disabled || document.querySelector(".cad-export__status").textContent.includes("Передача запроса"))throw Error("departing project request leaked into the current project");
  await fetch("/result",{method:"POST",body:"ok"});
}
check().catch(e=>fetch("/result",{method:"POST",body:e.stack??String(e)}));
`;
// Intercept downloads at the anchor boundary. The separate SOLIDWORKS smoke test verifies the actual file bytes.
const { outputFiles }=await build({stdin:{contents:page,resolveDir:process.cwd(),loader:"tsx"},bundle:true,write:false,outdir:"out",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'}});
let finish;
const done=new Promise(resolve=>{finish=resolve;});
let builds=0, componentBuilds=0, exports=0;
const jobs=new Map(), componentJobs=new Map();
const server=createServer(async(req,res)=>{
  const url=new URL(req.url,"http://localhost");
  if(url.pathname==="/"){res.setHeader("content-type","text/html;charset=utf-8");res.end('<link rel="stylesheet" href="/test.css"><main></main><script src="/test.js"></script>');return;}
  if(url.pathname==="/test.js"){res.setHeader("content-type","application/javascript;charset=utf-8");res.end(outputFiles.find(f=>f.path.endsWith(".js")).contents);return;}
  if(url.pathname==="/test.css"){res.setHeader("content-type","text/css;charset=utf-8");res.end(outputFiles.find(f=>f.path.endsWith(".css")).contents);return;}
  if(url.pathname==="/model-assets/manifest.json"){res.setHeader("content-type","application/json");res.end('{"version":1,"profiles":{}}');return;}
  if(["/api/line-geometry","/api/model-line-data"].includes(url.pathname)){res.setHeader("content-type","application/json");res.end('{"version":1,"items":{},"issues":[]}');return;}
  const chunks=[];for await(const c of req)chunks.push(c);const body=Buffer.concat(chunks).toString();
  if(url.pathname==="/result"){res.end();finish(body);return;}
  if(!url.pathname.startsWith("/api/cad-export")){res.writeHead(404).end();return;}
  let responseJob;
  if(req.method==="POST"&&url.pathname.endsWith("/export")){
    responseJob=[...jobs.values(),...componentJobs.values()].find(job=>url.pathname.includes(job.id));
    assert(responseJob);exports++;responseJob.artifacts[url.searchParams.get("format")]="ready";
  }else if(req.method==="POST"){
    const {snapshotKey,manifest}=JSON.parse(body);
    const building={id:crypto.randomUUID(),projectId:manifest.projectId,snapshotKey,status:"building",stage:"Тестовая сборка выполняется",
      artifacts:{},warnings:[],total:manifest.instances.length,completed:0,omissions:[],createdAt:new Date().toISOString()};
    if(manifest.projectId.startsWith("cad-component/")){
      componentBuilds++;
      assert.equal(manifest.instances.length,1);
      responseJob={...building,status:"completed",total:1,completed:1,stage:"Сборка готова"};
      componentJobs.set(manifest.projectId,responseJob);
    }else {
      builds++;jobs.set(manifest.projectId,building);responseJob=building;
      const dependencies=await Promise.all(cadComponentRows(manifest.instances).map(async row=>({row,key:await componentSnapshotKey(row.instances)})));
      setTimeout(()=>{
        for(const {row,key} of dependencies) {
          const projectId='cad-component/'+row.kind+'/'+key;
          if(!componentJobs.has(projectId))componentJobs.set(projectId,{...building,id:crypto.randomUUID(),projectId,snapshotKey:key,status:"completed",
            total:row.instances.length,completed:row.instances.length,stage:"Сборка готова",artifacts:{}});
        }
        Object.assign(building,{status:"partial",stage:"Сборка готова с предупреждениями",completed:manifest.instances.length-1,
          omissions:[{id:"instance-2",componentId:"missing",name:"missing",code:"source_missing",reason:"Нет модели",remedy:"Привязать CAD"}]});
      },600);
      if(manifest.projectId==="browser-other")await new Promise(resolve=>setTimeout(resolve,900));
    }
  }
  const target=url.searchParams.get("projectId");
  res.setHeader("content-type","application/json");res.end(JSON.stringify({job:responseJob??componentJobs.get(target)??jobs.get(target)??null}));
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const dir=await mkdtemp(join(tmpdir(),"pumpstation-cad-ui-"));
const browser=spawn(process.env.CHROME_BIN||"C:/Program Files/Google/Chrome/Application/chrome.exe",
  ["--headless","--disable-gpu","--no-first-run","--disable-extensions","--user-data-dir="+dir,"http://127.0.0.1:"+server.address().port],{windowsHide:true,stdio:"ignore"});
const closed=new Promise(resolve=>browser.once("close",resolve));
browser.on("error",e=>finish(String(e)));
const timer=setTimeout(()=>finish("Browser test timed out"),30000);
try { assert.equal(await done,"ok");assert.equal(builds,3);assert.equal(componentBuilds,1);assert.equal(exports,6);console.log("PASS browser: grouped inserts, frame/collector export, automatic component statuses, project changes, keyboard navigation and rebuild state"); }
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
