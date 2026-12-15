import {createHash} from 'node:crypto';
import {access,cp,mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const destination=process.argv[2]&&resolve(process.argv[2]);
if(!destination||process.argv.length!==3)throw Error('Usage: node scripts/package-cad-export.mjs <new-release-directory>');
const service=resolve(destination,'cad-service'),runner=resolve(destination,'cad-runner');
for(const path of [service,runner]){
  let exists=false;try{await access(path);exists=true;}catch(error){if(error.code!=="ENOENT")throw error;}
  if(exists)throw Error('CAD release destination already exists: '+path);
}
const compiled=resolve(root,'services/solidworks-export/runner/bin/Release/net9.0-windows');
await access(resolve(compiled,'SolidWorksExport.exe'));
const catalogs=['stamped-loose-flanges.json','solidworks-parts.json','solidworks-gaskets.json','flange-dimensions.json',
  'prepared-pump-cad-models.json','onis-mh-factory-models.json','onis-mv-cad-models.json','evr-cad-models.json','crv-mounting.json','crv-drawing-models.json',
  'instrument-mounts.json','tank-models.json','tank-channel-models.json','valve-control-mounts.json','line-valve-models.json','check-valve-models.json',
  'line-gasket-models.json','collar-cad-models.json','frame-cabinet-models.json','square-cabinet-models.json','smart-cabinet-bodies.json','smart-cabinet-stand-models.json','frame-support-models.json',
  'threaded-line-mounts.json','threaded-line-layouts.json','reon-valve-models.json',
  'sensor-nipple-reference.json','collector-instrument-dimensions.json'];
for(const name of catalogs)await access(resolve(root,'data',name));

// These finished STEP models are distributed locally and are not part of a Git checkout.
// Keep the exact catalogue and the bytes checked against it together in the CAD release.
const flangeCatalogName='galvanized-insert-flanges.json';
const flangeCatalog=await readFile(resolve(root,'data',flangeCatalogName));
const {parts}=JSON.parse(flangeCatalog);
if(!Array.isArray(parts)||!parts.length)throw Error('Empty galvanized flange catalogue');
const flangeFiles=new Map();
for(const {source,sourceHash} of parts){
  if(!/^galvanized-flange-models\/[\w-]+\.step$/.test(source))throw Error('Invalid galvanized flange STEP path: '+source);
  let bytes;
  try{bytes=await readFile(resolve(root,'data',source));}
  catch(error){
    if(error.code!=='ENOENT'||!process.env.CAD_EXPORT_ROOT)throw error;
    bytes=await readFile(resolve(process.env.CAD_EXPORT_ROOT,'frontend','data',source));
  }
  if(createHash('sha256').update(bytes).digest('hex')!==sourceHash)throw Error('Galvanized flange STEP checksum mismatch: '+source);
  flangeFiles.set(source,bytes);
}

await mkdir(resolve(service,'data','galvanized-flange-models'),{recursive:true});
for(const name of ['server.py','prepare.py'])await cp(resolve(root,'services/solidworks-export',name),resolve(service,name));
for(const name of catalogs)await cp(resolve(root,'data',name),resolve(service,'data',name));
await writeFile(resolve(service,'data',flangeCatalogName),flangeCatalog);
for(const [name,bytes] of flangeFiles)await writeFile(resolve(service,'data',name),bytes);
await cp(resolve(root,'services/solidworks-export/acceptance'),resolve(service,'acceptance'),{recursive:true});
await cp(compiled,runner,{recursive:true});
console.log('CAD service, runner and matching catalogues packaged: '+destination);
