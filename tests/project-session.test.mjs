import assert from 'node:assert/strict';
import test from 'node:test';
import {loadTs} from './load-ts.mjs';

const {ProjectSession,ProjectRequestError,projectApi}=await loadTs(new URL('../app/project-session.ts',import.meta.url));
const {mergeProjectChanges,sameProject}=await loadTs(new URL('../app/project-merge.ts',import.meta.url));
const {noteCameraMotion}=await loadTs(new URL('../app/project-autosave.ts',import.meta.url));
const base=()=>({schemaVersion:1,project:{id:'station',name:'Станция',createdAt:'2026-11-05',updatedAt:'2026-11-05'},entities:{input:{flow:10,head:20,enabled:false},model:{zoom:1},spec:{items:[{name:'Насос',quantity:2}]}},workspace:{zoom:100,windows:[{id:'input',x:0}]}});
const edit=(config,change)=>{const next=structuredClone(config);change(next);return next;};

// IndexedDB writes are exercised through the session; the transactional adapter
// is intentionally small because these tests concern version coordination.
const drafts=new Map();
let draftDatabase;
globalThis.indexedDB={open(){const request={};queueMicrotask(()=>{request.result=draftDatabase={close(){},transaction(){const tx={objectStore(){return {put(row){drafts.set(row.key,structuredClone(row));},delete(key){drafts.delete(key);},get(key){const req={};queueMicrotask(()=>{req.result=drafts.get(key);req.onsuccess?.();});return req;}};}};setTimeout(()=>tx.oncomplete?.(),0);return tx;}};request.onsuccess?.();});return request;}};

function server(t,initial=base()) {
  const previous=globalThis.fetch;
  let config=structuredClone(initial),revision=1;
  const receipts=new Map(),writes=[],sessions=[];
  const api={loseResponse:false,hold:null,rejectWrite:null,rejectRefreshAfterSave:false,reads:0,
    get config(){return config;},get revision(){return revision;},writes,
    remote(change){config=edit(config,change);revision++;},
    session(onChange=()=>{}){const messages=[];const session=new ProjectSession('owner',structuredClone(initial),1,m=>messages.push(m),()=>{},onChange);sessions.push(session);return {session,messages};},
  };
  globalThis.fetch=async(url,options)=>{
    assert.match(String(url),/^\/api\/projects/);
    if(options.method==='GET'){
      api.reads++;
      if(api.rejectRefreshAfterSave && writes.length)return Response.json({error:'Ошибка чтения'},{status:503});
      return Response.json({...config.project,config,revision});
    }
    const request=JSON.parse(options.body);writes.push(request);
    if(api.hold){const hold=api.hold;api.hold=null;await hold;}
    if(api.rejectWrite)return Response.json(api.rejectWrite,{status:409});
    const receipt=receipts.get(request.operation);
    if(receipt){assert.deepEqual(request,receipt.request,'retries must preserve the exact pending request');return Response.json({revision:receipt.revision});}
    if(request.baseRevision!==revision)return Response.json({error:'Проект изменён в другой вкладке',code:'project_revision_conflict'},{status:409});
    config=structuredClone(request.config);revision++;
    receipts.set(request.operation,{request,revision});
    if(api.loseResponse){api.loseResponse=false;throw new TypeError('Connection lost after commit');}
    return Response.json({revision});
  };
  t.after(()=>{sessions.forEach(session=>session.dispose());globalThis.fetch=previous;});
  return api;
}

test('JSONB key order, absent optional values and timestamps do not create false changes',()=>{
  const config=base();
  const remote=JSON.parse(JSON.stringify(config),(key,value)=>value&&!Array.isArray(value)&&typeof value==='object'?Object.fromEntries(Object.entries(value).reverse()):value);
  remote.project.updatedAt='2026-11-06';remote.entities.input.optional=undefined;
  assert.equal(sameProject(config,remote),true);
  remote.entities.input.flow=0;assert.equal(sameProject(config,remote),false);
  assert.equal(sameProject(config,edit(config,c=>{c.entities.input.enabled=null;})),false);
});

test('independent fields merge, overlapping values and reordered arrays remain conflicts',()=>{
  const original=base(),local=edit(original,c=>{c.entities.input.flow=0;}),remote=edit(original,c=>{c.entities.input.head=25;});
  const merged=mergeProjectChanges(original,local,remote);
  assert.deepEqual(merged.conflicts,[]);assert.equal(merged.config.entities.input.flow,0);assert.equal(merged.config.entities.input.head,25);
  assert.deepEqual(mergeProjectChanges(original,local,edit(original,c=>{c.entities.input.flow=30;})).conflicts,['entities.input.flow']);
  const a=edit(original,c=>{c.entities.spec.items[0].quantity=3;}),b=edit(original,c=>{c.entities.spec.items.push({name:'Клапан',quantity:1});});
  assert.deepEqual(mergeProjectChanges(original,a,b).conflicts,['entities.spec.items']);
});

