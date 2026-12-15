import test from "node:test";
import assert from "node:assert/strict";
import { choose, createProject, fixture, sync, rows, resources, load, parseProjectConfig, assessSpecification } from "./fixtures/station-specification.mjs";
const { addValveLimitSwitches, VALVE_LIMIT_SWITCHES_REVISION } = await load("valve-limit-switches");
const { lineSpecParts, field, itemDn } = await load("line-spec-parts");
const { specificationExportRows, specificationCsv } = await load("specification-export");
const db = resources.components;
const valve = dn => db.items.find(item => item.catalogId === "затворы" && /017W.*Красный/i.test(item.family) && itemDn(item) === dn);
function build(dn, items = db.items, selected = valve(dn)) {
  const p = sync(fixture()), out = [];
  const parts = lineSpecParts(out, "suction", "test", p.entities["station-collectors"].suction.configuration, { items }, db.collectorCatalog);
  addValveLimitSwitches(parts, items, "primary", 3, dn, selected);
  return out;
}
test("real Dendor brackets follow valve DN, with two exact TZ-8111 units per valve", () => {
  for (const dn of [50, 65, 80, 100, 125, 150]) {
    const actual = build(dn), [bracket, sensor] = actual;
    assert.equal(actual.length, 2);
    assert.equal(bracket.equipmentId, `кронштейны-001-r000${dn <= 80 ? 5 : 6}`);
    assert.equal(bracket.quantity, 3); assert.equal(bracket.price, dn <= 80 ? 241.75 : 241.15);
    assert.equal(sensor.equipmentId, "кипиа-004-r0028"); assert.equal(sensor.quantity, 6); assert.equal(sensor.price, 957);
    assert.equal(field(db.items.find(item => item.id === sensor.equipmentId), /^Исполнение$/), "TZ 8111");
  }
});

test("DN150 uses the handle price and description; DN200 keeps the gearbox", () => {
  for (const dn of [125, 150, 200]) {
    const p=fixture();
    Object.assign(p.entities['station-settings'], { stationType:'fire' });
    Object.assign(p.entities['station-dn'], { suctionValveDn:dn, dischargeValveDn:dn, connectionType:'flanged', suctionValveType:'butterfly', dischargeValveType:'butterfly', pn:16 });
    const result=sync(p);
    for (const option of ['primarySuctionValve','primaryDischargeValve']) {
      const row=rows(result).find(r=>r.option===option); assert.ok(row);
      const item=db.items.find(i=>i.id===row.equipmentId); assert.ok(item);
      const execution=dn<=150?/рукоятк/i:/редуктор/i;
      assert.match(row.details,execution);
      assert.equal(row.price,item.prices.find(p=>execution.test(p.label)).amount);
    }
  }
});
test("unknown model, DN, missing components and missing prices never restore a flat kit charge", () => {
  for (const selected of [null, { ...valve(65), family: "Затвор другого семейства" }, valve(100)]) {
    const [bracket, sensor] = build(65, db.items, selected);
    assert.equal(bracket.equipmentId, undefined); assert.equal(bracket.price, null);
    assert.equal(sensor.price, 957);
  }
  assert.equal(build(200)[0].price, null);
  for (const id of ["кронштейны-001-r0005", "кипиа-004-r0028"]) {
    assert.ok(build(65, db.items.filter(item => item.id !== id)).some(row => row.price === null));
    assert.equal(build(65, db.items.map(item => item.id === id ? { ...item, prices: [] } : item)).find(row => row.equipmentId === id).price, null);
  }
});

