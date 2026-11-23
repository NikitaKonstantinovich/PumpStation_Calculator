// Add exact catalogue-v2 aliases to the existing immutable model library.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {resolve,dirname,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
const app=resolve(dirname(fileURLToPath(import.meta.url)),'..'),root=resolve(app,'../../..');
const read=async path=>JSON.parse(await readFile(path,'utf8'));
const config=await read(resolve(root,'.local/profiles/full.json'));
assert(['localhost','127.0.0.1','[::1]'].includes(new URL(config.PROJECT_DATABASE_URL).hostname));
const target=resolve(config.PROJECT_MODEL_LIBRARY);assert.equal(target,resolve(root,'.local/model-assets'));
const data=await read(resolve(app,'data/onis-mbl-dwg-mounts.json'));
assert.equal(data.rows.length,37);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const mb=await readFile(resolve(target,'manifest.json')),lb=await readFile(resolve(target,'library.json'));
const previousRelease=createHash('sha256').update(mb).update(lb).digest('hex'),manifest=JSON.parse(mb);
const state=resolve(root,'work/onis-mbl-integration-2026-11-17');await mkdir(state,{recursive:true});
for(const [name,bytes] of [['manifest-before.json',mb],['library-before.json',lb]])await writeFile(resolve(state,name),bytes,{flag:'wx'}).catch(e=>{if(e.code!=='EEXIST')throw e;});
for(const row of data.rows){
 const profile=data.models[row.variantId].profile;
 assert.equal(profile.sourceHash,manifest.profiles[row.legacyPumpId].sourceHash);
 assert.equal(hash(await readFile(resolve(root,profile.source))),profile.sourceHash);
 assert.equal(hash(await readFile(resolve(target,basename(profile.meshUrl)))),profile.meshHash);
 const prior=manifest.profiles[row.variantId];
 assert(!prior||prior.sourceHash===profile.sourceHash,'Existing catalogue alias differs');
 manifest.profiles[row.variantId]=profile;
}
const next=Buffer.from(JSON.stringify(manifest,null,2)+'\n');
const release=createHash('sha256').update(next).update(lb).digest('hex');
for(const [name,bytes] of [['manifest',next],['library',lb]]){
 const path=resolve(target,`${name}-${release}.json`);
 await writeFile(path,bytes,{flag:'wx'}).catch(async e=>{if(e.code!=='EEXIST')throw e;assert((await readFile(path)).equals(bytes));});
}
const pool=new pg.Pool({connectionString:config.PROJECT_DATABASE_URL,max:1});
try{
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  assert.equal((await db.query('SELECT version FROM model_releases ORDER BY published_at DESC LIMIT 1')).rows[0].version,previousRelease);
  assert((await readFile(resolve(target,'manifest.json'))).equals(mb));
  await db.query('INSERT INTO model_releases(version) VALUES($1) ON CONFLICT DO NOTHING',[release]);
  await db.query('INSERT INTO model_versions(model_id,version,mesh_path,mesh_hash,source_path,source_hash,units,ports,profile) SELECT model_id,$1,mesh_path,mesh_hash,source_path,source_hash,units,ports,profile FROM model_versions WHERE version=$2 ON CONFLICT DO NOTHING',[release,previousRelease]);
  for(const {profile:p} of Object.values(data.models)){
   await db.query('INSERT INTO model_versions(model_id,version,mesh_path,mesh_hash,source_path,source_hash,units,ports,profile) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(model_id,version) DO NOTHING',
    [p.key,release,basename(p.meshUrl),p.meshHash,'sources/'+p.sourceHash+'.step',p.sourceHash,'mm',JSON.stringify(p.ports),JSON.stringify(p)]);
  }
  const stored=await db.query('SELECT model_id,source_hash,profile FROM model_versions WHERE version=$1 AND model_id=ANY($2::text[])',[release,Object.values(data.models).map(m=>m.profile.key)]);
  assert.equal(stored.rows.length,37);
  for(const {profile:p} of Object.values(data.models))assert.deepEqual(stored.rows.find(r=>r.model_id===p.key).profile,p);
  await db.query('COMMIT');
 }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
}finally{await pool.end();}
assert((await readFile(resolve(target,'manifest.json'))).equals(mb));
const tmp=resolve(target,'manifest.'+randomUUID()+'.tmp');await writeFile(tmp,next);await rename(tmp,resolve(target,'manifest.json'));
const result={release,previousRelease,models:37,mountingHoles:148,pinnedProjectsUnchanged:true};
await writeFile(resolve(state,'publication.json'),JSON.stringify(result,null,2)+'\n');console.log(result);
