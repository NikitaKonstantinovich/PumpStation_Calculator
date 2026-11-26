import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadTs } from "./load-ts.mjs";
import { pump, inputs } from "./fixtures/channel-frame.mjs";

const cad = await loadTs(new URL("../app/cad-export.ts", import.meta.url));
const { calculateChannelFrame } = await loadTs(new URL("../app/frame-calculation/channel.ts", import.meta.url));
const identity = { position: [0, 0, 0], rotation: [0, 0, 0] };
const parameters = { length: 500, width: 300, height: 100, diameter: 60, routeOffset: 0 };
const component = (id, patch = {}) => ({ id, name: id, kind: "equipment", ...identity, hidden: false, locked: false,
  opacity: 1, parameters: { ...parameters }, ports: [], sourceNote: "", ...patch });
const project = components => ({ project: { id: "project", name: "Project", updatedAt: "2026-11-23" },
  entities: { "station-model": { editor: { assembly: { version: 1, sourceFingerprint: "project-only", components } } } } });
const rows = components => cad.cadComponentRows(cad.createCadManifest(project(components)).instances);
const piece = (id, shape, patch = {}) => ({ id, componentId: "catalogue-pipe", name: "Труба Ст20", ...identity,
  role: "tube", source: "catalogue", fidelity: "parametric", ports: [], auxiliary: false, shape, ...patch });
const tube = { kind: "tube", outerMm: 108, innerMm: 100, lengthMm: 223.5 };
function insertion(id, index, patch = {}) {
  return component(id, { name: "Вставка DN100", insertion: { hiddenPieceIds: [], template: { issues: [], geometry: { pieces: [
    piece("tube", tube),
    piece("relay", { kind: "mesh", modelHash: "a".repeat(64) }, { componentId: "relay-rd2", fidelity: "cad",
      name: `Реле давления РД-2Р · напорная вставка · pump-1-CNP:CDM:1100119754-${index}`, position: [50, 0, 50] }),
  ] } } }, ...patch });
}

test("equal insertions share one content identity across pumps, scene IDs and world placements", async () => {
  const first = insertion("insert-a", 0), second = insertion("insert-b", 1, {
    position: [720, -800, 300], rotation: [30, 55, -75], hidden: true,
    parameters: { ...parameters, length: 999, routeOffset: 345 },
  });
  second.insertion.template.geometry.pieces.reverse();
  second.insertion.template.geometry.pieces.forEach(p => { p.id += "-other-scene"; });
  const input = project([first, second]);
  const manifest = cad.createCadManifest(input), before = JSON.stringify(manifest);
  const projectKey = await cad.snapshotKey(manifest.instances);
  const [row] = cad.cadComponentRows(manifest.instances);
  assert.equal(row.quantity, 2);
  assert.equal(row.instances.length, 2);
  assert.equal(row.instances.find(p => p.equipmentId === "relay-rd2").name, "Реле давления РД-2Р");
  assert.equal(row.occurrences.length, 2);
  for (const occurrence of row.occurrences) {
    assert.equal(occurrence.partIds.length, row.instances.length);
    occurrence.partIds.forEach((id, index) => {
      const original = manifest.instances.find(p => p.id === id);
      assert.equal(original.subassembly.id, occurrence.id);
      assert.equal(original.equipmentId, row.instances[index].equipmentId);
      assert.equal(row.instances[index].id, `piece-${index + 1}`);
    });
  }
  assert.equal(row.canonical, cad.cadSnapshotData(row.instances));
  assert.equal(await cad.snapshotKey(row.instances), await cad.digestSnapshot(row.canonical));
  assert.equal(JSON.stringify(manifest), before);
  assert.equal(await cad.snapshotKey(manifest.instances), projectKey);
});

test("geometry, relative pose, quantities and selected product execution cannot alias", () => {
  const original = insertion("one", 0);
  for (const change of [
    c => { c.insertion.template.geometry.pieces[0].shape.lengthMm++; },
    c => { c.insertion.template.geometry.pieces[1].position[0]++; },
    c => { c.insertion.template.geometry.pieces[1].shape.modelHash = "b".repeat(64); },
    c => { c.insertion.template.geometry.pieces[1].componentId = "another-relay"; },
    c => { c.insertion.template.geometry.pieces[0].name = "Труба AISI304"; },
    c => { c.insertion.template.geometry.pieces[0].name = "Болт DIN 933 M10×50"; },
    c => { c.insertion.template.geometry.pieces.pop(); },
  ]) {
    const changed = structuredClone(original); changed.id = "two"; change(changed);
    assert.equal(rows([original, changed]).length, 2);
  }
});

