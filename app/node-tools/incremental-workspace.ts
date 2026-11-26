import { currentPublication, type Publication } from "../engineering/runtime";
import { sameJson } from "../project-merge";
import type { ToolProgram, WorkspaceData, ToolContext } from "./schema";
import type { CalculationSnapshot } from "./product-execution";
import type { UserRole } from "../user-types";

type Generation = {program:ToolProgram; engineering:Publication; role:UserRole; pins:WorkspaceData["product"]; resources?:ToolContext["resources"]; nodes:CalculationSnapshot};
type Accepted = {revision:number; workspace:WorkspaceData; generation:Generation};
const stores = new WeakMap<object,Map<string,Accepted>>();
// A process retains only the last accepted generation of two projects per binding.
const limit = 2;
export class WorkspacePass {
  generation?:Generation;
  constructor(private readonly previous?:Generation) {}
  inputs(program:ToolProgram,role:UserRole,pins:WorkspaceData["product"]) {
    const p=this.previous;
    return p?.program===program && p.engineering===currentPublication() && p.role===role && sameJson(p.pins,pins) ? p : undefined;
  }
  finish(program:ToolProgram,role:UserRole,pins:WorkspaceData["product"],nodes:CalculationSnapshot,resources?:ToolContext["resources"]) {
    this.generation={program,engineering:currentPublication(),role,pins,nodes,resources};
  }
}
export function acceptedWorkspace(storage:object,owner:string,id:string,revision:number,prior?:WorkspaceData) {
  let cache=stores.get(storage);
  if (!cache) stores.set(storage,cache=new Map());
  const key=JSON.stringify([owner,id]), entry=cache.get(key);
  const pass=new WorkspacePass(entry?.revision===revision && sameJson(prior,entry.workspace) ? entry.generation : undefined);
  return {pass, commit(actual:number,workspace:WorkspaceData) {
    if (!pass.generation || !Number.isSafeInteger(actual) || actual<revision || actual>(revision+1) || (cache.get(key)?.revision??-1)>actual) return;
    cache.delete(key);
    cache.set(key,{revision:actual,workspace,generation:pass.generation});
    while(cache.size>limit) cache.delete(cache.keys().next().value!);
  }};
}
