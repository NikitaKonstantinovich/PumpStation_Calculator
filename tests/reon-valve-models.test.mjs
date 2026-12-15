import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readLocalCad } from "./local-cad-assets.mjs";
import { loadTs } from "./load-ts.mjs";
import { choose, createProject, json, load, parseProjectConfig, resources, sync } from "./fixtures/station-specification.mjs";

const hash = value => createHash("sha256").update(value).digest("hex");
const hashJson = value => hash(JSON.stringify(value));
const diameters = [25, 32, 40, 50, 65, 80, 100, 125, 150, 200, 250, 300];
const models = await json("data/reon-valve-models.json");
const registry = await json("data/reon-valve-registry.json");
const productCatalog = await json("data/reon-valves.json");
const butterflies = models.rows.filter(row => row.series === "RSV811");
const model = await load("model-editor/model");
const { composeValvePose, followValveControls } = await load("model-editor/valve-controls");
const { mountingRotation, REON_VALVE_TURN_REVISION } = await load("model-editor/line-assembly");
const { cadContents } = await load("cad-export");
const { reonValveItems, reonControlKitId } = await load("reon-valves");
const { specificationItemPresentation } = await load("specification-presentation");
const { electricalKitItems } = await load("station-electrical-kit");
const { lineGeometryIds } = await load("model-editor/specification-models");
const { lineGeometry } = await load("line-geometry-catalog");
const { makeInsertCatalog } = await load("component-insert-catalog");
const { executeStationCatalog } = await load("node-tools/station-catalog");
const source = await json("public/component-insert-source.json");
const insertCatalog = makeInsertCatalog(source);
const root = new URL("../", import.meta.url);
const { insertionGeometryContext } = await loadTs(new URL("app/component-insert-3d-server.ts", root), {
  [new URL("app/auth-server.ts", root).href]: "export const sha256=async()=> 'unused';",
});
const insertContext = insertionGeometryContext(source, insertCatalog);
const prepared = await json("public/model-assets/manifest.json");
const profiles = { version: 1, profiles: prepared.profiles };
const effective = executeStationCatalog({ operation: "engineering.catalog" }, {}, {
  resources: { station_catalog: { components: resources.components, collectorCatalog: resources.components.collectorCatalog } },
});
const stationResources = { ...resources, components: effective.components };
const items = new Map([...stationResources.components.items, ...source.items].map(item => [item.id, item]));
const near = (actual, expected) => actual.forEach((value, index) => {
  assert.ok(Math.abs(value - expected[index]) < 1e-5, `${actual} != ${expected}`);
});

function station(stationType, { secondary = false, separators = stationType === "fire" } = {}) {
  const project = choose(createProject("RSV81 geometry regression"), "371", 1, 1);
  if (secondary) choose(project, "371", 1, 0, true);
  Object.assign(project.entities["station-settings"], {
    stationType, inletHead: 10, dendorValves: false, isolatingValves: separators, jockeyPump: secondary && stationType === "fire",
  });
  Object.assign(project.entities["station-dn"], {
    connectionType: "flanged", suctionValveDn: 80, dischargeValveDn: 80,
    suctionCollectorDn: 80, dischargeCollectorDn: 80, pn: 16,
    suctionValveType: "butterfly", dischargeValveType: "butterfly", collectorMaterial: "st20",
    ...(secondary && { secondaryConnectionType: "flanged", secondarySuctionValveDn: 80, secondaryDischargeValveDn: 80,
      secondaryPn: 16, secondarySuctionValveType: "butterfly", secondaryDischargeValveType: "butterfly" }),
  });
  const calculated = sync(project, stationResources);
  const lines = {
    version: 1, revision: hashJson(models), issues: [],
    items: Object.fromEntries(lineGeometryIds(calculated).filter(id => items.has(id)).map(id => [
      id, lineGeometry(items.get(id), insertCatalog, insertContext),
    ])),
  };
  const before = JSON.stringify(calculated);
  const assembly = model.buildAssembly(calculated, resources.pumps, profiles, lines);
  assert.equal(JSON.stringify(calculated), before, "3D preparation must preserve the complete specification and prices");
  return { project: calculated, assembly, lines };
}

