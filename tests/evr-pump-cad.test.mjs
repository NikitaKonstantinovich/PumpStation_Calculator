import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {loadRuntimeModelAssets} from "../scripts/local-runtime-models.mjs";
import {loadTs} from "./load-ts.mjs";

const root = new URL("../", import.meta.url);
const json = async file => JSON.parse(await readFile(new URL(file, root)));
const load = file => loadTs(new URL(file, root));
const registry = await json("data/evr-cad-models.json");
const pumps = (await json("public/pumps.json")).filter(p => p.series === "EVR");
const {pumpCadProfile} = await load("app/model-editor/pump-cad-profile.ts");
const {resolveStationPumpLayout} = await load("app/model-editor/pump-spatial.ts");
const {corePlaceStationPumps, recoverInlinePumpModels, mergeAssembly, worldPoint} = await load("app/model-editor/model.ts");
const {createProject} = await load("app/project-config.ts");
const {cadContents, cadTransform} = await load("app/cad-export.ts");
const canonical = p => ({...p, id: registry.legacyIds[p.id], execution:p.model, voltage:"380", catalogSource:"pump_catalog_v2"});

test("all EVR executions and historical IDs use their own STEP and published STL", async () => {
  const assets = new Map((await loadRuntimeModelAssets()).map(a => [a.name,a.meshHash]));
  const reviewed = new Map((await json("data/vertical-pump-installation-reviewed.json")).rows.map(r => [r.variantId,r]));
  assert.equal(pumps.length,293);
  const references = [];
  for (const old of pumps) {
    const pump = canonical(old), registered = registry.models[pump.id];
    const {profile, scope} = pumpCadProfile(pump);
    assert.equal(profile.sourceHash,registered.profile.sourceHash,old.model);
    assert.equal(pumpCadProfile(old).profile.sourceHash,profile.sourceHash,old.model);
    assert.equal(assets.get(profile.meshUrl.split("/").pop()),registered.profile.meshHash);
    const layout = resolveStationPumpLayout(pump,profile), [a,b] = layout.ports;
    const dims = reviewed.get(pump.id).dimensions;
    assert.equal(layout.info.envelope,"cad");
    assert.deepEqual([a.id,b.id,a.provisional,b.provisional],["inlet","outlet",true,true]);
    assert.ok(Math.abs(b.point[0]-a.point[0]-dims.flange_face_to_face)<.001);
    assert.ok(Math.abs(a.point[2]-layout.bounds[2]-dims.flange_center_height)<.001);
    if (scope === "drawing_reference") references.push(old.model);
  }
  assert.deepEqual(references.sort(),["EVR4-9","EVR5-36"]);
  const pump = canonical(pumps.find(p=>p.model==="EVR20-2")), pinned = pumpCadProfile(pump).profile;
  for (const change of [{power:9},{article:"another"},{execution:"EVR20-3"},{frequencyHz:60},{voltage:"220"},{electric:{phaseCount:1}}])
    assert.equal(pumpCadProfile({...pump,...change},pinned).profile,undefined);
});

test("EVR20-2 working and reserve pumps retain their mounting and use the same file and pose in SolidWorks", () => {
  const old = pumps.find(p=>p.model==="EVR20-2"), pump = canonical(old);
  const project = createProject("EVR",{id:"evr-test"});
  Object.assign(project.entities["system-input"],{selectedPumpId:pump.id,workingPumpCount:2,reservePumpCount:1});
  const placements = [0,1,2].map(i=>({id:`pump-1-${i}`,equipmentId:pump.id,x:i*500,y:60}));
  project.entities["station-spec"].frameCalculation = {issues:[],variant:{},layout:{pumps:placements},
    parts:[{id:"frame/pump-1-bolts",fastening:{supportLift:2.5}}]};
  const fresh = corePlaceStationPumps(project,[pump],{version:1,profiles:{}},undefined,{}).pumpComponents;
  const assembly = {version:1,sourceFingerprint:"new",components:fresh};
  const {instances} = cadContents(assembly);
  assert.equal(instances.length,3);
  for (const [i,c] of fresh.entries()) {
    assert.equal(c.pumpGeometry.envelope,"cad");
    assert.deepEqual(worldPoint(c,c.ports[0].point),[-90,i*500,142.5]);
    assert.equal(c.position[2]+c.bounds[2],52.5);
    assert.deepEqual(instances[i].geometry,{kind:"native",hash:c.cadSource.hash,source:c.cadSource.path});
    assert.deepEqual(instances[i].transform,cadTransform(c));
  }
  const c = fresh[0];
  const outline = {...c,meshUrl:undefined,cadSource:undefined,bounds:[0,-128,-90,300,128,645],
    ports:[{...c.ports[0],point:[0,0,0]},{...c.ports[1],point:[300,0,0]}],
    position:[13,25,400],rotation:[0,0,90],locked:true,hidden:true};
  const saved = {...assembly,sourceFingerprint:"old",components:[outline]};
  const restored = recoverInlinePumpModels(saved,assembly);
  for (const result of [restored.components[0],mergeAssembly(saved,assembly).components[0]]) {
    assert.equal(result.cadSource.hash,c.cadSource.hash);
    assert.deepEqual(result.rotation,outline.rotation);
    assert.ok(result.locked && result.hidden);
    for(const [i,p] of result.ports.entries())
      assert.ok(worldPoint(result,p.point).every((n,j)=>Math.abs(n-worldPoint(outline,outline.ports[i].point)[j])<1e-6));
  }
  assert.equal(recoverInlinePumpModels(restored,assembly),restored);
});

test("a pinned EVR150 STEP keeps its flange-centred datum and export identity", async () => {
  const pump = canonical(pumps.find(p=>p.model==="EVR150-4"));
  const original = (await json("data/prepared-pump-cad-models.json")).models[pump.id].profile;
  const {profile} = pumpCadProfile(pump,original);
  assert.equal(profile.sourceHash,original.sourceHash);
  assert.deepEqual(profile.ports.map(p=>p.point),original.ports.map(p=>p.point));
  assert.deepEqual(profile.ports.map(p=>p.id),["inlet","outlet"]);
  assert.equal(resolveStationPumpLayout(pump,profile).info.envelope,"cad");
  const {preparedPumpCadExportNote} = await load("app/model-editor/prepared-pump-cad.ts");
  assert.ok(preparedPumpCadExportNote(pump.id,original.sourceHash));
});

test("the EVR20-2 stand clearance includes the STEP overhang beyond the catalogue footprint", async () => {
  const {beginFrame} = await load("app/frame-calculation/project.ts");
  const pump = canonical(pumps.find(p => p.model === "EVR20-2"));
  const reviewed = (await json("data/pump-mountings-reviewed.json")).rows.find(r => r.variantId === pump.id).mounting;
  pump.mounting = {frameV1:reviewed};
  const project = createProject("EVR",{id:"evr-stand-check"});
  project.entities["system-input"].selectedPumpId = pump.id;
  const work = beginFrame({original:project, next:project, resources:{pumps:[pump]}, reasons:[]});
  const {mounting} = work.pumps[0], {bounds} = pumpCadProfile(pump).profile;
  assert.ok(bounds[4] > reviewed.bounds.maxX);
  assert.equal(mounting.bounds.maxX,bounds[4]);
  assert.equal(mounting.bounds.minX,bounds[1]);
  assert.deepEqual(mounting.holes.map(h=>[h.x,h.y,h.diameterMm]),reviewed.holes.map(h=>[h.x,h.y,h.diameterMm]));
});