test('loading an unchanged saved project does not write a new version',async t=>{
  const api=server(t),{session}=api.session();
  session.update(structuredClone(session.latest));
  assert.equal(session.dirty,false);assert.equal(await session.flush(),true);assert.equal(api.writes.length,0);
});

test('autosave waits for a pause in camera motion, up to the existing save deadline',t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const api=server(t);
  const first=api.session().session;
  const flush=t.mock.method(first,'flush',()=>Promise.resolve(true));
  first.update(edit(first.latest,c=>{c.entities.input.flow=25;}));
  t.mock.timers.tick(2900);
  noteCameraMotion();
  t.mock.timers.tick(100);
  assert.equal(flush.mock.callCount(),0);
  t.mock.timers.tick(200);
  assert.equal(flush.mock.callCount(),1);

  const second=api.session().session;
  const capped=t.mock.method(second,'flush',()=>Promise.resolve(true));
  second.update(edit(second.latest,c=>{c.entities.input.flow=35;}));
  for(let i=0;i<149;i++) {
    noteCameraMotion();
    t.mock.timers.tick(200);
  }
  assert.equal(capped.mock.callCount(),0);
  noteCameraMotion();
  t.mock.timers.tick(200);
  assert.equal(capped.mock.callCount(),1);
});

test('main and detached windows save independent edits concurrently without losing either',async t=>{
  const api=server(t),a=api.session().session,b=api.session().session;
  a.update(edit(a.latest,c=>{c.entities.input.flow=30;}));
  b.update(edit(b.latest,c=>{c.entities.input.head=50;}));
  assert.deepEqual(await Promise.all([a.flush(),b.flush()]),[true,true]);
  await Promise.all([a.refresh(),b.refresh()]);
  assert.equal(api.config.entities.input.flow,30);assert.equal(api.config.entities.input.head,50);
  assert.equal(a.blocked,false);assert.equal(b.blocked,false);
  assert.deepEqual(a.latest,api.config);assert.deepEqual(b.latest,api.config);
  assert.equal(a.revision,api.revision);assert.equal(b.revision,api.revision);
});

test('receiving a newer saved version preserves local changes in other fields',async t=>{
  const api=server(t),changes=[],{session}=api.session(config=>changes.push(config));
  session.update(edit(session.latest,c=>{c.entities.model.zoom=2;}));
  api.remote(c=>{c.entities.input.head=40;});
  assert.equal(await session.refresh(),true);
  assert.equal(session.latest.entities.input.head,40);assert.equal(session.latest.entities.model.zoom,2);
  assert.equal(changes.length,1);assert.equal(session.dirty,true);
  assert.equal(await session.flush(),true);assert.equal(session.dirty,false);
  assert.equal(api.config.entities.model.zoom,2);
});

test('simultaneous edits of the same value are not silently overwritten',async t=>{
  const api=server(t),a=api.session().session,{session:b,messages}=api.session();
  a.update(edit(a.latest,c=>{c.entities.input.flow=30;}));b.update(edit(b.latest,c=>{c.entities.input.flow=40;}));
  assert.equal(await a.flush(),true);assert.equal(await b.flush(),false);
  assert.equal(b.blocked,true);assert.equal(b.latest.entities.input.flow,40);assert.equal(api.config.entities.input.flow,30);
  assert.match(messages.at(-1),/Один и тот же параметр/);
  assert.ok([...drafts.values()].some(d=>d.config.entities.input.flow===40));
});

test('validation and operation conflicts preserve the local draft without freezing future saves',async t=>{
  const api=server(t),{session,messages}=api.session();
  for(const error of [{error:'Обновите сведения о коллекторе'}, {error:'ID операции уже использован',code:'project_operation_conflict'}]){
    api.rejectWrite=error;
    session.update(edit(session.latest,c=>{c.entities.input.flow+=5;}));
    const writes=api.writes.length;
    assert.equal(await session.flush(),false);
    assert.equal(api.writes.length,writes+1);
    assert.equal(session.pending,undefined);
    assert.equal(session.blocked,false);
    assert.equal(session.dirty,true);
    assert.equal(session.saveFailed,true);
    assert.ok(messages.at(-1).includes(error.error));
  }
  api.rejectWrite=null;
  assert.equal(await session.flush(),true);
  assert.equal(api.config.entities.input.flow,20);
  assert.equal(session.saveFailed,false);
});