function stagedValve(row) {
  const product = reonValveItems.find(item => item.id === `reon:rsv811-red-dn${row.dn}`);
  const kit = reonValveItems.find(item => item.id === reonControlKitId(row.dn));
  const project = createProject(`RSV81 DN${row.dn} insertion`);
  project.entities["station-settings"].stationType = "fire";
  project.entities["station-spec"].items = [{
    position: "separator", equipmentId: product.id, option: "isolatingValves", name: product.family,
    section: "discharge", details: "PN16 · рукоятка", quantity: 1, unit: "шт.", price: product.prices[0].amount,
    hydraulicAssembly: {
      version: 1, accounting: "assembly", requirement: { kind: "isolating-valve", dn: row.dn, pn: 16, actuator: "handle" },
      parts: kit ? [{ equipmentId: kit.id, quantity: 1, assemblyRole: "separator-limit-switches-kit" }] : [],
    },
  }];
  const geometry = lineGeometry(product, insertCatalog, insertContext);
  const lines = { version: 1, revision: hashJson(row), issues: [], items: { [product.id]: geometry } };
  const before = JSON.stringify(project);
  const assembly = model.buildAssembly(project, [], { version: 1, profiles: {} }, lines);
  assert.equal(JSON.stringify(project), before);
  return { project, assembly, lines, product, kit };
}

test("RSV81 substitution preserves the RSV811 catalogue, prices and both check-valve series", async () => {
  const catalogText = await readFile(new URL("../data/reon-valves.json", import.meta.url), "utf8");
  assert.equal(hash(catalogText.replaceAll("\r\n", "\n")), "925a976749849cb291fe81a6522b1ef7260492f9683992d4f9cdf84b5b2a05f2");
  assert.equal(hashJson(models.rows.filter(row => row.series !== "RSV811")), "39af108b41181e898395547efdfebb19fcdc744c8caa9ade6b8056b8ba9238c0");
  assert.equal(hashJson(registry.models.filter(row => !row.key.startsWith("equipment:reon:rsv811-"))), "6e907e49854e28a4f448e24f138d56f1c36d24260603558a2f87123c2c388e12");
  assert.equal(hashJson(models.controls.switch), "086459009915617a98c25139a241caafccc57e5cda7d9c28b9186946fd897072");
  for (const product of productCatalog.RSV811.items) {
    const red = reonValveItems.find(item => item.id === `reon:rsv811-red-dn${product.dn}`);
    for (const color of ["red", "blue"]) {
      const item = reonValveItems.find(item => item.id === `reon:rsv811-${color}-dn${product.dn}`);
      assert.ok(item);
      assert.ok(item.family.endsWith(`RSV811 DN${product.dn} · ${color === "blue" ? "синий" : "красный"} корпус`));
      assert.deepEqual(item.fields, red.fields);
      assert.equal(item.fields.find(field => field.column === "Артикул").value, product.article);
      assert.equal(item.fields.find(field => field.column === "PN").value, "PN16");
      assert.equal(item.fields.find(field => field.column === "Строительная длина, мм").value, product.length);
      assert.deepEqual(item.prices.map(price => price.amount), [product.price]);
    }
  }
});