test("two primary RSV811 DN32 valves export two DENDOR brackets and four EKF switches at their catalog prices", async () => {
  const { executeStationCatalog } = await load("node-tools/station-catalog");
  const { specificationItemPresentation } = await load("specification-presentation");
  const pinned = { components: db, collectorCatalog: db.collectorCatalog };
  const catalog = executeStationCatalog({ operation: "engineering.catalog" }, {}, { resources: { station_catalog: pinned } });
  const project = choose(createProject("RSV811 DN32"), "1598", 1, 1);
  choose(project, "1598", 1, 0, true);
  Object.assign(project.entities["station-settings"], { stationType: "combined", inletHead: 10, isolatingValves: false });
  Object.assign(project.entities["station-dn"], {
    connectionType: "flanged", pn: 16, suctionValveDn: 32, dischargeValveDn: 32,
    suctionValveType: "butterfly", dischargeValveType: "butterfly", collectorMaterial: "aisi304",
    suctionCollectorDn: 50, dischargeCollectorDn: 50,
    secondaryConnectionType: "flanged", secondaryPn: 16, secondarySuctionValveDn: 32, secondaryDischargeValveDn: 32,
    secondarySuctionValveType: "butterfly", secondaryDischargeValveType: "butterfly",
  });
  const data = { ...resources, components: catalog.components };
  const result = sync(project, data);
  const all = rows(result);
  assert.ok(all.every(row => !row.assemblyRole?.startsWith("secondary-limit-switches")));
  assert.ok(all.every(row => row.assemblyRole !== "primary-limit-switches-kit"));
  for (const section of ["suction", "discharge"]) {
    const valves = all.find(row => row.option === (section === "suction" ? "primarySuctionValve" : "primaryDischargeValve"));
    assert.equal(valves.equipmentId, "reon:rsv811-red-dn32");
    const controls = all.filter(row => row.section === section && row.assemblyRole?.startsWith("primary-limit-switches-"));
    assert.deepEqual(controls.map(row => [row.equipmentId, row.quantity, row.price]), [
      ["кронштейны-001-r0005", 2, 241.75], ["кипиа-004-r0028", 4, 957],
    ]);
    assert.match(controls[0].details, /RSV811 DN32.*F05.*Ø50/);
    assert.ok(controls.every(row => !specificationItemPresentation(row).hasWarning));
    const exported = specificationExportRows(controls, [{ title: "Обвязка", sections: [{ id: section }] }]);
    assert.deepEqual(exported.filter(row => row.kind === "item").map(row => row.cells.slice(2, 6)), [
      [2, "шт.", 241.75, 483.5], [4, "шт.", 957, 3828],
    ]);
    assert.equal(exported.find(row => row.kind === "group").cells[5], 4311.5);
  }
  const controlsOf = project => rows(project).filter(row => row.assemblyRole?.includes("-limit-switches-"));
  assert.deepEqual(controlsOf(sync(parseProjectConfig(JSON.parse(JSON.stringify(result))), data)), controlsOf(result));
  const old = JSON.parse(JSON.stringify(result).replaceAll(VALVE_LIMIT_SWITCHES_REVISION, "valve-limit-positions-v4-fire-pump-kits"));
  const oldSpec = old.entities["station-spec"];
  oldSpec.items = oldSpec.items.filter(row => row.assemblyRole !== "primary-limit-switches-switch").map(row =>
    row.assemblyRole === "primary-limit-switches-bracket"
      ? { ...row, name: "Комплект РЕОН для RSV811 DN32", assemblyRole: "primary-limit-switches-kit",
          equipmentId: undefined, price: null, unit: "компл.", status: "clarify", technicalStatus: "unverified" }
      : row);
  assert.deepEqual(controlsOf(sync(parseProjectConfig(old), data)), controlsOf(result));
});