test('reopening a draft replays its pending write on the saved base and refuses to overwrite a newer revision',async t=>{
  const api=server(t);
  const config=edit(api.config,c=>{c.entities.input.flow=32;}),draft={key:'reopened-draft',owner:'owner',project:config.project.id,config,baseRevision:1,time:10,
    pending:{config,baseRevision:1,operation:crypto.randomUUID()}};
  drafts.set(draft.key,structuredClone(draft));
  const first=api.session().session;
  assert.equal(first.recover(draft),true);
  assert.equal(await first.flush(),true);
  assert.deepEqual(api.writes[0],draft.pending);
  assert.equal(drafts.has(draft.key),false);

  const newer=new ProjectSession('owner',api.config,api.revision,()=>{},()=>{});
  t.after(()=>newer.dispose());
  assert.equal(newer.recover({...draft,config:edit(config,c=>{c.entities.input.flow=40;})}),true);
  assert.equal(newer.blocked,true);
  assert.equal(newer.revision,api.revision);
  assert.equal(newer.latest.entities.input.flow,40);
  assert.equal(await newer.flush(),false);
  await new Promise(resolve=>setImmediate(resolve));
  const repeated=[...drafts.values()].find(item=>item.config.entities.input.flow===40 && item.baseRevision===api.revision);
  assert.equal(repeated.conflicted,true);
  const reopened=new ProjectSession('owner',api.config,api.revision,()=>{},()=>{});
  t.after(()=>reopened.dispose());
  assert.equal(reopened.recover(repeated),true);
  assert.equal(await reopened.flush(),false);
  assert.equal(api.config.entities.input.flow,32);
  assert.equal(api.writes.length,1);
});

test('non-JSON proxy errors preserve their HTTP status and malformed success is not an acknowledgement',async t=>{
  const fetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=fetch;});
  globalThis.fetch=async()=>new Response('<h1>Bad Gateway</h1>',{status:502});
  await assert.rejects(projectApi(),error=>error instanceof ProjectRequestError && error.status===502 && /HTTP 502/.test(error.message));
  globalThis.fetch=async()=>new Response('unexpected');
  await assert.rejects(projectApi(),error=>error instanceof ProjectRequestError && error.status===0);
});

test('a failed refresh after the save receipt does not report the project as unsaved',async t=>{
  const api=server(t),{session,messages}=api.session();
  api.rejectRefreshAfterSave=true;
  session.update(edit(session.latest,c=>{c.entities.input.flow=28;}));
  assert.equal(await session.flush(),true);
  assert.equal(api.config.entities.input.flow,28);
  assert.equal(session.dirty,false);
  assert.equal(session.saveFailed,false);
  assert.equal(messages.at(-1),'Сохранено на сервере');
});

test('a lost save response replays its operation before merging a newer server version',async t=>{
  const api=server(t),{session}=api.session();
  session.update(edit(session.latest,c=>{c.entities.input.flow=30;}));api.loseResponse=true;
  assert.equal(await session.flush(),false);
  const pending=structuredClone(session.pending);
  api.remote(c=>{c.entities.input.head=45;});
  session.update(edit(session.latest,c=>{c.entities.model.zoom=2;}));
  assert.equal(await session.flush(),true);
  assert.deepEqual(api.writes[1],pending);
  assert.equal(api.config.entities.input.flow,30);assert.equal(api.config.entities.input.head,45);assert.equal(api.config.entities.model.zoom,2);
  assert.equal(session.pending,undefined);assert.equal(session.dirty,false);
});

test('edits made during an in-flight save are saved before flush completes',async t=>{
  const api=server(t),{session}=api.session();let release;
  api.hold=new Promise(resolve=>{release=resolve;});
  session.update(edit(session.latest,c=>{c.entities.input.flow=30;}));
  const saving=session.flush();
  while(!api.writes.length)await new Promise(resolve=>setTimeout(resolve,1));
  session.update(edit(session.latest,c=>{c.entities.input.head=45;}));release();
  assert.equal(await saving,true);assert.equal(api.config.entities.input.head,45);assert.equal(session.dirty,false);
});

test('broadcast saves update a second window and dispose disconnects it',async t=>{
  const oldWindow=globalThis.window,oldDocument=globalThis.document;
  globalThis.window=new EventTarget();globalThis.document=Object.assign(new EventTarget(),{visibilityState:'visible'});
  const api=server(t),a=api.session().session,b=api.session().session;
  t.after(()=>{globalThis.window=oldWindow;globalThis.document=oldDocument;});
  a.connect();b.connect();
  a.update(edit(a.latest,c=>{c.entities.input.flow=35;}));assert.equal(await a.flush(),true);
  for(let n=0;n<100&&b.revision!==api.revision;n++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(b.latest.entities.input.flow,35);assert.equal(b.dirty,false);
  b.dispose();const revision=b.revision;
  a.update(edit(a.latest,c=>{c.entities.input.flow=36;}));await a.flush();
  assert.equal(b.revision,revision);
});

test('an IndexedDB blocked event does not hold up an acknowledged server save',async t=>{
  const database=globalThis.indexedDB,api=server(t),{session,messages}=api.session();
  draftDatabase.onversionchange();
  t.after(()=>{globalThis.indexedDB=database;});
  globalThis.indexedDB={open(){
    const request={};
    queueMicrotask(()=>request.onblocked?.());
    return request;
  }};
  session.update(edit(session.latest,config=>{config.entities.input.flow=33;}));
  assert.equal(await session.flush(),true);
  assert.equal(api.config.entities.input.flow,33);
  assert.equal(messages.at(-1),'Сохранено на сервере');
});