test("every RSV81 diameter binds both RSV811 colours with unit mating axes along +X", async () => {
  assert.deepEqual(butterflies.map(row => row.dn), diameters);
  for (const row of butterflies) {
    assert.equal(row.modelSeries, "RSV81");
    assert.match(row.source, /RSV81(?!1)/i);
    assert.equal(hash(await readLocalCad(row.source)), row.sourceHash);
    const mesh = await readLocalCad("public" + row.meshUrl);
    assert.equal(hash(mesh), row.meshHash);
    assert.equal(mesh.length, 84 + mesh.readUInt32LE(80) * 50);
    assert.equal(row.meshUrl, `/model-assets/model-${row.sourceHash}-v1.stl`);
    for (const color of ["red", "blue"]) {
      const id = `reon:rsv811-${color}-dn${row.dn}`;
      const binding = registry.models.find(binding => binding.key === `equipment:${id}`);
      assert.equal(binding.source, row.source);
      assert.equal(binding.sourceHash, row.sourceHash);
      assert.equal(binding.units, "mm");
      assert.equal(binding.ports.length, 2);
      if (row.dn === 40) {
        near(row.position, [18.09, 18.08555, 12.428535]);
        for (const port of binding.ports) near(port.point.slice(0, 2), [-18.08555, -12.428535]);
      }
      for (const [index, port] of binding.ports.entries()) {
        near(model.add(model.rotate(port.point, row.rotation), row.position), [index * row.length, 0, 0]);
        near(model.rotate(port.axis, row.rotation), [index ? 1 : -1, 0, 0]);
        assert.ok(Math.abs(Math.hypot(...port.axis) - 1) < 1e-8);
      }
      const geometry = lineGeometry(items.get(id), insertCatalog, insertContext);
      const selected = geometry.valveModels.find(candidate => candidate.drive === "handle");
      assert.equal(selected.series, "RSV811");
      assert.equal(selected.cadSource.path, row.source);
      assert.equal(selected.shape.modelHash, row.sourceHash);
      assert.deepEqual(selected.shape.modelPosition, row.position);
      assert.deepEqual(selected.shape.modelRotation, row.rotation);
    }
  }
});

test("staged valve insertion normalizes every native bounding box, including the eccentric DN40 bore", () => {
  for (const row of butterflies) {
    const { assembly, product, kit } = stagedValve(row);
    const valve = assembly.components.find(component => component.equipmentId === product.id);
    assert.ok(valve, `DN${row.dn}`);
    near(row.rotation, [90, 90, 0]);
    const [x, y, z] = row.position;
    near(valve.bounds, [row.bounds[2] + x, row.bounds[0] + y, row.bounds[1] + z, row.bounds[5] + x, row.bounds[3] + y, row.bounds[4] + z]);
    near(valve.ports[0].point, [0, 0, 0]);
    near(valve.ports[1].point, [row.length, 0, 0]);
    assert.deepEqual(valve.shape.modelPosition, row.position);
    assert.deepEqual(valve.shape.modelRotation, row.rotation);
    assert.equal(valve.meshUrl, undefined);
    assert.equal(valve.cadSource.hash, row.sourceHash);
    assert.equal(assembly.components.filter(component => component.valveControl?.parentId === valve.id).length, kit ? 3 : 0);
  }
});

test("control-kit anchors reference the substituted valve hashes", () => {
  assert.deepEqual(models.controls.rows.map(row => row.dn), diameters.filter(dn => dn >= 40));
  for (const mount of models.controls.rows) {
    const row = butterflies.find(row => row.dn === mount.dn);
    assert.ok(row);
    assert.equal(mount.valveHash, row.sourceHash);
    assert.equal(mount.switchPositions.length, 2);
    assert.equal(mount.switchRotations.length, 2);
    assert.ok(mount.bracketPosition.every(Number.isFinite));
    if (row.modelSeries === "RSV81") {
      const valvePose = { position: row.position, rotation: row.rotation };
      const bracket = composeValvePose(valvePose, { position: mount.bracketPosition, rotation: mount.bracketRotation });
      near(model.rotate(mount.bracket.source ? [0, 1, 0] : [0, 0, 1], bracket.rotation), [0, 0, 1]);
      near(bracket.position.slice(0, 2), [row.length / 2, 0]);
      for (const [index, position] of mount.switchPositions.entries()) {
        const sensor = composeValvePose(valvePose, { position, rotation: mount.switchRotations[index] });
        near(model.rotate([0, 0, 1], sensor.rotation), [0, 0, 1]);
        assert.ok(Math.abs(sensor.position[2] - bracket.position[2] - (mount.bracket.source ? 27 : 3)) < 1e-5);
      }
    }
  }
});

