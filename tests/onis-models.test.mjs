import { readLocalCad } from "./local-cad-assets.mjs";
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

const root = new URL('../', import.meta.url);
const json = async path => JSON.parse(await readFile(new URL(path, root), 'utf8'));
const [report, registry, manifest, pumps] = await Promise.all([
  'data/onis-model-import.json', 'data/onis-model-registry.json',
  'public/model-assets/manifest.json', 'public/pumps.json',
].map(json));
const { parseModelLibrary, filterLibrary, addLibraryModel } = await loadTs(new URL('app/model-editor/library.ts', root));
const { resolvePumpLayout } = await loadTs(new URL('app/model-editor/pump-spatial.ts', root));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const localCad = { skip: process.env.PSC_TEST_CAD_FILES !== '1' };

test('all imported ONIS originals remain accounted for; unsupported DWG never masquerades as STEP', () => {
  assert.equal(report.files.length, 258);
  assert.equal(report.files.filter(r=>r.format==='.dwg').length, 23);
  assert.equal(report.files.filter(r=>r.status==='ready').length, 235);
  for (const row of report.files) {
    if (row.format==='.dwg') {
      assert.equal(row.status, 'unsupported');
      assert.equal(row.meshUrl, undefined);
    }
  }
});

test('local original files match the archived hashes', localCad, async () => {
  for (const row of report.files) {
    const original = await readLocalCad(row.archivedSource);
    assert.equal(sha(original), row.originalHash ?? row.sourceHash, row.name);
  }
});

test('every ready mesh has a matching source, bounds and valid binary STL; library search finds MV and MH', localCad, async () => {
  const library = JSON.parse(await readLocalCad('public/model-assets/library.json','utf8'));
  const parsed = parseModelLibrary(library);
  for (const row of report.files.filter(r=>r.status==='ready')) {
    const source = await readLocalCad(row.source);
    const mesh = await readLocalCad('public'+row.meshUrl);
    assert.equal(sha(source), row.sourceHash, row.name);
    assert.equal(sha(mesh), row.meshHash, row.name);
    assert.ok(mesh.readUInt32LE(80)>0);
    assert.equal(mesh.length, 84+50*mesh.readUInt32LE(80));
    assert.ok(row.preservation.originalGeometryDefinitionsPreserved);
    assert.ok(row.bounds.every(Number.isFinite));
    assert.ok(parsed.models.some(m=>m.id===row.sourceHash&&m.status==='ready'));
  }
  for (const query of ['ONIS MV1-10', 'ONIS MH 1-3']) {
    assert.ok(filterLibrary(parsed.models, query, 'Насосы', 'ready').length, query);
  }
});

const mvFlow = await json('data/onis-flow-reviews.json');
test('only independently reviewed MV solids acquire flow roles, including profiles in pinned manifests', () => {
  assert.equal(registry.models.length, 208);
  for (const profile of registry.models) {
    const pump = pumps.find(p=>p.id===profile.pumpId);
    assert.equal(pump.manufacturer, 'ONIS');
    assert.ok(['MV','MH'].includes(pump.series));
    assert.equal(manifest.profiles[pump.id].sourceHash, profile.sourceHash);
    const spatial = resolvePumpLayout(pump, manifest.profiles[pump.id]);
    assert.equal(spatial.info.envelope, 'cad');
    assert.deepEqual(spatial.bounds, profile.bounds);
    assert.equal(spatial.info.schematic, undefined);
    assert.equal(profile.ports[0].point.every(n=>n===0), true);
    if (pump.series==='MH') assert.deepEqual(spatial.ports.find(p=>p.id==='outlet').axis,[0,0,1]);
    else if (mvFlow[profile.sourceHash]) {
      const row=mvFlow[profile.sourceHash];
      assert.equal(row.pumpId,pump.id);
      assert.equal(row.arrows.length,2);
      assert.deepEqual(spatial.ports.find(p=>p.id==='inlet').point,row.originalPorts[row.inlet].point);
      assert.deepEqual(spatial.ports.find(p=>p.id==='outlet').point,row.originalPorts[row.inlet==='port-a'?'port-b':'port-a'].point);
      assert.ok(!spatial.note.includes('Направление потока MV не подтверждено'));
    } else {
      assert.deepEqual(spatial.ports.map(p=>p.id),['port-a','port-b']);
      assert.ok(spatial.info.issues.some(s=>s.includes('всасывающего')));
    }
  }
  assert.ok(registry.models.some(p=>p.warnings.some(w=>w.includes('Расхождение габарита'))));
});

