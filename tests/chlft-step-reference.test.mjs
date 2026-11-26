import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { BoxGeometry, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from "three";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { loadTs } from "./load-ts.mjs";
import { buildChlftPump } from "../app/chlft-catalog.mjs";

const root = new URL("../", import.meta.url);
const load = async path => JSON.parse(await readFile(new URL(path, root), "utf8"));
const { models, source } = await load("data/pump-catalog/chlft.json");
const { profiles } = await load("public/model-assets/manifest.json");
const { preparedPumpCadModel, preparedPumpCadExportNote } = await loadTs(new URL("app/model-editor/prepared-pump-cad.ts", root));

test("CHLF(T) duty points match the manufacturer's hydraulic tables", () => {
  for (const row of models) {
    assert.equal(row.curve.find(([flow]) => flow === row.nominalFlow)?.[1], row.ratedHead);
  }
  const large = models.find(row => row.model === "CHLF(T)20-40");
  assert.equal(large.page, 29);
  assert.deepEqual(large.curve, [[10, 53], [12, 52], [14, 51], [16, 50], [18, 48.5], [20, 46.5], [22, 43], [24, 40], [26, 36], [28, 32.5]]);
  assert.equal(large.efficiency, 64);
});

test("CHLF(T) three-phase executions use the matching provisional STEP and measured transverse extent", () => {
  for (const row of models) {
    const profile = profiles[row.id];
    assert.equal(profile.sourceHash, row.referenceStepHash);
    const { leftMm, rightMm } = row.spacingReference;
    assert.ok(Math.abs(leftMm + profile.bounds[1]) < 0.01);
    assert.ok(Math.abs(rightMm - profile.bounds[4]) < 0.01);
    for (const offer of row.offers) {
      const pump = { id: "CNP:CHLFT:" + offer.article, manufacturer: "CNP", series: "CHLF(T)", model: row.model,
        article: offer.article, execution: offer.article, power: offer.powerKw, frequencyHz: 50 };
      const cad = preparedPumpCadModel(pump);
      if (offer.phase === 1) {
        assert.equal(cad, undefined);
        continue;
      }
      assert.equal(cad.scope, "model_reference");
      assert.equal(cad.article, offer.article);
      assert.equal(cad.profile.pumpId, pump.id);
      assert.equal(cad.profile.sourceHash, row.referenceStepHash);
      assert.deepEqual(cad.profile.bounds, profile.bounds);
      assert.deepEqual(cad.profile.ports.map(p => [p.id, p.provisional]), [["inlet", true], ["outlet", true]]);
      assert.match(preparedPumpCadExportNote(pump.id, profile.sourceHash), /Компоновочный STEP/);
      assert.equal(preparedPumpCadModel({ ...pump, power: pump.power + 1 }), undefined);
    }
  }
});

test("station assemblies place every CHLF(T) execution by its drawing and route both pump ports", async () => {
  const model = await loadTs(new URL("app/model-editor/model.ts", root));
  const { createProject } = await loadTs(new URL("app/project-config.ts", root));
  const { componentObject, disposeObject } = await loadTs(new URL("app/model-editor/geometry.ts", root));
  const project = createProject("CHLF(T)");
  const fit = new Set(["CHLF(T)2-20","CHLF(T)2-30","CHLF(T)2-40","CHLF(T)2-50","CHLF(T)4-20","CHLF(T)4-30"]);
  for (const row of models) for (const offer of row.offers) {
    const pump = buildChlftPump(row, offer, source), dims = row.dimensions;
    Object.assign(project.entities["system-input"], { selectedPumpId: pump.id, workingPumpCount: 1, reservePumpCount: 0 });
    const profile = profiles[row.id], assembly = model.buildAssembly(project, [pump], { version: 1, profiles: { [pump.id]: profile } });
    const c = assembly.components.find(part => part.kind === "pump");
    const useCad = fit.has(row.model) && offer.phase === 3;
    assert.equal(c.meshUrl, profile.meshUrl, offer.article);
    assert.equal(c.cadSource?.hash, useCad ? row.referenceStepHash : undefined);
    assert.equal(c.chlftReferenceHash, useCad ? undefined : row.referenceStepHash);
    const motor = offer.phase === 1 ? dims.singlePhase : dims.threePhase;
    assert.ok(Math.abs(c.parameters.length - motor.lengthMm) <= 1 && Math.abs(c.parameters.height - motor.heightMm) <= 1);
    for (const [id, point, axis, thread] of [
      ["inlet", [0,0,0], [-1,0,0], row.inletConnection],
      ["outlet", [dims.inletToOutletAxisMm,0,dims.outletFaceHeightMm-dims.inletAxisHeightMm], [0,0,1], row.outletConnection],
    ]) {
      const port = c.ports.find(p => p.id === id);
      assert.deepEqual(port.point, point); assert.deepEqual(port.axis, axis);
      assert.equal(port.thread, thread); assert.equal(port.connection, "threaded");
      assert.equal(port.gender, "female"); assert.equal(port.threadDepthMm, undefined);
      const pipe = assembly.components.find(p => p.routing?.from.componentId === c.id && p.routing.from.portId === id);
      assert.equal(pipe.routing.to.componentId, id === "inlet" ? "collector-suction" : "collector-discharge");
      assert.deepEqual(model.pipePoints(assembly, pipe)[0], model.portPoint(assembly, pipe.routing.from));
    }
    const feet = c.ports.filter(p => p.id.startsWith("frame-foot-"));
    assert.deepEqual(feet.map(p => p.point), [-1,1].flatMap(sign => [0,1].map(second =>
      [dims.firstRowFromInletMm + second * dims.holePitchLengthMm, sign * dims.holePitchWidthMm / 2, -dims.inletAxisHeightMm])));
    const waiting = componentObject(assembly, c);
    assert.equal(waiting.children.length, 0, "no substitute body while the STEP is loading");
    disposeObject(waiting);
  }
});

test("opening and refreshing a saved CHLF(T) scene preserves manual placement and seats both branches", async () => {
  const model = await loadTs(new URL("app/model-editor/model.ts", root));
  const { createProject } = await loadTs(new URL("app/project-config.ts", root));
  const row = models.find(row => row.model === "CHLF(T)20-20");
  const pump = buildChlftPump(row, row.offers.find(offer => offer.phase === 3), source);
  const project = createProject("CHLF(T)20-20");
  Object.assign(project.entities["system-input"], { selectedPumpId: pump.id, workingPumpCount: 1, reservePumpCount: 0 });
  const ports = [{ id: "left", point: [0,0,0], axis: [-1,0,0] }, { id: "right", point: [110,0,0], axis: [1,0,0] }];
  project.entities["station-spec"].items = ["suction","discharge"].map((side,i) => ({
    section: side, option: i ? "primaryDischargeValve" : "primarySuctionValve", position: "04.0" + i, name: "Кран", equipmentId: "valve",
    status: "selected", quantity: 1, details: "", unit: "шт.",
  }));
  const data = { version: 1, revision: "1", items: { valve: { equipmentId: "valve", source: "fixture", revision: "1",
    kind: "valve", length: 110, ports, fidelity: "parametric", issues: [] } }, issues: [] };
  const { calculateCollector } = await loadTs(new URL("app/collector-calculations.ts",root));
  const { makeCollectorCatalog } = await loadTs(new URL("app/collector-catalog.ts",root));
  const collectorCatalog = makeCollectorCatalog(await load("public/binding-components.json"));
  for (const side of ["suction","discharge"]) {
    const configuration = { type: side, dn: 100, pn: 16, material: "aisi304", connection: "flanged", eccentric: false,
      stationType: "utility", simultaneous: false, jockey: false, secondary: null,
      primary: { flow: 20, working: 1, reserve: 0, dn: 50, connection: "threaded", spacing: 500, pn: 16 } };
    const calculation = calculateCollector(configuration, collectorCatalog);
    project.entities["station-collectors"][side] = { configuration, calculation, status: "complete" };
    for (const bom of calculation.bom.filter(row=>row.role === "collector-pipe" || row.role === "branch1-pipe")) {
      const pipe = collectorCatalog.components.find(c=>c.id === bom.componentId);
      data.items[pipe.id] = { equipmentId: pipe.id, source: pipe.source, revision: "1", kind: "pipe",
        outerDiameter: pipe.outerDiameter, wall: (pipe.outerDiameter-pipe.innerDiameter)/2, ports: [], fidelity: "parametric", issues: [] };
    }
  }
  const catalogue = { version: 1, profiles: { [pump.id]: profiles[row.id] } };
  const fresh = model.buildAssembly(project, [pump], catalogue, data);
  const c = fresh.components.find(c => c.kind === "pump"), manualPose = { position: [100,200,350], rotation: [0,0,35] };
  const prior = structuredClone(fresh);
  prior.sourceFingerprint = JSON.stringify(JSON.parse(fresh.sourceFingerprint).filter(v => v !== "chlft-catalogue-ports-and-foot-grid-v1" && v !== "chlft-size-specific-step-v1"));
  Object.assign(prior.components.find(p => p.id === c.id), manualPose, { locked: true, opacity: .6,
    meshUrl: profiles[row.id].meshUrl, cadSource: { hash: row.referenceStepHash, path: profiles[row.id].source },
    ports: profiles[row.id].ports, bounds: profiles[row.id].bounds });
  delete prior.components.find(p => p.id === c.id).chlftReferenceHash;
  const saved = model.normalizeEditor({ ...model.emptyEditor(), assembly: prior }).assembly;
  for (const reopened of [model.recoverChlftDrawing(saved, fresh), model.refreshModelAssets(saved, project, [pump], catalogue, data)]) {
    const actual = reopened.components.find(p => p.id === c.id);
    assert.deepEqual(actual.position, manualPose.position); assert.deepEqual(actual.rotation, manualPose.rotation);
    assert.equal(actual.locked,true); assert.equal(actual.opacity,.6); assert.equal(actual.meshUrl,profiles[row.id].meshUrl);
    assert.equal(actual.chlftReferenceHash,row.referenceStepHash); assert.equal(actual.cadSource,undefined);
    assert.deepEqual(actual.bounds,c.bounds); assert.deepEqual(actual.parameters,c.parameters);
    for (const role of ["inlet","outlet"]) {
      const joint = reopened.lineJoints.find(j => j.a.componentId === c.id && j.a.portId === role);
      assert.ok(joint); assert.ok(model.distance(model.portPoint(reopened,joint.a),model.portPoint(reopened,joint.b)) < 1e-6);
      assert.ok(model.distance(model.portAxis(reopened,joint.a),model.portAxis(reopened,joint.b).map(v=>-v)) < 1e-6);
      const end = reopened.lineJoints.find(j => j.b.componentId === (role === "inlet" ? "collector-suction" : "collector-discharge"));
      assert.ok(end); assert.ok(model.distance(model.portPoint(reopened,end.a),model.portPoint(reopened,end.b)) < 1e-6);
    }
    assert.equal(model.recoverChlftDrawing(reopened, fresh), reopened);
  }
  const lockedLine = saved.components.find(c => c.line);
  const kept = model.recoverChlftDrawing({ ...saved, sourceFingerprint: "independent-stale-spec", components: saved.components.map(c =>
    c.id === lockedLine.id ? { ...c, locked: true, position: [1,2,3] } : c) }, fresh);
  assert.deepEqual(kept.components.find(c => c.id === lockedLine.id).position, [1,2,3]);
  assert.equal(kept.sourceFingerprint,"independent-stale-spec");

  const cylinders = structuredClone(fresh);
  const drawingPump = cylinders.components.find(p => p.id === c.id);
  delete drawingPump.chlftReferenceHash; delete drawingPump.meshUrl;
  Object.assign(drawingPump, manualPose, { opacity: .4, locked:true });
  cylinders.sourceFingerprint = fresh.sourceFingerprint.replace(',"chlft-size-specific-step-v1"', '');
  for (const migrated of [model.recoverChlftDrawing(cylinders, fresh), model.mergeAssembly(cylinders, fresh)]) {
    const shown = migrated.components.find(p => p.id === c.id);
    assert.equal(shown.meshUrl,c.meshUrl); assert.equal(shown.chlftReferenceHash,row.referenceStepHash);
    assert.deepEqual(shown.position,manualPose.position); assert.deepEqual(shown.rotation,manualPose.rotation);
    assert.equal(shown.opacity,.4); assert.equal(shown.locked,true); assert.deepEqual(shown.ports,c.ports);
    const reloaded = model.normalizeEditor({ ...model.emptyEditor(), assembly: migrated }).assembly.components.find(p => p.id === c.id);
    assert.equal(reloaded.chlftReferenceHash,row.referenceStepHash); assert.equal(reloaded.cadSource,undefined);
  }
});

test("CHLF(T) does not borrow another execution's identity, CAD or saved asset", async () => {
  const model = await loadTs(new URL("app/model-editor/model.ts",root));
  const { createProject } = await loadTs(new URL("app/project-config.ts",root));
  const row = models.find(r=>r.model==="CHLF(T)20-20"), other = models[0], project = createProject("CHLF(T)");
  const pump = buildChlftPump(row,row.offers[0],source);
  Object.assign(project.entities["system-input"],{selectedPumpId:pump.id, workingPumpCount:1, reservePumpCount:0});
  const build = input=>model.buildAssembly(project,[input],{version:1,profiles:{[pump.id]:profiles[other.id]}});
  const assembly = build(pump);
  const exact = assembly.components.find(c=>c.kind==="pump");
  assert.equal(exact.meshUrl, profiles[row.id].meshUrl);
  const invalidDrawing = structuredClone(pump.spatialData);
  invalidDrawing.boundsMm[3] += 12;
  for (const patch of [{model:other.model},{article:"wrong"},{execution:"wrong"},{frequencyHz:60},{power:pump.power+1},{electric:{phaseCount:5}},
    {spatialData:invalidDrawing}]) {
    const rejected = build({...pump,...patch}).components.find(c=>c.kind==="pump");
    assert.equal(rejected.meshUrl,undefined); assert.equal(rejected.chlftReferenceHash,undefined); assert.equal(rejected.cadSource,undefined);
  }
  const foreign = { ...exact, meshUrl: profiles[other.id].meshUrl, chlftReferenceHash: other.referenceStepHash,
    cadSource: {hash:other.referenceStepHash,path:profiles[other.id].source} };
  const restored = model.normalizeEditor({ ...model.emptyEditor(),assembly:{...assembly,components:[foreign]} }).assembly.components[0];
  assert.equal(restored.meshUrl,undefined); assert.equal(restored.cadSource,undefined); assert.equal(restored.chlftReferenceHash,undefined);
});

test("the viewport builds all 102 display meshes from the archived triangles, preserving nozzles and bolt seats", async t => {
  const directory = process.env.CHLFT_STL_DIR ?? fileURLToPath(new URL("public/model-assets/",root));
  if (!process.env.CHLFT_STL_DIR) try { await access(join(directory,basename(profiles[models[0].id].meshUrl))); }
    catch { return t.skip("Set CHLFT_STL_DIR to the archived normalized STL directory"); }
  const { chlftDisplayGeometry } = await loadTs(new URL("app/model-editor/chlft-renderer.ts",root));
  const model = await loadTs(new URL("app/model-editor/model.ts",root));
  const { createProject } = await loadTs(new URL("app/project-config.ts",root));
  const project=createProject("CHLF(T)"), loader=new STLLoader(), material=new MeshBasicMaterial();
  let wrongSource;
  try {
    for (const row of models) {
      const profile = profiles[row.id], file = await readFile(join(directory,basename(profile.meshUrl)));
      const raw = loader.parse(file.buffer.slice(file.byteOffset,file.byteOffset+file.byteLength));
      try {
        for (const offer of row.offers) {
          const pump=buildChlftPump(row,offer,source);
          Object.assign(project.entities["system-input"], { selectedPumpId:pump.id,workingPumpCount:1,reservePumpCount:0 });
          const assembly = model.buildAssembly(project,[pump],{version:1,profiles:{}});
          const c = assembly.components.find(part=>part.kind==="pump");
          const display=chlftDisplayGeometry(c,raw);
          assert.ok(display,offer.article);
          try {
            const mesh = new Mesh(display,material);
            assert.equal(display.getAttribute("position").count,raw.getAttribute("position").count);
            assert.ok(display.getAttribute("position").count>1000);
            assert.notEqual(display,raw);
            if (c.cadSource) assert.deepEqual(display.getAttribute("position").array,raw.getAttribute("position").array);
            const d=row.dimensions;
            for (const foot of c.ports.filter(port=>port.id.startsWith("frame-foot-"))) {
              const origin=new Vector3(...foot.point); origin.z+=row.baseFasteners.clampHeightMm+.2;
              const ray=new Raycaster(origin,new Vector3(0,0,-1),0,.4);
              assert.equal(ray.intersectObject(mesh).length,0,offer.article+" open bolt hole");
              ray.ray.origin.x+=d.holeDiameterMm/2+.5;
              const hit=ray.intersectObject(mesh)[0];
              assert.ok(hit && Math.abs(hit.distance-.2)<.1,offer.article+" bolt bearing plane");
            }
          } finally { display.dispose(); }
          if (row===models.at(-1)) {
            assert.equal(chlftDisplayGeometry(c,wrongSource),undefined);
            const primitive=new BoxGeometry(2,2,2);
            try { assert.equal(chlftDisplayGeometry(c,primitive),undefined); } finally { primitive.dispose(); }
          }
        }
      } finally { if(row===models[0]) wrongSource=raw; else raw.dispose(); }
    }
  } finally { wrongSource?.dispose(); material.dispose(); }
});