test("normal pump branches and staged separating valves use RSV81 without changing the RSV811 BOM", () => {
  const row = butterflies.find(row => row.dn === 80);
  for (const stationType of ["utility", "smart", "fire"]) {
    const { project, assembly } = station(stationType);
    const id = `reon:rsv811-${stationType === "fire" ? "red" : "blue"}-dn80`;
    const catalogPrice = productCatalog.RSV811.items.find(item => item.dn === 80).price;
    for (const option of ["primarySuctionValve", "primaryDischargeValve"]) {
      const row = project.entities["station-spec"].items.find(item => item.option === option);
      assert.equal(row.equipmentId, id);
      assert.equal(row.price, catalogPrice);
      assert.equal(row.technicalStatus, "ready");
      assert.equal(specificationItemPresentation(row).hasWarning, false);
    }
    const valves = assembly.components.filter(component => component.equipmentId === id);
    const kits = project.entities["station-spec"].items.filter(item => item.assemblyRole === "primary-limit-switches-kit");
    assert.deepEqual(kits.map(item => [item.section, item.equipmentId, item.quantity]).sort(),
      stationType === "fire" ? [["discharge", reonControlKitId(80), 2], ["suction", reonControlKitId(80), 2]] : []);
    assert.ok(kits.every(item => item.price === productCatalog.kits.items.find(kit => kit.dn === "40-80").price));
    const cable = electricalKitItems({ next: project, resources: stationResources }).find(item => item.name === "Кабель КПСЭнг(А)-FRLS 1×2×0,5");
    assert.equal(cable?.quantity ?? 0, stationType === "fire" ? 24 : 0); // Four pump valves plus two separating valves, two switches each at 2 m.
    if (stationType !== "fire") assert.ok(assembly.components.every(c => !c.equipmentId?.startsWith("reon:rsv811-kv-")));
    assert.equal(valves.filter(component => component.line).length, 4);
    assert.equal(valves.filter(component => !component.line).length, stationType === "fire" ? 2 : 0);
    for (const valve of valves) {
      assert.equal(valve.cadSource.path, row.source);
      assert.equal(valve.cadSource.hash, row.sourceHash);
      assert.equal(valve.shape.kind, "mesh");
      assert.equal(valve.shape.modelHash, row.sourceHash);
      assert.equal(valve.meshUrl, undefined, "the normalized mesh has one rendering path");
      near(valve.ports[0].point, [valve.line ? row.length : 0, 0, 0]);
      near(valve.ports[1].point, [valve.line ? 0 : row.length, 0, 0]);
      const controls = assembly.components.filter(component => component.valveControl?.parentId === valve.id);
      assert.deepEqual(controls.map(component => component.valveControl.role), stationType === "fire" ? ["bracket", "switch-1", "switch-2"] : []);
    }
    const before = JSON.stringify(project);
    const exported = cadContents(assembly).instances.filter(instance => instance.equipmentId === id);
    assert.equal(exported.length, valves.length);
    assert.ok(exported.every(instance => instance.geometry.kind === "native" && instance.geometry.hash === row.sourceHash && instance.geometry.source === row.source));
    assert.equal(JSON.stringify(project), before);
  }
});

