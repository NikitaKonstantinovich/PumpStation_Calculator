import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFile,mkdir,mkdtemp,readFile,readdir,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const run=promisify(execFile);
const root=fileURLToPath(new URL('../',import.meta.url));

test('the standalone CAD package contains the galvanized catalogue and every verified STEP',async t=>{
  const tempRoot=await realpath(tmpdir());
  const temp=await mkdtemp(join(tempRoot,'psc-cad-package-'));
  t.after(async()=>{
    assert.equal(dirname(await realpath(temp)),tempRoot);
    await rm(temp,{recursive:true,force:true});
  });
  const checkout=join(temp,'checkout'),installed=join(temp,'installation'),script='scripts/package-cad-export.mjs';
  const write=async (file,bytes)=>{
    await mkdir(dirname(file),{recursive:true});
    await writeFile(file,bytes);
  };
  await mkdir(join(checkout,'scripts'),{recursive:true});
  await copyFile(join(root,script),join(checkout,script));
  // Only the packager runs here. Unrelated catalogues and the Windows runner can be empty fixtures.
  for(const file of await readdir(join(root,'data'))){
    if(file.endsWith('.json'))await write(join(checkout,'data',file),'{}');
  }
  const worker=join(checkout,'services/solidworks-export');
  for(const file of ['server.py','prepare.py','runner/bin/Release/net9.0-windows/SolidWorksExport.exe'])await write(join(worker,file),'');
  await mkdir(join(worker,'acceptance'));
  const parts=[25,65].map(dn=>({source:'galvanized-flange-models/pfsor-dn'+dn+'.step',
    sourceHash:createHash('sha256').update('STEP '+dn).digest('hex')}));
  const index='galvanized-insert-flanges.json';
  await write(join(checkout,'data',index),JSON.stringify({parts}));
  await write(join(checkout,'data',parts[0].source),'STEP 25');
  const installedStep=join(installed,'frontend/data',parts[1].source);
  await write(installedStep,'STEP 65');
  const pack=dest=>run(process.execPath,[join(checkout,script),join(temp,dest)],{env:{...process.env,CAD_EXPORT_ROOT:installed}});
  await pack('release');
  const data=join(temp,'release/cad-service/data');
  assert.deepEqual(JSON.parse(await readFile(join(data,index),'utf8')).parts,parts);
  for(const p of parts)assert.equal(createHash('sha256').update(await readFile(join(data,p.source))).digest('hex'),p.sourceHash);

  await writeFile(installedStep,'different revision');
  await assert.rejects(pack('stale'),/checksum mismatch/);
  await rm(installedStep);
  await assert.rejects(pack('missing'),/ENOENT/);
  for(const dest of ['stale','missing'])await assert.rejects(readdir(join(temp,dest,'cad-service')),{code:'ENOENT'});
});
