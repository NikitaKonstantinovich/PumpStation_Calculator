import {currentPublication} from "./engineering/runtime";
import type {ProjectConfig} from "./project-config";
import {mergeProjectChanges,sameProject} from "./project-merge";
import {delayAutosaveForCamera} from "./project-autosave";

import type {ProjectCard,ProjectFile} from "./project-types";
export type {ProjectCard,ProjectFile} from "./project-types";
type Receipt = {revision:number};
type Pending = {config:ProjectConfig; baseRevision:number; operation:string};
export type LocalProjectDraft = {key:string; project:string; owner:string; config:ProjectConfig; baseRevision:number; pending?:Pending; conflicted?:boolean; time:number};
const REVISION_CONFLICT = "project_revision_conflict";
export class ProjectRequestError extends Error {
  constructor(message:string, readonly status:number, readonly code?:string) { super(message); }
}
const isRevisionConflict = (error:unknown) => error instanceof ProjectRequestError && error.status===409 && error.code===REVISION_CONFLICT;
export async function projectApi<T>(params="",body?:unknown,method=body?"PUT":"GET"):Promise<T> {
  let response:Response;
  try {
    response=await fetch("/api/projects"+params,{method,cache:"no-store",signal:AbortSignal.timeout(90000),headers:{"X-Engineering-Version":currentPublication().version,...(body?{"Content-Type":"application/json"}:{})},body:body?JSON.stringify(body):undefined});
  } catch {
    throw new ProjectRequestError("Нет связи с хранилищем проектов. Повторите запрос.",0);
  }
  const data=await response.json().catch(()=>null);
  if(!response.ok) {
    const message=typeof data?.error==="string"?data.error:`Хранилище проектов вернуло ошибку HTTP ${response.status}.`;
    throw new ProjectRequestError(message,response.status,typeof data?.code==="string"?data.code:undefined);
  }
  if(!data || typeof data!=="object")throw new ProjectRequestError("Хранилище проектов вернуло неожиданный ответ.",0);
  return data;
}
let database:Promise<IDBDatabase>|undefined;
function drafts() {
  if (database) return database;
  const opening = new Promise<IDBDatabase>((resolve,reject)=>{
    const req=indexedDB.open("psc-project-drafts-v1",2);
    let blocked=false;
    req.onblocked=()=>{blocked=true;reject(Error("Хранилище черновиков занято другой вкладкой."));};
    req.onupgradeneeded=()=>{
      const store=req.result.objectStoreNames.contains("drafts")?req.transaction!.objectStore("drafts"):req.result.createObjectStore("drafts",{keyPath:"key"});
      if(!store.indexNames.contains("ownerTime"))store.createIndex("ownerTime",["owner","time"]);
      if(!store.indexNames.contains("projectTime"))store.createIndex("projectTime",["owner","project","time"]);
    };
    req.onsuccess=()=>{
      const db=req.result;
      if(blocked){db.close();return;}
      db.onversionchange=()=>{db.close();if(database===opening)database=undefined;};
      resolve(db);
    };
    req.onerror=()=>reject(req.error);
  });
  database=opening;
  void opening.catch(()=>{if(database===opening)database=undefined;});
  return opening;
}
async function writeDraft(key:string,row?:LocalProjectDraft) {
  const db=await drafts();
  await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction("drafts","readwrite"),store=tx.objectStore("drafts");
    if(row) store.put(row); else store.delete(key);
    tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
  });
}
async function removeRecoveredDraft(draft:LocalProjectDraft) {
  const db=await drafts();
  await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction("drafts","readwrite"),store=tx.objectStore("drafts"),req=store.get(draft.key);
    req.onsuccess=()=>{if(req.result?.time===draft.time)store.delete(draft.key);};
    tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
  });
}
export async function latestDraft(owner:string,id?:string):Promise<LocalProjectDraft|undefined> {
  const db=await drafts();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction("drafts");
    const store=tx.objectStore("drafts");
    const prefix=id?[owner,id]:[owner];
    const req=store.index(id?"projectTime":"ownerTime").openCursor(IDBKeyRange.bound([...prefix,0],[...prefix,Number.MAX_SAFE_INTEGER]),"prev");
    req.onsuccess=()=>resolve(req.result?.value as LocalProjectDraft|undefined);
    req.onerror=()=>reject(req.error);
    tx.onabort=()=>reject(tx.error);
  });
}
export class ProjectSession {
  latest:ProjectConfig;
  acknowledged:ProjectConfig|null;
  pending?:Pending;
  private key:string;
  private since=0;
  private timer?:ReturnType<typeof setTimeout>;
  private flight?:Promise<boolean>;
  private recovered?:LocalProjectDraft;
  private forkSource?:ProjectSession;
  private channel?:BroadcastChannel;
  private disconnect?:()=>void;
  private stopped=false;
  blocked=false;
  saveFailed=false;
  constructor(readonly owner:string, config:ProjectConfig, public revision:number,
    private notify:(message:string)=>void, private saved:(card:ProjectCard)=>void,
    private changed:(config:ProjectConfig,previous:ProjectConfig)=>void=()=>{},
    private validate:(config:ProjectConfig)=>ProjectConfig=config=>config) {
    this.latest=config;this.acknowledged=revision?config:null;
    this.key=JSON.stringify([owner,config.project.id,crypto.randomUUID()]);
  }
  recover(draft:LocalProjectDraft):boolean {
    if(this.stopped || this.dirty || draft.owner!==this.owner || draft.project!==this.latest.project.id || draft.config.project.id!==draft.project)return false;
    this.recovered=draft;
    if(draft.conflicted || draft.baseRevision!==this.revision){
      this.retainConflict(draft.config,"На сервере есть другая версия проекта. Черновик открыт. Его можно сохранить как копию.");
    }else{
      this.pending=draft.pending;
      this.update(draft.config);
    }
    return true;
  }
  get dirty() {return !sameProject(this.acknowledged,this.latest) || Boolean(this.pending);}
  connect() {
    this.stopped=false;
    if(typeof window==="undefined")return ()=>this.dispose();
    if(typeof BroadcastChannel!=="undefined") {
      this.channel=new BroadcastChannel(`psc-project:${JSON.stringify([this.owner,this.latest.project.id])}`);
      this.channel.onmessage=event=>{
        if(event.data?.type==="saved" && Number.isInteger(event.data.revision) && event.data.revision>this.revision)void this.refresh();
      };
    }
    const visible=()=>{if(document.visibilityState==="visible")void this.refresh();};
    const leaving=()=>{if(this.dirty)void this.flush();};
    window.addEventListener("focus",visible);
    window.addEventListener("pagehide",leaving);
    document.addEventListener("visibilitychange",visible);
    // Also catch saves from another device or browsers without BroadcastChannel.
    const interval=setInterval(visible,15000);
    this.disconnect=()=>{
      window.removeEventListener("focus",visible);
      window.removeEventListener("pagehide",leaving);
      document.removeEventListener("visibilitychange",visible);
      clearInterval(interval);
    };
    return ()=>this.dispose();
  }
  dispose() {
    this.stopped=true;clearTimeout(this.timer);
    this.disconnect?.();this.disconnect=undefined;
    this.channel?.close();this.channel=undefined;
  }
  retainConflict(config:ProjectConfig,message="Одновременно изменён один и тот же параметр. Откройте версию из базы или сохраните свои изменения как копию.") {
    this.latest=config;this.blocked=true;this.saveFailed=false;this.pending=undefined;clearTimeout(this.timer);
    void this.draft().catch(()=>{});
    this.notify(message);
  }
  retireAfterCopy(source:ProjectSession) {this.forkSource=source;}
  private draft() {
    const row={key:this.key,owner:this.owner,project:this.latest.project.id,config:this.latest,baseRevision:this.revision,pending:this.pending,conflicted:this.blocked,time:Date.now()};
    return writeDraft(this.key,this.dirty?row:undefined);
  }
  update(config:ProjectConfig) {
    if(this.stopped)return;
    if(config.project.id!==this.latest.project.id) throw new Error("Смена ID в открытом проекте");
    this.latest=config;
    if(!this.dirty) {clearTimeout(this.timer);return;}
    void this.draft().catch(()=>{if(!this.stopped && this.dirty)this.notify("Локальный черновик недоступен. Можно экспортировать JSON.");});
    if(this.blocked) return;
    this.notify("Есть изменения");
    this.since ||= Date.now();
    clearTimeout(this.timer);
    const deadline = this.since + 30000;
    this.scheduleAutosave(deadline, Math.max(0, Math.min(3000, deadline - Date.now())));
  }
  private scheduleAutosave(deadline: number, delay: number) {
    this.timer = setTimeout(() => {
      // Serializing a large project can block frames. Keep the original
      // deadline and let explicit saves and page exits call flush directly.
      const remaining = delayAutosaveForCamera(deadline);
      if (remaining > 0) this.scheduleAutosave(deadline, remaining);
      else void this.flush();
    }, delay);
  }
  flush():Promise<boolean> {
    clearTimeout(this.timer);
    if(this.flight) return this.flight.then(ok=>ok&&this.dirty?this.flush():ok);
    if(this.blocked || this.stopped) return Promise.resolve(false);
    return this.run(true);
  }
  refresh():Promise<boolean> {
    if(this.blocked || this.stopped || !this.revision)return Promise.resolve(false);
    if(this.flight)return this.flight.then(ok=>ok?this.refresh():false);
    return this.run(false);
  }
  private run(save:boolean):Promise<boolean> {
    const execute=()=>this.send(save);
    // Serialize writes in tabs of this browser. Optimistic server revisions
    // still protect other browsers/devices and the fallback without Web Locks.
    const perform=async()=>typeof navigator!=="undefined" && navigator.locks
      ? await navigator.locks.request(`psc-save:${JSON.stringify([this.owner,this.latest.project.id])}`,execute)
      : await execute();
    const flight=perform().finally(()=>{this.flight=undefined;});
    this.flight=flight;
    return flight;
  }
  private async readLatest() {
    if(!this.revision)return;
    const file=await projectApi<ProjectFile>("?id="+encodeURIComponent(this.latest.project.id));
    if(this.stopped || file.revision<=this.revision)return;
    file.config=this.validate(file.config);
    if(!this.acknowledged)throw new ProjectRequestError("Не удалось сопоставить версии проекта. Откройте версию из базы или сохраните копию.",409,REVISION_CONFLICT);
    const previous=this.latest;
    const merged=mergeProjectChanges(this.acknowledged,previous,file.config);
    if(merged.conflicts.length)throw new ProjectRequestError("Один и тот же параметр изменён в нескольких окнах. Откройте версию из базы или сохраните свои изменения как копию.",409,REVISION_CONFLICT);
    this.revision=file.revision;this.acknowledged=file.config;
    this.latest=sameProject(merged.config,file.config)?file.config:merged.config;
    this.saved(file);
    if(!sameProject(previous,this.latest))this.changed(this.latest,previous);
    await this.draft().catch(()=>{});
  }
  private async send(save:boolean) {
    this.since=0;
    try {
      if(this.stopped)return false;
      // An ambiguous network result must replay the exact pending operation
      // before reading/rebasing; the server may already have committed it.
      if(!this.pending)await this.readLatest();
      let retries=0;
      while(!this.stopped && !this.blocked && (save && this.dirty || this.pending)) {
        const request=this.pending??={config:this.latest,baseRevision:this.revision,operation:crypto.randomUUID()};
        this.saveFailed=false;void this.draft().catch(()=>{});this.notify("Сохранение…");
        let revision:number;
        try {
          ({revision}=await projectApi<Receipt>("",request));
          if(!Number.isSafeInteger(revision) || revision<1)throw new ProjectRequestError("Хранилище не подтвердило ревизию проекта.",0);
        }
        catch(error) {
          if(!isRevisionConflict(error) || retries++>=3)throw error;
          this.pending=undefined;
          await this.readLatest();
          continue;
        }
        this.revision=revision;this.acknowledged=request.config;this.pending=undefined;
        this.saved({...request.config.project,revision});await this.draft().catch(()=>{});
        this.channel?.postMessage({type:"saved",revision});
        // A replay can acknowledge an older revision than another window has
        // already saved. Re-read before sending any edits made during the PUT.
        try {await this.readLatest();}
        catch(error){if(this.dirty || isRevisionConflict(error))throw error;}
      }
      if(this.stopped || this.blocked)return false;
      if(this.dirty){this.update(this.latest);return true;}
      if(this.recovered)await removeRecoveredDraft(this.recovered).catch(()=>{});
      this.recovered=undefined;
      if(this.forkSource){
        await writeDraft(this.forkSource.key).catch(()=>{});
        if(this.forkSource.recovered)await removeRecoveredDraft(this.forkSource.recovered).catch(()=>{});
        this.forkSource=undefined;
      }
      this.saveFailed=false;this.notify("Сохранено на сервере");
      return true;
    } catch(error) {
      this.blocked=isRevisionConflict(error);
      this.saveFailed=!this.blocked && this.dirty && (this.saveFailed || save || !!this.pending);
      // Retry ambiguous network outcomes with the same operation ID.
      if(error instanceof ProjectRequestError && error.status>=400 && error.status<500 && !this.blocked) this.pending=undefined;
      const local=await this.draft().then(()=>true,()=>false);
      if(!this.stopped && (save || this.dirty || this.blocked))this.notify((local&&this.dirty?"Сохранено только на этом устройстве. ":"")+(error instanceof Error?error.message:"Ошибка сохранения"));
      return false;
    }
  }
}