test("installed REON valves turn around the stem with both joints and mounted controls in their proper frames", () => {
  const { project, assembly, lines } = station("fire", { secondary: true, separators: false });
  const valves = assembly.components.filter(c => c.line && c.equipmentId === "reon:rsv811-red-dn80");
  assert.equal(valves.length, 6);
  assert.deepEqual(new Set(valves.map(c => c.line.side)), new Set(["suction", "discharge"]));
  assert.deepEqual(new Set(valves.map(c => c.line.circuit)), new Set([1, 2]));

  const legacy = structuredClone(assembly);
  for (const valve of valves) {
    assert.ok(valve.line.geometryRevision.includes(REON_VALVE_TURN_REVISION));
    const [nearEnd, farEnd] = valve.ports;
    assert.deepEqual(valve.line.ports, [nearEnd.id, farEnd.id]);
    const original = legacy.components.find(c => c.id === valve.id);
    const stem = model.rotate([0, 0, 1], valve.rotation);
    const direction = model.rotate([-1, 0, 0], valve.rotation);
    const rotation = mountingRotation([1, 0, 0], direction, [0, 0, 1], stem);
    const position = model.worldPoint(valve, nearEnd.point);
    Object.assign(original, {
      position, rotation,
      ports: [{ ...farEnd, id: nearEnd.id }, { ...nearEnd, id: farEnd.id }],
      line: { ...original.line, baseline: { position, rotation }, geometryRevision: original.line.geometryRevision.replace(REON_VALVE_TURN_REVISION, "") },
    });
    near(model.rotate([0, 0, 1], original.rotation), stem);
    near(model.rotate([0, -1, 0], valve.rotation), model.rotate([0, 1, 0], original.rotation));
    for (const port of valve.ports) {
      near(model.portPoint(assembly, {componentId: valve.id, portId: port.id}),
        model.portPoint(legacy, {componentId: valve.id, portId: port.id}));
    }
  }

  const locked = legacy.components.find(c => c.id === valves[0].id);
  const manual = legacy.components.find(c => c.id === valves[1].id);
  locked.locked = true;
  manual.position = model.add(manual.position, [0, 0, 5]);
  const saved = followValveControls(legacy);
  const refreshed = model.refreshModelAssets(saved, project, resources.pumps, profiles, lines);
  const merged = model.mergeAssembly(refreshed, assembly);
  assert.deepEqual(merged.lineJoints, saved.lineJoints);
  for (const valve of valves) {
    const before = saved.components.find(c => c.id === valve.id);
    const hydrated = refreshed.components.find(c => c.id === valve.id);
    assert.deepEqual(hydrated.ports, before.ports);
    const result = merged.components.find(c => c.id === valve.id);
    const expected = valve.id === locked.id || valve.id === manual.id ? before : valve;
    near(result.position, expected.position);
    near(result.rotation, expected.rotation);
    assert.deepEqual(result.ports, expected.ports);
    for (const child of merged.components.filter(c => c.valveControl?.parentId === result.id)) {
      near(child.position, composeValvePose(expected, child.valveControl).position);
    }
  }
});

test("combined domestic and fire jockey branches share the red valve body but only fire pumps receive kits", () => {
  const kitId = reonControlKitId(80);
  for (const type of ["combined", "fire"]) {
    const { project, assembly } = station(type, { secondary: true, separators: false });
    const rows = project.entities["station-spec"].items;
    const kits = rows.filter(row => row.assemblyRole?.endsWith("-limit-switches-kit"));
    assert.deepEqual(kits.map(row => [row.section, row.assemblyRole, row.equipmentId, row.quantity]).sort(), [
      ["discharge", "primary-limit-switches-kit", kitId, 2], ["suction", "primary-limit-switches-kit", kitId, 2],
    ]);
    const cable = electricalKitItems({ next: project, resources: stationResources }).find(item => item.name === "Кабель КПСЭнг(А)-FRLS 1×2×0,5");
    assert.equal(cable.quantity, 16);
    for (const side of ["suction", "discharge"]) {
      const valves = assembly.components.filter(c => c.line?.side === side && c.equipmentId === "reon:rsv811-red-dn80");
      assert.deepEqual(valves.map(c => c.line.circuit).sort(), [1, 1, 2]);
      for (const valve of valves) {
        const controls = assembly.components.filter(c => c.valveControl?.parentId === valve.id);
        assert.deepEqual(controls.map(c => c.valveControl.role), valve.line.circuit === 1 ? ["bracket", "switch-1", "switch-2"] : []);
      }
    }
    assert.equal(assembly.components.filter(c => c.equipmentId === kitId).length, 12);
  }
});

