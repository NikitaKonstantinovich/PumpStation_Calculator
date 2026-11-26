import assert from "node:assert/strict";
import test from "node:test";
import { loadTs } from "./load-ts.mjs";

const app = name => new URL("../app/" + name + ".ts", import.meta.url);
const {PUT, GET} = await loadTs(app("api/projects/route"), {
  [app("auth-server").href]: 'export const db = () => globalThis; export const currentUser = async () => ({id:"owner", role:"pro"}); export const json = (body,status) => Response.json(body,{status});',
  [app("release-server").href]: "export const guardDisabledBetaFeature = async () => null;",
  [app("project-config").href]: 'export const parseProjectConfig = raw => {if (!raw?.project) throw Error("Нет данных проекта"); return raw;};',
  [app("project-access").href]: "export const projectAccessError = () => undefined;",
  [app("base-values-server").href]: "export class BaseValuesError extends Error {}; export const verifyAppliedBaseValues = async value => value;",
  [app("node-tools/catalog-server").href]: "export class CatalogError extends Error {}",
  [app("node-tools/storage-server").href]: "export class ToolError extends Error {}; export const verifyWorkspace = (...args) => globalThis.verifySaveWorkspace(...args);",
  [app("project-storage-server").href]: "export const projectStoreBinding = () => globalThis; export const projectLimit = () => 1000000; export const storageOperation = (...args) => globalThis.saveStorage(...args);"
});

const config = {
  project: { id:"project", name:"Имя из расчёта", autoName:true },
  entities: { "station-settings": { baseValues:{} } },
  workspace2: { version:"v1", tools:{ pump:{ values:{ flow:5, head:10 } } } }
};
const request = (next, baseRevision=2) => new Request("http://localhost/api/projects", {
  method:"PUT", body:JSON.stringify({config:next,baseRevision,operation:"test"})
});
const storage = calls => async (owner, command) => {
  assert.equal(owner,"owner");
  calls.push(command);
  return Response.json(command.action === "load" ? {revision:2,config} : {revision:3});
};

test("edits outside the stored workspace verify the submitted workspace and retain its canonical name", async () => {
  const calls=[];
  globalThis.saveStorage=storage(calls);
  let checks=0;
  globalThis.verifySaveWorkspace=()=>{checks++;return {name:config.project.name};};
  const next=structuredClone(config);
  next.project.name="Имя из браузера";
  next.workspace2.tools.pump.values={head:10,flow:5};
  next.entities["station-settings"].comment="Сохранить для проверки";
  const response=await PUT(request(next));
  assert.equal(response.status,200);
  assert.equal(checks,1);
  assert.deepEqual(calls.map(c=>c.action),["load","save"]);
  assert.equal(calls[1].config.project.name,config.project.name);
  assert.equal(calls[1].config.entities["station-settings"].comment,"Сохранить для проверки");
});

test("both changed and newly created workspaces are still validated", async () => {
  const calls=[], verified=[];
  globalThis.saveStorage=storage(calls);
  globalThis.verifySaveWorkspace=async (...args) => {verified.push(args);return {name:"Новое имя из расчёта"};};
  const next=structuredClone(config);
  next.workspace2.tools.pump.values.flow=8;
  assert.equal((await PUT(request(next))).status,200);
  assert.equal((await PUT(request(next,0))).status,200);
  assert.equal(verified.length,2);
  assert.deepEqual(verified[0],[next.workspace2,config.workspace2,"pro",undefined]);
  assert.deepEqual(verified[1],[next.workspace2,undefined,"pro",undefined]);
  assert.ok(calls.filter(c=>c.action==="save").every(c=>c.config.project.name==="Новое имя из расчёта"));
});

test("unexpected backend failures return a retryable JSON response for load and save", async () => {
  const previous=console.error;
  console.error=()=>{};
  globalThis.saveStorage=async ()=>{throw Error("Network connection lost.");};
  try {
    const responses=await Promise.all([GET(new Request("http://localhost/api/projects?id=project")),PUT(request(config))]);
    for (const response of responses) {
      assert.equal(response.status,503);
      assert.match((await response.json()).error,/Повторите операцию/);
    }
  } finally { console.error=previous; }
});