test("collector identities retain manufacturing composition while ignoring branch scene references and list order", () => {
  const branches = [-100, 100].map((x, i) => ({ id: `branch-${i}`, componentId: "pipe-26", name: `Патрубок 1.${i+1}`,
    role: "branch", portId: `pump-1-${i}`, circuit: 1, origin: [x, 0, 0], axis: [0, 0, 1], outerMm: 26, innerMm: 20,
    endMm: 150, calculatedLengthMm: 150, source: "source sheet", joint: "saddle-on-surface" }));
  const first = component("collector-one", { name: "Коллектор", collector: { hiddenPieceIds: [], template: {
    main: { componentId: "pipe-159", lengthMm: 900, outerMm: 159, innerMm: 153, source: "sheet" },
    branches, pieces: [], ports: [], issues: [], assumptions: [],
  } } });
  const second = structuredClone(first); second.id = "collector-two"; second.rotation = [50, 60, 70];
  second.collector.template.branches.reverse();
  second.collector.template.branches.forEach(b => { b.id += "-new"; b.portId += "-new"; b.circuit = 2; b.name = "Другой монтажный номер"; b.source = "other sheet"; });
  const [row] = rows([first, second]);
  assert.equal(row.kind, "collector"); assert.equal(row.quantity, 2); assert.equal(row.instances.length, 3);
  const branch = row.instances.find(p => p.geometry.kind === "collector-branch");
  assert.equal(branch.geometry.branch.role, "branch");
  assert.equal(branch.geometry.branch.id, undefined);
  assert.match(branch.name, /^Патрубок Ø26×3 мм L=150 мм$/);
  second.collector.template.branches[0].role = "instrument";
  assert.equal(rows([first, second]).length, 2);
});

test("calculated channel frames deduplicate with renamed members and reordered holes, preserving drilling", () => {
  const geometry = calculateChannelFrame([pump], inputs).geometry;
  assert.ok(geometry);
  const first = component("frame-a", { kind: "frame", name: "Рама 8П", channelFrame: geometry });
  const second = structuredClone(first); second.id = "frame-b"; second.position = [340, 530, -200]; second.rotation = [10, -65, 130];
  const g = second.channelFrame, names = new Map(g.members.map(m => [m.id, `new-${m.id}`]));
  g.members.reverse(); g.members.forEach(m => { m.id = names.get(m.id); m.name = "Другой монтажный номер"; });
  g.holes.reverse(); g.holes.forEach(h => { h.id += "-new"; h.owner += "-new"; h.memberId = names.get(h.memberId); });
  const [row] = rows([first, second]);
  assert.equal(row.kind, "channel-frame"); assert.equal(row.quantity, 2);
  assert.equal(row.instances.length, geometry.members.length);
  for (const part of row.instances) {
    assert.equal(part.geometry.member.id, "member");
    assert.ok(part.geometry.holes.every(h => h.memberId === "member"));
    assert.doesNotMatch(part.name, /насоса \d/);
  }
  const drilled = g.holes.find(h => h.valid && h.diameterMm);
  assert.ok(drilled); drilled.diameterMm++;
  assert.equal(rows([first, second]).length, 2);
});

test("real native frames enter the frame collection; placeholders remain outside", () => {
  const native = component("native-a", { kind: "frame", name: "Рама проекта A", cadSource: { path: "Equipment/frame.step", hash: "c".repeat(64) } });
  const moved = { ...native, id: "native-b", name: "Рама проекта B", position: [500, 350, -55], rotation: [45, -50, 20] };
  const placeholder = component("placeholder", { kind: "frame" });
  const [row] = rows([native, moved, placeholder]);
  assert.equal(row.kind, "frame"); assert.equal(row.quantity, 2); assert.equal(row.instances[0].name, "Рама");
  const changed = structuredClone(moved); changed.cadSource.hash = "d".repeat(64);
  assert.equal(rows([native, changed]).length, 2);
});