test("previously selected REON kits disappear on recalculation, on opening the saved 3D scene, and from CAD", async () => {
  const { project, assembly, lines } = station("fire", { separators: false });
  const kitId = reonControlKitId(80);
  const oldControls = assembly.components.filter(c => c.equipmentId === kitId);
  assert.equal(oldControls.length, 12);
  const oldIds = new Set(oldControls.map(c => c.id));
  const saved = structuredClone(assembly);
  const marker = { ...structuredClone(oldControls[0]), id: "legacy-pump-kit", locked: true };
  delete marker.valveControl;
  saved.components.push(marker);
  oldIds.add(marker.id);
  const manual = { ...structuredClone(oldControls[0]), id: "manual-control-model", sourceKey: "manual" };
  delete manual.line;
  delete manual.valveControl;
  saved.components.push(manual);
  const equipmentId = "reon:rsv811-red-dn80";
  const valve = saved.components.find(c => c.equipmentId === equipmentId);
  valve.position = [123, 456, 789];
  const entity = { ...project.entities["station-model"], editor: { ...model.emptyEditor(), assembly: saved, selectedId: oldControls[0].id } };
  project.entities["station-model"] = entity;
  project.entities["station-settings"].stationType = "utility";

  const { executeGeometry, GEOMETRY_OPERATION } = await load("node-tools/geometry-nodes");
  const graph = executeGeometry({ id: "geometry", operation: GEOMETRY_OPERATION },
    { enabled: true, data: { project, pumps: resources.pumps }, binding: { value: entity } }, { role: "pro" }).value.geometry.model;
  const reopened = parseProjectConfig(JSON.parse(JSON.stringify(project)), true);
  const recalculated = sync(reopened, stationResources);
  assert.ok(recalculated.entities["station-spec"].items.every(row => row.equipmentId !== kitId));
  for (const editor of [graph.editor, reopened.entities["station-model"].editor]) {
    assert.equal(editor.selectedId, null);
    assert.ok(editor.assembly.components.every(c => !oldIds.has(c.id)));
    assert.ok(editor.assembly.components.some(c => c.id === manual.id));
    assert.deepEqual(editor.assembly.components.find(c => c.id === valve.id).position, valve.position);
  }
  const generated = model.buildAssembly(project, resources.pumps, profiles, lines);
  for (const scene of [generated, model.mergeAssembly(saved, generated), model.refreshModelAssets(saved, project, resources.pumps, profiles, lines)]) {
    assert.ok(scene.components.every(c => !oldIds.has(c.id)));
  }
  const exported = cadContents(saved, project.entities["station-spec"].items, "utility");
  assert.ok(exported.instances.every(c => !oldIds.has(c.componentId)));
  assert.ok(exported.instances.some(c => c.componentId === valve.id));
});

test("substituted valve controls follow arbitrary parent movement and survive scene serialization", () => {
  const { assembly } = station("fire");
  const parent = assembly.components.find(component => component.equipmentId === "reon:rsv811-red-dn80" && !component.line);
  const moved = model.editComponent(assembly, { id: parent.id, patch: { position: [123, 456, 789], rotation: [24, -90, 37] } });
  const restored = model.normalizeEditor(JSON.parse(JSON.stringify({ ...model.emptyEditor(), assembly: moved }))).assembly;
  const restoredParent = restored.components.find(component => component.id === parent.id);
  const children = restored.components.filter(component => component.valveControl?.parentId === parent.id);
  assert.equal(children.length, 3);
  for (const child of children) {
    const expected = composeValvePose(restoredParent, child.valveControl);
    near(child.position, expected.position);
    for (const axis of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) near(model.rotate(axis, child.rotation), model.rotate(axis, expected.rotation));
  }
});

test("asset refresh replaces saved RSV811 meshes on branches and separators while preserving their poses", () => {
  const { project, assembly, lines } = station("fire");
  const row = butterflies.find(row => row.dn === 80);
  const saved = structuredClone(assembly);
  const staleHash = "0".repeat(64);
  const valves = saved.components.filter(component => component.equipmentId === "reon:rsv811-red-dn80");
  const poses = new Map();
  for (const valve of valves) {
    valve.position = model.add(valve.position, [25, 75, 15]);
    valve.rotation = [15, 20, 35];
    valve.shape.modelHash = staleHash;
    valve.shape.meshUrl = `/model-assets/model-${staleHash}-v1.stl`;
    valve.cadSource = { path: "Equipment/Valves/3D/REON/RSV811-DN80.step", hash: staleHash };
    poses.set(valve.id, { position: [...valve.position], rotation: [...valve.rotation] });
  }
  const restored = model.normalizeEditor(JSON.parse(JSON.stringify({ ...model.emptyEditor(), assembly: saved }))).assembly;
  const refreshed = model.refreshModelAssets(restored, project, resources.pumps, profiles, lines);
  const refreshedValves = refreshed.components.filter(component => poses.has(component.id));
  assert.equal(refreshedValves.length, valves.length);
  for (const valve of refreshedValves) {
    near(valve.position, poses.get(valve.id).position);
    near(valve.rotation, poses.get(valve.id).rotation);
    assert.equal(valve.shape.modelHash, row.sourceHash);
    assert.equal(valve.shape.meshUrl, row.meshUrl);
    assert.equal(valve.cadSource.hash, row.sourceHash);
    assert.equal(valve.cadSource.path, row.source);
  }
});

