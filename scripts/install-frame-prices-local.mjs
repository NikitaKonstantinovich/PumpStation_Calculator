// Targeted transactional import with an SQLite online backup. Immutable historical
// catalogue versions, algorithms and project pins are deliberately preserved.
import {DatabaseSync} from 'node:sqlite';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {loadTs} from '../tests/load-ts.mjs';
const [databasePath,outputPath]=process.argv.slice(2);
if(!databasePath||!outputPath)throw Error('Usage: install-frame-prices-local.mjs <existing sqlite> <backup directory>');
const out=resolve(outputPath);await mkdir(out,{recursive:true});
if(!existsSync(resolve(databasePath)))throw Error('Database does not exist');
const sql=new DatabaseSync(resolve(databasePath));
sql.exec('PRAGMA busy_timeout=5000');
const originalBackup=join(out,'before-frame-prices.sqlite');
const backupPath=existsSync(originalBackup)?join(out,`before-frame-prices-${Date.now()}.sqlite`):originalBackup;
const saved=spawnSync('python',['-c','import sqlite3,sys,pathlib; src=sqlite3.connect(pathlib.Path(sys.argv[1]).as_uri()+"?mode=ro",uri=True); dst=sqlite3.connect(sys.argv[2]); src.backup(dst); dst.close(); src.close()',resolve(databasePath),backupPath],{encoding:'utf8',windowsHide:true});
if(saved.status!==0)throw Error('Backup failed: '+saved.stderr);
class Statement {
 constructor(query,params=[]){this.query=query;this.params=params;}
 bind(...args){return new Statement(this.query,args);}
 async first(){return sql.prepare(this.query).get(...this.params)??null;}
 async all(){return {success:true,results:sql.prepare(this.query).all(...this.params)};}
 async run(){return {success:true,meta:{changes:sql.prepare(this.query).run(...this.params).changes}};}
}
globalThis.__frameMigrationDb={prepare:query=>new Statement(query),async batch(statements){sql.exec('BEGIN IMMEDIATE');try{const rows=[];for(const st of statements)rows.push(await st.run());sql.exec('COMMIT');return rows;}catch(e){sql.exec('ROLLBACK');throw e;}}};
try{
 const app=new URL('../app/',import.meta.url);
 const catalog=await loadTs(new URL('frame-calculation/catalog-store-server.ts',app),{[new URL('auth-server.ts',app).href]:'export const db=()=>globalThis.__frameMigrationDb;'});
 const before=await catalog.readFrameCatalog();
 await writeFile(join(out,'frame-catalog-before.json'),JSON.stringify(before,null,2));
 const completion=JSON.parse(await readFile(new URL('../data/frame-price-completion.json',import.meta.url),'utf8'));
 const {withFramePrices}=await loadTs(new URL('frame-calculation/catalog-prices.ts',app));
 for(const update of completion.updates){
  const item=before.items.find(i=>i.id===update.id);
  if(!item||item.family!==update.family||item.catalogId!==update.catalogId)throw Error('Catalogue identity changed: '+update.id);
 }
 const items=withFramePrices(before.items,false);
 for(const item of completion.items){
  const prior=items.find(i=>i.id===item.id);
  if(prior&&JSON.stringify(prior)!==JSON.stringify(item))throw Error('Existing spring washer differs: '+item.id);
  if(!prior)items.push(item);
 }
 const published=await catalog.publishFrameCatalog(items,before.revision,'Цены опор и крепежа из Excel и каталогов поставщиков · 17.11.2026');
 await writeFile(join(out,'frame-catalog-after.json'),JSON.stringify(published,null,2));
 console.log(JSON.stringify({backup:backupPath,previous:before.version,version:published.version,revision:published.revision,added:published.items.length-before.items.length,priced:published.items.filter(i=>before.items.find(b=>b.id===i.id&&b.prices.length===0)&&i.prices.length).map(i=>i.id)}));
}finally{delete globalThis.__frameMigrationDb;sql.close();}