test("child payload and standalone manifest use the same digest and detached project-independent instances", async () => {
  const [row] = rows([insertion("one", 0), insertion("two", 1)]);
  const [build] = await cad.cadComponentBuilds([row]);
  assert.equal(build.snapshotKey, await cad.snapshotKey(build.instances));
  assert.deepEqual(build.occurrences, row.occurrences);
  const manifest = cad.cadComponentManifest(row, build.snapshotKey);
  assert.equal(manifest.projectId, `cad-component/insertion/${build.snapshotKey}`);
  assert.equal(manifest.sourceFingerprint, "");
  assert.equal(await cad.snapshotKey(manifest.instances), build.snapshotKey);
  manifest.instances[0].name = "Changed download copy";
  assert.notEqual(manifest.instances[0].name, row.instances[0].name);
});

test("unknown geometry does not merge distinct dimensions or conflicting channel-hole ownership", () => {
  const owner = { id: "a", name: "Insert", kind: "insertion", transform: cad.cadTransform(identity) };
  const part = { id: "one", componentId: "one", name: "Unknown", detailName: "Unknown", group: "group", hidden: false,
    parameters, geometry: { kind: "unavailable", reason: "Unmapped" }, transform: cad.cadTransform(identity), subassembly: owner };
  assert.equal(cad.cadComponentRows([part, { ...part, id: "two", parameters: { ...parameters, length: 501 }, subassembly: { ...owner, id: "b" } }]).length, 2);
  assert.throws(() => cad.cadComponentRows([{ ...part, geometry: { kind: "channel-member", profile: { name: "8П" }, member: { id: "m", start: 0, end: 100 }, holes: [{ memberId: "other" }] } }]), /другому швеллеру/);
});

test("physical role, hardware execution, finish and material remain part of the component identity", () => {
  const original = cad.createCadManifest(project([insertion("one", 0)])).instances;
  for (const change of [
    p => { p.material = "aisi304"; },
    p => { p.appearance = "metal"; },
    p => { p.geometry.role = "another-physical-role"; },
    p => { p.geometry.hardware = "washer"; p.geometry.nominalMm = 10; },
    p => { p.name = p.detailName = "Болт DIN 933 M10×50 · 8.8 · оцинк."; },
  ]) {
    const second = structuredClone(original);
    for (const part of second) { part.id += "-other"; part.subassembly.id = "two"; }
    change(second[0]);
    assert.equal(cad.cadComponentRows([...original, ...second]).length, 2);
  }
  const hardware = original.map(p => ({ ...p, name: "Болт DIN 933 M10×50 · 8.8", detailName: "Болт DIN 933 M10×50 · 8.8" }));
  const differentGrade = hardware.map(p => ({ ...p, id: p.id + "-other", subassembly: { ...p.subassembly, id: "two" },
    name: "Болт DIN 933 M10×50 · 10.9", detailName: "Болт DIN 933 M10×50 · 10.9" }));
  assert.equal(cad.cadComponentRows([...hardware, ...differentGrade]).length, 2);
});

test("only the source-specific seated gasket library decision affects child identity", async () => {
  const [gasket] = JSON.parse(await readFile(new URL("../data/solidworks-gaskets.json", import.meta.url), "utf8"));
  const line = { id: "line-part", componentId: "line-first-gasket", equipmentId: gasket.equipmentId, name: gasket.name,
    detailName: gasket.name, group: "Circuit", hidden: false, parameters, geometry: { kind: "tube", ...gasket.dimensions },
    transform: cad.cadTransform(identity), subassembly: { id: "one", name: "Insert", kind: "insertion", transform: cad.cadTransform(identity) } };
  const stock = { ...line, id: "stock-part", componentId: "stock-gasket", subassembly: { ...line.subassembly, id: "two" } };
  const separated = cad.cadComponentRows([line, stock]);
  assert.equal(separated.length, 2, "line gasket imports native stock while an unseated ring follows ordinary geometry preparation");
  for (const row of separated) assert.equal(await cad.snapshotKey(row.instances), await cad.digestSnapshot(row.canonical));
  const ordinary = [line, stock].map(p => ({ ...p, equipmentId: "ordinary-tube", name: "Труба", detailName: "Труба" }));
  assert.equal(cad.cadComponentRows(ordinary).length, 1, "scene line/stock origin does not split ordinary equal geometry");
  const before = JSON.parse(cad.cadSnapshotData([line]));
  assert.equal(before[0].libraryVariant, undefined, "the existing project snapshot does not gain child-only metadata");
});
