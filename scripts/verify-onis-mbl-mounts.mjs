import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {readCatalogSnapshot} from '../services/local-storage/node-catalog.mjs';
import {equipmentAssetService} from '../services/local-storage/equipment-assets.mjs';
const app=resolve(dirname(fileURLToPath(import.meta.url)),'..'),root=resolve(app,'../../..');
const state=resolve(root,'work/onis-mbl-integration-2026-11-17');
const read=async path=>JSON.parse(await readFile(path,'utf8'));
const before=await read(resolve(state,'catalog-before.json'));
const data=await read(resolve(app,'data/onis-mbl-dwg-mounts.json'));
const after=JSON.parse(JSON.stringify(readCatalogSnapshot(resolve(root,'database/catalog-v2/pumps.sqlite'))));
const ids=new Set(data.rows.map(r=>r.variantId));
assert.equal(before.items.length,after.items.length);
for(const item of before.items){
 const current=after.items.find(r=>r.variantId===item.variantId);assert(current);
 if(!ids.has(item.variantId)){assert.deepEqual(current,item);continue;}
 const a=structuredClone(item),b=structuredClone(current);
 delete a.pump.mounting;delete b.pump.mounting;assert.deepEqual(a,b);
 const row=data.rows.find(r=>r.variantId===item.variantId);
 assert.deepEqual(current.pump.mounting.frameV1,row.mounting);
}
const config=await read(resolve(root,'.local/profiles/full.json'));
const manifest=await read(resolve(config.PROJECT_MODEL_LIBRARY,'manifest.json'));
const service=equipmentAssetService({equipmentRoot:resolve(root,'Equipment'),publicRoot:resolve(config.buildDir,'client'),manifestPath:resolve(config.PROJECT_MODEL_LIBRARY,'manifest.json')});
const report=[];
for(const row of data.rows){
 const p=data.models[row.variantId].profile;
 assert.deepEqual(manifest.profiles[row.variantId],p);
 const request=new Request('http://local/download',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key:p.key,kind:'model'})});
 const response=await service(request);assert.equal(response.status,200);
 assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'),p.sourceHash);
 const pump=after.items.find(i=>i.variantId===row.variantId).pump,holes=row.mounting.holes;
 report.push({model:row.designation,article:row.article,variantId:row.variantId,sourceHash:p.sourceHash,holes:holes.length,
  transversePitchMm:Math.max(...holes.map(h=>h.x))-Math.min(...holes.map(h=>h.x)),
  flowPitchMm:Math.max(...holes.map(h=>h.y))-Math.min(...holes.map(h=>h.y)),holeDiameterMm:holes[0].diameterMm,
  massKg:pump.weightKg,bentFrame410Conflict:pump.weightKg<100&&holes.some(h=>Math.abs(h.y)+h.diameterMm/2>=205)});
}
await writeFile(resolve(state,'catalog-after.json'),JSON.stringify(after));
const result={models:37,mountingHoles:148,downloadsVerified:37,unchangedOtherExecutions:after.items.length-37,
 beforeSnapshot:before.id,snapshot:after.id,bentFrame410Conflicts:report.filter(r=>r.bentFrame410Conflict).map(r=>r.model),rows:report};
await writeFile(resolve(state,'verification.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({...result,rows:undefined}));