test('ONIS MV20-3 uses the actual mounting holes and rejects altered or re-positioned CAD',()=>{
  const pump=pumps.find(p=>p.id==='nu-e54dc111d0241fcb'), profile=manifest.profiles[pump.id], row=mvFlow[profile.sourceHash];
  assert.equal(row.inlet,'port-a');
  for(const mount of Object.values(row.mounts)){
    assert.equal(mount.holes.length,4); assert.equal(mount.holeDiameter,18);
    assert.ok(mount.holes.every(([,y,z])=>Math.abs(Math.hypot(y,z)-62.5)<.01));
  }
  for(const altered of [{...profile,sourceHash:'0'.repeat(64)}, {...profile,ports:profile.ports.map(p=>({...p,point:[p.point[0]+20,0,0]}))}])
    assert.deepEqual(resolvePumpLayout(pump,altered).ports.map(p=>p.id),['port-a','port-b']);
});

test('a reviewed library-only pump keeps measured ports without borrowing a catalogue SKU',async()=>{
  const source=report.files.find(f=>f.model==='MV20-14');
  assert.ok(source && !source.pumpId);
  const library=JSON.parse(await readLocalCad('public/model-assets/library.json','utf8'));
  const pump=parseModelLibrary({version:1,models:library.models.filter(m=>m.sourceHash===source.sourceHash)}).models[0];
  const assembly=addLibraryModel({components:[]},pump,'manual-onsite');
  assert.deepEqual(assembly.components[0].ports.map(p=>p.id),['inlet','outlet']);
  assert.equal(assembly.components[0].equipmentId,undefined);
});

test('MV source parts retain measured faces and arrow evidence for their exact identity', async () => {
  const { pumpCadProfile } = await loadTs(new URL('app/model-editor/pump-cad-profile.ts', root));
  const { models } = await json('data/onis-mv-cad-models.json');
  let flowReviewed = 0;
  for (const [id, record] of Object.entries(models)) {
    const pump = {id, ...record, type: 'vertical_multistage', power: record.powerKw, voltage: '380'};
    const { profile } = pumpCadProfile(pump);
    assert.deepEqual(profile, record.profile);
    assert.equal(pumpCadProfile({...pump, model:record.model.replaceAll(' ', '').toLowerCase()}).profile?.sourceHash,profile.sourceHash);
    assert.equal(profile.meshUrl, `/model-assets/model-${profile.sourceHash}-v1.stl`);
    for (const change of [{article:'invalid'}, {model:'MV 5-999'}, {series:'MVS'}, {execution:'another'},
        {power:-1}, {frequencyHz:60}, {voltage:'220'}, {electric:{phaseCount:1}}]) {
      assert.equal(pumpCadProfile({...pump, ...change}, profile).profile, undefined);
    }
    const spatial = resolvePumpLayout(pump, profile);
    assert.deepEqual(spatial.bounds, profile.bounds);
    assert.equal(spatial.info.envelope, 'cad');
    assert.equal(spatial.info.schematic, undefined);
    const flow = mvFlow[profile.sourceHash];
    if (spatial.ports.some(port => port.id === 'inlet')) {
      flowReviewed++;
      assert.equal(flow.method, 'casing_arrows');
      assert.deepEqual(spatial.ports.find(p => p.id === 'inlet').point, flow.originalPorts[flow.inlet].point);
      assert.ok(spatial.ports.some(p => p.id === 'outlet'));
    } else {
      assert.deepEqual(spatial.ports.map(p => p.id), ['port-a', 'port-b']);
    }
  }
  assert.equal(Object.values(models).filter(r => r.scope === 'model_reference').length, 185);
  assert.equal(Object.values(models).filter(r => r.scope === 'drawing_reference').length, 86);
  assert.equal(flowReviewed, 9);
  assert.equal(models['ONIS:MV:110176'].scope, 'drawing_reference');
});