test("legacy native RSV811 staging preserves routed inlet, bore and roll through refresh and merge", () => {
  const legacyModels = [
    { dn: 50, hash: "1a3e2969029b682aead04ef33ce2e6917a998935bffbd6c80da997db6491124a", inlet: [0, 0, 0], outlet: [0, 42, 0], rotation: [25, -10, 37] },
    { dn: 80, hash: "289a55d3e27524cf724b3eb506707be4f997f7836b0f7fdcfd4bf5e689d3cecc", inlet: [-23, 0, 0], outlet: [23, 0, 0], rotation: [15, 20, -25] },
  ];
  for (const legacy of legacyModels) {
    const row = butterflies.find(row => row.dn === legacy.dn);
    const { project, assembly, lines, product } = stagedValve(row);
    const saved = structuredClone(assembly);
    const old = saved.components.find(component => component.equipmentId === product.id);
    delete old.shape;
    old.meshUrl = `/model-assets/model-${legacy.hash}-v1.stl`;
    old.cadSource = { path: `Equipment/Valves/3D/REON/RSV811-DN${legacy.dn}.step`, hash: legacy.hash };
    old.ports = [{ id: "inlet", point: legacy.inlet }, { id: "outlet", point: legacy.outlet }];
    old.position = [123, 456, 789]; old.rotation = legacy.rotation;
    old.hidden = true; old.locked = true; old.opacity = 0.65;
    old.parameters.routeOffset = 17;
    const inlet = model.worldPoint(old, legacy.inlet);
    const oldAxis = model.rotate(model.subtract(legacy.outlet, legacy.inlet), legacy.rotation);
    const axis = oldAxis.map(value => value / Math.hypot(...oldAxis));
    const up = model.rotate([0, 0, 1], legacy.rotation);
    const updates = [
      current => model.refreshModelAssets(current, project, [], { version: 1, profiles: {} }, lines),
      current => model.mergeAssembly(current, assembly),
    ];
    for (const update of updates) {
      const updated = update(saved);
      const valve = updated.components.find(component => component.id === old.id);
      assert.deepEqual(valve.ports.map(port => port.id), ["inlet", "outlet"]);
      near(model.portPoint(updated, { componentId: valve.id, portId: "inlet" }), inlet);
      near(model.rotate([1, 0, 0], valve.rotation), axis);
      near(model.rotate([0, 0, 1], valve.rotation), up);
      near(model.portPoint(updated, { componentId: valve.id, portId: "outlet" }), model.add(inlet, axis.map(value => value * row.length)));
      assert.equal(valve.shape.modelHash, row.sourceHash);
      assert.equal(valve.meshUrl, undefined);
      assert.equal(valve.parameters.length, valve.bounds[3] - valve.bounds[0]);
      assert.equal(valve.parameters.width, valve.bounds[4] - valve.bounds[1]);
      assert.equal(valve.parameters.height, valve.bounds[5] - valve.bounds[2]);
      assert.equal(valve.parameters.routeOffset, 17);
      assert.equal(valve.hidden, true); assert.equal(valve.locked, true); assert.equal(valve.opacity, 0.65);
      const repeated = update(updated).components.find(component => component.id === old.id);
      near(repeated.position, valve.position); near(repeated.rotation, valve.rotation);
    }
  }
});