test("RSV811 DN25/32 controls use the selected valve and current part cards, including for separating valves", async () => {
  const { reonValveItems } = await load("reon-valves");
  const rowsFor = (dn, items, valve) => {
    const out = [];
    const parts = lineSpecParts(out, "discharge", "test", {}, { items }, db.collectorCatalog);
    addValveLimitSwitches(parts, items, "separator", 1, dn, valve, "reon");
    return out;
  };
  const items = [...db.items, ...reonValveItems];
  const red = dn => reonValveItems.find(item => item.id === `reon:rsv811-red-dn${dn}`);
  for (const dn of [25, 32]) {
    const [bracket, sensor] = rowsFor(dn, items, red(dn));
    assert.deepEqual([bracket.assemblyRole, bracket.equipmentId, bracket.quantity], ["separator-limit-switches-bracket", "кронштейны-001-r0005", 1]);
    assert.deepEqual([sensor.assemblyRole, sensor.equipmentId, sensor.quantity], ["separator-limit-switches-switch", "кипиа-004-r0028", 2]);
  }
  const changed = items.map(item => item.id === "кронштейны-001-r0005"
    ? { ...item, prices: item.prices.map(price => ({ ...price, amount: 260 })) } : item);
  assert.equal(rowsFor(32, changed, red(32))[0].price, 260);
  assert.equal(rowsFor(32, changed.filter(item => item.id !== "кронштейны-001-r0005"), red(32))[0].price, null);
  assert.equal(rowsFor(32, changed.filter(item => item.id !== "кипиа-004-r0028"), red(32))[1].price, null);
  assert.equal(rowsFor(32, items, red(40))[0].price, null);
  const changedMount = { ...red(32), fields: red(32).fields.map(f => f.column === "Крепление, Ø окружности, мм" ? { ...f, value: 70 } : f) };
  assert.equal(rowsFor(32, items, changedMount)[0].price, null);
  const legacy = { ...red(32), fields: red(32).fields.filter(f => !/ISO 5211|Ø окружности/.test(f.column)) };
  assert.equal(rowsFor(32, items, legacy)[0].equipmentId, "кронштейны-001-r0005");
  assert.equal(rowsFor(40, items, red(40))[0].equipmentId, "reon:rsv811-kv-40-80");
});
test("main and separating valves share the same concrete parts through sync, import and export", () => {
  const p = fixture(); Object.assign(p.entities["station-settings"], { stationType: "fire", isolatingValves: true });
  Object.assign(p.entities["station-dn"], { collectorMaterial: "st20", suctionCollectorDn: 100, dischargeCollectorDn: 100, pn: 16 });
  const manual = { position: "99", name: "Ручной комплект заказчика", section: "electrical", quantity: 1, price: 3000, status: "selected", details: "" };
  rows(p).push(manual);
  let result = sync(p);
  const all = rows(result).flatMap(row => row.hydraulicAssembly?.accounting==="assembly" ? row.hydraulicAssembly.parts.map(part => ({ ...part, quantity: part.quantity * row.quantity })) : [row]);
  const switches = all.filter(row => row.assemblyRole?.endsWith("-limit-switches-switch"));
  const brackets = all.filter(row => row.assemblyRole?.endsWith("-limit-switches-bracket"));
  assert.equal(switches.reduce((sum, row) => sum + row.quantity, 0), 20); // 6 main + 4 separating valves.
  assert.equal(brackets.reduce((sum, row) => sum + row.quantity, 0), 10);
  assert.ok(!all.some(row => /^(primary|separator)-limit-switches$/.test(row.assemblyRole ?? "")));
  assert.equal(rows(result).find(row => row.name === manual.name).price, 3000);
  assert.equal(sync(result), result);
  const saved = rows(result); result = sync(parseProjectConfig(JSON.parse(JSON.stringify(result)))); assert.deepEqual(rows(result), saved);
  const exported = specificationExportRows(rows(result), [{ title: "Состав", sections: [{ id: "suction" }, { id: "discharge" }] }], assessSpecification(result));
  const csv = specificationCsv(exported); assert.match(csv, /TZ-8111 PROxima/); assert.match(csv, /Кронштейн концевых выключателей/);
  assert.doesNotMatch(csv, /Комплект концевых выключателей/);
  result.entities["station-settings"].isolatingValves = false;
  const disabled = sync(result);
  assert.ok(!rows(disabled).some(row => row.option === "isolatingValves"));
  assert.equal(rows(disabled).filter(row => row.assemblyRole === "primary-limit-switches-switch").length, 2);
});