test('all MV station models and legacy IDs use a published mesh and its native STEP in the drawing datum', async () => {
  const {pumpCadProfile} = await loadTs(new URL('app/model-editor/pump-cad-profile.ts',root));
  const {resolveStationPumpLayout} = await loadTs(new URL('app/model-editor/pump-spatial.ts',root));
  const {loadRuntimeModelAssets} = await import('../scripts/local-runtime-models.mjs');
  const {models,legacyIds} = await json('data/onis-mv-cad-models.json');
  const aliases = new Map(pumps.filter(p => p.manufacturer === 'ONIS' && p.series === 'MV').map(p=>[legacyIds[p.id],p]));
  const assets = new Map((await loadRuntimeModelAssets()).map(a=>[a.name,a.meshHash]));
  const rows = (await json('data/vertical-pump-installation-reviewed.json')).rows.filter(r=>r.series === 'MV');
  assert.equal(rows.length,271);
  assert.equal(aliases.size,207);
  for (const row of rows) {
    const r = models[row.variantId], old = aliases.get(row.variantId);
    const pump = { ...old, id:row.variantId, manufacturer:'ONIS', series:'MV', type:'vertical_multistage',
      model:row.designation, article:row.article, execution:row.designation, power:row.motor.power_kw,
      frequencyHz:50, voltage:'380', dimensions:row.dimensions, ...row.ports };
    for (const p of old ? [pump,old] : [pump]) {
      const {profile} = pumpCadProfile(p);
      assert.equal(profile.sourceHash,r.profile.sourceHash,p.id);
      assert.equal(profile.pumpId,p.id);
      assert.equal(assets.get(profile.meshUrl.split('/').pop()),profile.meshHash);
      const {info,ports,bounds} = resolveStationPumpLayout(p,profile);
      assert.equal(info.envelope,'cad',p.id);
      const a = ports.find(f=>f.id === 'inlet'), b = ports.find(f=>f.id === 'outlet');
      assert.ok(a && b,p.id);
      assert.ok(Math.abs(b.point[0]-a.point[0]-row.dimensions.flange_face_to_face)<1,p.id);
      assert.ok(Math.abs(a.point[2]-bounds[2]-row.dimensions.flange_center_height)<1,p.id);
      if (!mvFlow[profile.sourceHash]) assert.ok(a.provisional && b.provisional && a.source.includes('монтажной схеме'));
    }
  }
});

test('a saved MV drawing outline keeps its two world flange centres when its STEP is restored', async () => {
  const load = path => loadTs(new URL(path,root));
  const {corePlaceStationPumps, worldPoint, recoverInlinePumpModels, mergeAssembly} = await load('app/model-editor/model.ts');
  const {createProject} = await load('app/project-config.ts');
  const {cadContents,cadTransform} = await load('app/cad-export.ts');
  const {pumpCadProfile} = await load('app/model-editor/pump-cad-profile.ts');
  const {resolveStationPumpLayout} = await load('app/model-editor/pump-spatial.ts');
  const pump = pumps.find(p=>p.model === 'MV 20-2');
  const project = createProject();
  Object.assign(project.entities['system-input'],{selectedPumpId:pump.id,workingPumpCount:2,reservePumpCount:1});
  const fresh = {version:1,sourceFingerprint:'new',components:
    corePlaceStationPumps(project,[pump],{version:1,profiles:{}},{},{}).pumpComponents};
  const c = fresh.components[0], outline = resolveStationPumpLayout(pump);
  const old = {...c, position:[40,80,125], rotation:[0,0,90], locked:true, hidden:true,
    bounds:outline.bounds, ports:outline.ports, meshUrl:undefined, cadSource:undefined};
  const saved = {...fresh,sourceFingerprint:'old',components:[old,...fresh.components.slice(1)]};
  for (const assembly of [recoverInlinePumpModels(saved,fresh),mergeAssembly(saved,fresh)]) {
    const restored = assembly.components[0];
    assert.ok(restored.locked && restored.hidden);
    for (const port of old.ports) {
      const next = restored.ports.find(p=>p.id===port.id);
      assert.ok(worldPoint(restored,next.point).every((v,i)=>Math.abs(v-worldPoint(old,port.point)[i])<1e-6));
    }
    const native = cadContents(assembly).instances.filter(i=>i.equipmentId === pump.id);
    assert.equal(native.length,3);
    assert.deepEqual(native[0].transform,cadTransform(restored));
    for (const instance of native) assert.deepEqual(instance.geometry,{kind:'native',hash:c.cadSource.hash,source:c.cadSource.path});
  }
  const profile=pumpCadProfile(pump).profile;
  const misplaced={...profile,ports:profile.ports.map(face=>({...face,point:[face.point[0],face.point[1],face.point[2]+50]}))};
  const unresolved=resolveStationPumpLayout(pump,misplaced);
  assert.equal(unresolved.info.envelope,'cad');
  assert.deepEqual(unresolved.ports.map(p=>p.id),['port-a','port-b']);
});

test('the manual library restores the two measured MV faces when a pinned index only records the mesh', async () => {
  const {mergePreparedPumpLibrary} = await loadTs(new URL('app/model-editor/library.ts', root));
  const {models} = await json('data/onis-mv-cad-models.json');
  const {profile} = models['ONIS:MV:110061'];
  const pinned = parseModelLibrary({version:1,models:[{...profile,id:profile.sourceHash,status:'ready',name:'MV 5-8'}]});
  assert.deepEqual(pinned.models[0].ports,[]);
  const found = filterLibrary(mergePreparedPumpLibrary(pinned).models,'110061','ONIS MV','ready');
  assert.equal(found.length,1);
  const manual = addLibraryModel({version:1,components:[],sourceFingerprint:''},found[0],'mv-manual').components[0];
  assert.deepEqual(manual.cadSource,{hash:profile.sourceHash,path:profile.source});
  assert.deepEqual(manual.ports.map(p=>p.id),['port-a','port-b']);
});

