import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {copyFile,readFile,realpath} from 'node:fs/promises';
import {basename,dirname,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const metadata=['frame-models.json','frame-stand-models.json','frame-cabinet-models.json','square-cabinet-models.json','smart-cabinet-bodies.json','smart-cabinet-stand-models.json','instrument-mounts.json','tank-models.json','valve-control-mounts.json','reon-valve-models.json','reon-vibration-models.json','dn65-project-fittings.json','stamped-loose-flanges.json','galvanized-insert-flanges.json','onis-mbl-dwg-mounts.json','inline-pump-drawing-models.json','horizontal-pump-drawing-models.json','onis-mh-factory-models.json','onis-mv-cad-models.json','evr-cad-models.json','crv-mounting.json','crv-drawing-models.json'];
const lineValveMetadata=['line-valve-models.json','check-valve-models.json'];
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const sha256=/^[a-f0-9]{64}$/;
const assetName=/^(?:model-[a-f0-9]{64}-v1|stamped-[a-f0-9]{64})\.stl$/;

/** These meshes are referenced directly by assembly code, independently of a
 * project's pinned library manifest. Publish immutable files only; never change
 * a saved project's catalogue version or replace a different existing mesh. */
export function runtimeModelAssets(documents, threadedMounts=[]){
  const assets=new Map();
  function add(name,meshHash){
    if(!assetName.test(name??'')||!sha256.test(meshHash??''))throw new Error('Invalid runtime CAD metadata');
    const prior=assets.get(name);
    if(prior&&prior.meshHash!==meshHash)throw new Error(`Conflicting runtime CAD metadata: ${name}`);
    assets.set(name,{name,meshHash});
  }
  function visit(value){
    if(!value||typeof value!=='object')return;
    if(Object.hasOwn(value,'meshUrl')){
      if(!sha256.test(value.sourceHash??'')
        ||![`/model-assets/model-${value.sourceHash}-v1.stl`,`/model-assets/stamped-${value.sourceHash}.stl`].includes(value.meshUrl))throw new Error('Invalid runtime CAD metadata');
      add(value.meshUrl.slice('/model-assets/'.length),value.meshHash);
    }
    for(const child of Object.values(value))visit(child);
  }
  for(const document of documents)visit(document);
  for(const mount of threadedMounts){
    if(mount.meshHash!==undefined||mount.stlSha256!==undefined){
      // The geometry uses the CAD source hash in the filename. Publication
      // verifies the independent checksum of the converted STL bytes.
      add(`model-${mount.meshHash}-v1.stl`,mount.stlSha256);
    }
    const previous=mount.previousGeometry;
    if(previous)add(`model-${previous.sourceHash}-v1.stl`,previous.stlSha256);
  }
  return [...assets.values()];
}

export async function loadRuntimeModelAssets({includeThreaded=true}={}){
  const read=async name=>JSON.parse(await readFile(resolve(root,'data',name),'utf8'));
  const [documents,threadedMounts,preparedPumps]=await Promise.all([
    Promise.all([...metadata,...lineValveMetadata].map(read)),
    includeThreaded?read('threaded-line-mounts.json'):[],
    read('prepared-pump-cad-models.json'),
  ]);
  const mh = Object.values(preparedPumps.models).filter(pump=>pump.manufacturer==='ONIS' && pump.series==='MH');
  const supplied = await read('pump-catalog/sma-1308.json');
  return runtimeModelAssets([...documents,mh,supplied.profile],threadedMounts);
}

async function runtimeAssetReader(source) {
  const candidates=source?[source]:[resolve(root,'public/model-assets')];
  // Release checkouts in frontend/work share the persistent frontend CAD assets.
  if(!source && basename(dirname(resolve(root)))==='work') candidates.push(resolve(root,'../../public/model-assets'));
  if(!source && process.env.PROJECT_MODEL_LIBRARY) candidates.push(resolve(process.env.PROJECT_MODEL_LIBRARY));
  if(!source && process.env.EQUIPMENT_ROOT) candidates.push(resolve(process.env.EQUIPMENT_ROOT,'Pumps/PreparedForAssembly/meshes'),
    resolve(process.env.EQUIPMENT_ROOT,'../frontend/public/model-assets'));
  const roots=[];
  for(const candidate of candidates){
    try{roots.push(await realpath(candidate));}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
  return async asset=>{
    for(const sourceRoot of roots){
      let input;
      try{input=await realpath(resolve(sourceRoot,asset.name));}
      catch(error){if(error.code==='ENOENT')continue;throw error;}
      if(dirname(input)!==sourceRoot)throw new Error(`Runtime CAD source escapes its directory: ${asset.name}`);
      if(hash(await readFile(input))!==asset.meshHash)throw new Error(`Runtime CAD source checksum mismatch: ${asset.name}`);
      return input;
    }
    throw new Error(`Missing runtime CAD source: ${asset.name}`);
  };
}

export async function verifyRuntimeModelAssets(assets){
  const readAsset=await runtimeAssetReader();
  for(const asset of assets)await readAsset(asset);
}

export async function syncRuntimeModelAssets({library,source,documents,assets}={}){
  if(typeof library!=='string'||!library)throw new Error('PROJECT_MODEL_LIBRARY is required');
  const targetRoot=await realpath(library);
  const publication=assets??(documents?runtimeModelAssets(documents):await loadRuntimeModelAssets());
  if(!Array.isArray(publication)||publication.some(asset=>!asset||!assetName.test(asset.name??'')||!sha256.test(asset.meshHash??'')))throw new Error('Invalid runtime CAD manifest');
  const readAsset=await runtimeAssetReader(source);
  let copied=0;
  for(const asset of publication){
    const input=await readAsset(asset);
    const target=resolve(targetRoot,asset.name);
    try{
      await realpath(target).then(path=>{if(dirname(path)!==targetRoot)throw new Error('Runtime CAD target escapes its directory');});
    }catch(error){
      if(error.code!=='ENOENT')throw error;
      try{await copyFile(input,target,constants.COPYFILE_EXCL);copied++;}
      catch(copyError){if(copyError.code!=='EEXIST')throw copyError;}
    }
    if(hash(await readFile(target))!==asset.meshHash)throw new Error(`Existing runtime CAD checksum mismatch: ${asset.name}`);
  }
  return {checked:publication.length,copied};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  console.log(await syncRuntimeModelAssets({library:process.env.PROJECT_MODEL_LIBRARY}));
}
