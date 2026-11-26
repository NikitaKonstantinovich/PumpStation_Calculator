import test from 'node:test';
import assert from 'node:assert/strict';
import {loadTs} from './load-ts.mjs';
const {collectorRequest,lookupCollector}=await loadTs(new URL('../app/collector-api.ts',import.meta.url));

async function requests(fetcher,run) {
  const fetch=globalThis.fetch,timer=globalThis.setTimeout,delays=[];
  globalThis.fetch=fetcher;
  globalThis.setTimeout=(fn,ms,...args)=>{delays.push(ms);return timer(fn,0,...args);};
  try {await run(delays);} finally {globalThis.fetch=fetch;globalThis.setTimeout=timer;}
}
test('empty proxy 502 and truncated JSON are retried, then the saved collector is returned unchanged',async()=>{
  let calls=0;const saved={id:'existing',price:1234.56,priceUpdatedAt:'2026-11-17T12:00:00Z'};
  await requests(async()=>++calls===1?new Response(null,{status:502}):calls===2?new Response('{"collector":'):Response.json({collector:saved}),async delays=>{
    assert.deepEqual(await lookupCollector('retry-fixture',{dn:125}),{collector:saved});assert.equal(calls,3);assert.deepEqual(delays.filter(ms=>ms>=1000),[1000,2500]);
  });
});
test('a persistent empty response stops after four reads with an actionable message',async()=>{
  let calls=0;await requests(async()=>{calls++;return new Response(null,{status:502});},async()=>{
    await assert.rejects(collectorRequest('/fixture/persistent'),e=>/временно недоступна/.test(e.message)&&!/JSON/.test(e.message));assert.equal(calls,4);
  });
});
test('failed create and refresh requests are never replayed',async()=>{
  let calls=0;await requests(async(_url,init)=>{assert.equal(init.method,'POST');calls++;return new Response(null,{status:502});},async()=>{
    for(const action of ['create','refresh'])await assert.rejects(collectorRequest('/fixture/write',{action}),/временно недоступна/);assert.equal(calls,2);
  });
});
test('authorization and validation errors are not retried and retain useful server messages',async()=>{
  let calls=0;await requests(async()=>{calls++;return Response.json({error:'Требуется вход.'},{status:401});},async()=>{await assert.rejects(collectorRequest('/fixture/auth'),/Требуется вход/);assert.equal(calls,1);});
  await requests(async()=>new Response('<html>Gateway</html>',{status:403}),async()=>{await assert.rejects(collectorRequest('/fixture/forbidden'),/Нет доступа/);});
});
test('network reads recover, but missing lookup payloads never mean collector not found',async()=>{
  let calls=0;await requests(async()=>{if(++calls===1)throw new TypeError('Failed to fetch');return Response.json({collector:null});},async()=>{assert.deepEqual(await lookupCollector('network-fixture',{}),{collector:null});assert.equal(calls,2);});
  await requests(async()=>Response.json({}),async()=>{await assert.rejects(lookupCollector('invalid-fixture',{}),/неполные сведения/);});
});
test('cancelling a pending retry prevents another request',async()=>{
  const original=globalThis.fetch;let calls=0;const controller=new AbortController();
  globalThis.fetch=async()=>{calls++;return new Response(null,{status:503});};
  try {
    const request=collectorRequest('/fixture/abort',undefined,controller.signal),rejected=assert.rejects(request,e=>e.name==='AbortError');
    await new Promise(resolve=>setTimeout(resolve,20));controller.abort();await rejected;assert.equal(calls,1);
  }finally{globalThis.fetch=original;}
});

test('a stalled lookup releases its request and reports the timeout without reporting a missing collector', async t => {
  const deadline = new AbortController();
  t.mock.method(AbortSignal, 'timeout', ms => {
    assert.equal(ms, 15_000);
    return deadline.signal;
  });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', (_url, { signal }) => {
    calls++;
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  const pending = lookupCollector('stalled-fixture', {dn:150}, new AbortController().signal);
  deadline.abort(new DOMException('Timeout', 'TimeoutError'));
  await assert.rejects(pending, /Сервер не ответил за 15 секунд/);
  assert.equal(calls, 1);
});