test('three node-selected MV 5-8 instances carry the measured STEP into SolidWorks', async () => {
  const { createProject } = await loadTs(new URL('app/project-config.ts', root));
  const { buildAssembly } = await loadTs(new URL('app/model-editor/model.ts', root));
  const { cadContents } = await loadTs(new URL('app/cad-export.ts', root));
  const { models } = await json('data/onis-mv-cad-models.json');
  const id = 'ONIS:MV:110061';
  const { profile } = models[id];
  const legacy = pumps.find(p => p.id === 'nu-7a97f5b430b82833');
  const pump = { ...legacy, id, article: '110061' };
  const project = createProject();
  Object.assign(project.entities['system-input'], { selectedPumpId: id, workingPumpCount: 2, reservePumpCount: 1 });
  const assembly = buildAssembly(project, [pump], {version: 1, profiles: {}});
  const instances = assembly.components.filter(c => c.kind === 'pump');
  assert.equal(instances.length, 3);
  for (const instance of instances) {
    assert.equal(instance.equipmentId, id);
    assert.equal(instance.meshUrl, profile.meshUrl);
    assert.deepEqual(instance.cadSource, {path: profile.source, hash: profile.sourceHash});
    assert.deepEqual(instance.ports.map(p => p.id), ['inlet', 'outlet']);
    assert.ok(instance.ports.every(p => p.provisional && p.source.includes('монтажной схеме')));
  }
  const exported = cadContents(assembly);
  assert.equal(exported.instances.filter(p => p.equipmentId === id && p.geometry.kind === 'native' && p.geometry.hash === profile.sourceHash).length, 3);
  assert.ok(exported.warnings.some(warning => warning.includes('монтажный допуск требуют сверки')));
});

test('all 37 current and legacy MH selections keep their own native STEP through a station refresh', async () => {
  const load = path => loadTs(new URL(path, root));
  const { preparedPumpCadModel } = await load('app/model-editor/prepared-pump-cad.ts');
  const { buildAssembly, mergeAssembly } = await load('app/model-editor/model.ts');
  const { createProject } = await load('app/project-config.ts');
  const { cadContents } = await load('app/cad-export.ts');
  const { models: factory, legacyIds } = await json('data/onis-mh-factory-models.json');
  const byId = { ...(await json('data/prepared-pump-cad-models.json')).models, ...factory };
  const legacy = pumps.filter(p => p.manufacturer === 'ONIS' && p.series === 'MH');
  assert.equal(legacy.length, 37);
  const project = createProject('ONIS MH');
  const lines = { version: 1, revision: 'test', items: {}, issues: [] };
  const empty = { version: 1, profiles: {} };
  for (const old of legacy) {
    const id = legacyIds[old.id], entry = byId[id];
    const current = { ...old, id, execution: old.model, frequencyHz: 50 };
    assert.equal(entry.article, old.article);
    assert.match(entry.profile.source, new RegExp('/' + old.model.replace(/\s+/g, '') + '-[a-f0-9]{12}\\.step$'));
    for (const pump of [current, old]) {
      const profile = preparedPumpCadModel(pump)?.profile;
      assert.equal(profile?.pumpId, pump.id);
      assert.equal(profile.sourceHash, entry.profile.sourceHash);
      for (const change of [{ article: 'wrong' }, { execution: 'wrong' }, { voltage: '220' }, { frequencyHz: 60 }, { power: old.power + 1 }])
        assert.equal(preparedPumpCadModel({ ...pump, ...change }), undefined);
      Object.assign(project.entities['system-input'], { selectedPumpId: pump.id, workingPumpCount: 1, reservePumpCount: 1 });
      const fresh = buildAssembly(project, [pump], empty, lines);
      const components = fresh.components.filter(c => c.kind === 'pump');
      assert.equal(components.length, 2);
      for (const c of components) {
        assert.equal(c.meshUrl, profile.meshUrl);
        assert.equal(c.pumpGeometry.envelope, 'cad');
        assert.deepEqual(c.ports.filter(p => ['inlet','outlet'].includes(p.id)).map(p => p.id), ['inlet','outlet']);
      }
      const prior = { ...components[0], meshUrl: undefined, cadSource: undefined, locked: true, position: [120,80,200] };
      const refreshed = mergeAssembly({ ...fresh, components: [prior, components[1]] }, fresh);
      assert.deepEqual(refreshed.components.find(c => c.id === prior.id).position, prior.position);
      const instances = cadContents(refreshed).instances.filter(p => p.equipmentId === pump.id);
      assert.equal(instances.length, 2);
      for (const part of instances) assert.deepEqual(part.geometry, { kind: 'native', hash: profile.sourceHash, source: profile.source });
    }
  }
});
