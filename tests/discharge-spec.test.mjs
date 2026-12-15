import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadTs } from "./load-ts.mjs";

const { createProject, parseProjectConfig } = await loadTs(new URL("../app/project-config.ts", import.meta.url));
const { calculateCollector } = await loadTs(new URL("../app/collector-calculations.ts", import.meta.url));
const { synchronizeCollectors } = await loadTs(new URL("../app/collector-project.ts", import.meta.url));
const { dischargeHydraulics } = await loadTs(new URL("../app/dn-defaults.ts", import.meta.url));
const { buildDischargeSpec, selectDischargeInsertion, commonDischargeHead } = await loadTs(new URL("../app/discharge-spec.ts", import.meta.url));
const { suctionCatalogItems } = await loadTs(new URL("../app/suction-catalog.ts", import.meta.url));
const { makeCollectorCatalog } = await loadTs(new URL("../app/collector-catalog.ts", import.meta.url));
const binding = JSON.parse(await readFile(new URL("../public/binding-components.json", import.meta.url), "utf8"));
const catalog = makeCollectorCatalog(binding), database = { ...binding, items: [...binding.items, ...suctionCatalogItems], collectorCatalog: catalog };
const {refreshSuctionSpecification:refresh,buildValveSpecItems}=await loadTs(new URL("../app/station-hydraulic-calculation.ts",import.meta.url));

function fixture({ pumpDn = 80, valveDn = 80, pumpConnection = "flanged", connection = "flanged", pn = 16, material = "st20", type = "utility", count = 3 } = {}) {
  const p = createProject();
  Object.assign(p.entities["station-settings"], { stationType: type, inletHead: 10, dendorValves: true });
  Object.assign(p.entities["system-input"], { selectedPumpId: "manual-test", flowRate: 6, head: 40, staticHead: 0, workingPumpCount: count - 1, reservePumpCount: 1, calculated: true });
  Object.assign(p.entities["station-dn"], { collectorMaterial: material, suctionValveDn: 100, dischargeValveDn: valveDn, connectionType: connection, dischargeValveType: connection === "threaded" ? "ball" : "butterfly", pn,
    pumpDischargePort: { pumpId: "manual-test", dn: pumpDn, connection: pumpConnection, maxPressure: 16, source: "test" },
    pumpSuctionPort: { pumpId: "manual-test", dn: 100, connection: "flanged", source: "different inlet" },
  });
  p.entities["station-collectors"].discharge.overrides = { connection: "flanged", dn: 100 };
  return synchronizeCollectors(p);
}
const field = (name, value) => ({ column: name, headerPath: [name], value });
const rowsOf = p => p.entities["station-spec"].items;
const role = (rows, name) => rows.find(row => row.generatedBy === "discharge-line" && row.assemblyRole === name);
const fill = (p, db = database, force = true) => refresh(synchronizeCollectors(p), db, force);

test("DN200 PN40 CDM nozzles report Ø320/Ø295 in the PN16 specification and retain all priced rods on both sides", async () => {
  const { buildSuctionSpec }=await loadTs(new URL("../app/suction-spec.ts",import.meta.url));
  for (const [family,article,page] of [["185","1100365404",71],["215","1100365420",73]]) {
    const port={dn:200,connection_type:"flanged",layout:"inline_opposed",pn_nominal_bar:40,axis_height_mm:200,
      face_to_face_mm:615,installation_source:"CDM_CDMF_220626.pdf, стр. "+page};
    const pump={id:"CNP:CDM:"+article,model:"CDM"+family+"-1-B",article,manufacturer:"CNP",series:"CDM",type:"vertical_multistage",inlet:port,outlet:port};
    const project=fixture({pumpDn:200,valveDn:200,count:4}),e=project.entities,dn=e["station-dn"];
    e["system-input"].selectedPumpId=pump.id;
    Object.assign(dn,{suctionValveDn:200,suctionValveType:"butterfly",pumpDischargePort:{...dn.pumpDischargePort,pumpId:pump.id},
      pumpSuctionPort:{...dn.pumpDischargePort,pumpId:pump.id}});
    const current=synchronizeCollectors(project),settings=current.entities["station-settings"];
    const valves=buildValveSpecItems(database,dn,e["system-input"],e["system-input-2"],settings,"st20");
    for(const [compute,role] of [[buildSuctionSpec,"primary-valve-fasteners"],[buildDischargeSpec,"primary-check-fasteners"]]){
      const rows=compute(current,database,catalog,valves,[pump]);
      const rod=rows.find(r=>r.assemblyRole===role+"-studs"||r.assemblyRole===role+"-bolts");
      assert.ok(rod,JSON.stringify(rows.map(r=>[r.assemblyRole,r.details])));
      assert.match(rod.details,/PN40.*Ø320.*PN16.*Ø295/);
      assert.equal(rod.quantity,48);assert.ok(rod.price>0);assert.equal(rod.status,"confirmation");
      assert.ok(rows.some(r=>r.assemblyRole===role+"-nuts" && r.price>0));
    }
  }
});

test("vibration option refreshes both lines without legacy duplicates and survives reload and count changes", () => {
  const p = fixture();
  p.entities["station-settings"].vibrationCompensators = true;
  const manual = { position: "04.90", section: "discharge", option: "vibrationCompensators", name: "Виброкомпенсатор заказчика", details: "Ручной подбор", quantity: 1, price: 1234, status: "selected" };
  rowsOf(p).push(manual, { position: "04.03", name: "Вставка гибкая", details: "Виброкомпенсатор, фланцевая", quantity: 3, unit: "шт.", price: null, description: "Компенсация вибраций", section: "discharge", option: "vibrationCompensators", status: "clarify" });
  delete p.entities["station-spec"].identityVersion;
  let filled = fill(parseProjectConfig(p));
  const automatic = project => rowsOf(project).filter(row => row.assemblyRole?.endsWith("vibration-compensator"));
  assert.equal(automatic(filled).length, 2);
  assert.ok(rowsOf(filled).some(row => row.name === manual.name));
  assert.ok(!rowsOf(filled).some(row => row.name === "Вставка гибкая"));
  assert.deepEqual(rowsOf(fill(filled)), rowsOf(filled));
  filled = fill(parseProjectConfig(JSON.parse(JSON.stringify(filled))), database, false);
  assert.equal(automatic(filled).length, 2);
  assert.ok(automatic(filled).every(row => row.selectedPn === 16));
  filled.entities["system-input"].workingPumpCount = 3;
  filled = fill(filled, database, false);
  assert.ok(automatic(filled).every(row => row.quantity === 4));
  filled.entities["station-settings"].vibrationCompensators = false;
  filled = fill(filled, database, false);
  assert.equal(automatic(filled).length, 0);
  assert.ok(rowsOf(filled).every(row => !row.assemblyRole?.includes("vibration")));
  assert.ok(rowsOf(filled).some(row => row.name === manual.name));
  assert.equal(role(rowsOf(filled), "primary-pump-insertion"), undefined);
});

function build(p, db = database) {
  const e = p.entities;
  const valves = buildValveSpecItems(db, e["station-dn"], e["system-input"], e["system-input-2"], e["station-settings"], e["station-collectors"].discharge.configuration.material);
  return buildDischargeSpec(p, db, db.collectorCatalog, valves);
}
function secondCircuit(p, { dn = 40, pn = 16, count = 2, connection = "threaded" } = {}) {
  Object.assign(p.entities["system-input-2"], { selectedPumpId: "secondary-test", flowRate: 4, head: 60, workingPumpCount: count - 1, reservePumpCount: 1, calculated: true });
  Object.assign(p.entities["station-dn"], { secondaryDischargeValveDn: dn, secondarySuctionValveDn: dn, secondaryPn: pn, secondaryConnectionType: connection, secondaryDischargeValveType: connection === "threaded" ? "ball" : "butterfly", secondaryPumpDischargePort: { pumpId: "secondary-test", dn, connection, source: "test 2" } });
  return synchronizeCollectors(p);
}

test("a floor tank replaces one between-valve fitting on the last active pump only", () => {
  for (const connection of ["flanged","threaded"]) {
    const spool = connection === "flanged" ? "between-valves-insertion" : "between-valves-nipple";
    const size = connection === "flanged" ? 80 : 40;
    for (const count of [1, 3]) {
      const p = fixture({count, pumpDn:size, valveDn:size, pumpConnection:connection, connection});
      for (const [enabled, volume] of [[true,50],[true,8],[true,100],[false,100]]) {
        Object.assign(p.entities["station-settings"], {membraneTank:enabled, membraneTankVolume:volume});
        const rows = build(synchronizeCollectors(p));
        const expected = enabled && volume >= 50 ? 1 : 0;
        const tankRows = rows.filter(row => row.insertionRequirement?.tankConnection);
        assert.equal(tankRows.length, expected);
        if (expected) {
          assert.equal(tankRows[0].quantity, 1);
          assert.equal(tankRows[0].pumpPlacement, "last");
          assert.match(tankRows[0].name, / t$/);
          assert.match(tankRows[0].details, /боковой сгон DN25/);
          assert.equal(tankRows[0].price, null, "a plain fitting cannot supply a tank takeoff");
        }
        assert.equal(role(rows,`primary-${spool}`)?.quantity ?? 0, count - expected);
        assert.ok(rows.every(row => row.quantity > 0));
      }
    }
  }
  const p = secondCircuit(fixture({type:"combined"}), {dn:80,connection:"flanged",count:2});
  Object.assign(p.entities["station-settings"], {membraneTank:true,membraneTankVolume:80});
  const rows = build(synchronizeCollectors(p));
  assert.deepEqual(rows.filter(row => row.insertionRequirement?.tankConnection).map(row => [row.assemblyRole,row.quantity]), [["secondary-tank-between-valves-insertion",1]]);
  assert.equal(role(rows,"primary-between-valves-insertion").quantity, 3);
  assert.equal(role(rows,"secondary-between-valves-insertion").quantity, 1);
});

test("DN25 threaded secondary follows the pump-to-collector order on both lines and puts the tank union only on the branch that needs it", async () => {
  const {lineEntries} = await loadTs(new URL("../app/model-editor/line-assembly.ts",import.meta.url));
  const p = secondCircuit(fixture({type:"combined"}), {dn:25, connection:"threaded", count:2});
  p.entities["system-input-2"].staticHead = 0;
  Object.assign(p.entities["station-settings"], {membraneTank:true, membraneTankVolume:80, vibrationCompensators:false});
  const dn = p.entities["station-dn"];
  dn.secondaryPumpSuctionPort = {...dn.secondaryPumpDischargePort};
  for (const connection of ["flanged","threaded"]) {
    dn.secondaryPumpSuctionPort.connection = dn.secondaryPumpDischargePort.connection = connection;
    const project = fill(p), rows = rowsOf(project);
    const series = (side,last) => lineEntries(rows,"secondary",side,2,undefined,last)
      .filter(e=>!e.auxiliary).map(e=>e.row.assemblyRole ?? e.row.option)
      .filter(key=>/-(?:adapter|pump-nipple|union|between-valves-insertion|between-valves-nipple|valve-union)$/.test(key) || /^secondary(?:Check|Suction|Discharge)Valve$/.test(key));
    const start = connection === "flanged" ? ["secondary-adapter"] : ["secondary-union","secondary-pump-nipple"];
    assert.deepEqual(series("suction",true), [...start,"secondarySuctionValve"]);
    assert.deepEqual(series("discharge",false), [...start,"secondaryCheckValve","secondary-between-valves-nipple","secondaryDischargeValve"]);
    assert.deepEqual(series("discharge",true), [...start,"secondaryCheckValve","secondary-tank-between-valves-insertion",
      ...(connection === "flanged" ? ["secondary-tank-valve-union"] : []),"secondaryDischargeValve"]);
    for (const option of ["secondarySuctionValve","secondaryDischargeValve"])
      assert.match(rows.find(r=>r.option===option).name,/LD Pride 47\.25/);
    if (connection === "flanged") {
      const union = role(rows,"secondary-tank-valve-union");
      assert.equal(union.equipmentId,"suction-table:union-valtec-25");
      assert.equal(union.quantity,1);
      assert.equal(union.pumpPlacement,"last");
    }
  }
});

test("both secondary CDM3-10 nozzles select four priced M12×55 bolts with the measured pump seat", async () => {
  const pumps = JSON.parse(await readFile(new URL("../public/pumps.json", import.meta.url), "utf8"));
  const modern = JSON.parse(await readFile(new URL("../data/prepared-pump-cad-models.json", import.meta.url), "utf8")).models;
  const id = "CNP:CDM:1100092239", entry = modern[id];
  const pump = { ...pumps.find(p => p.id === "95"), id, article: entry.article, execution: entry.execution,
    power: entry.powerKw, frequencyHz: entry.frequencyHz };
  const hardware = JSON.parse(await readFile(new URL("../data/frame-fasteners-import.json", import.meta.url), "utf8")).items;
  const { catalog: insertCatalog, component, generateInsertCalculations } = await import("./fixtures/station-insertions.mjs");
  const adapter = generateInsertCalculations({ dnFrom: 25, dnTo: 25, materials: ["st20"], withSensorNipple: false,
    includeEccentric: false }, insertCatalog).find(c => c.pn === 16 && c.leftConnection === "threaded" && c.rightConnection === "flanged");
  const db = { ...database, items: [...database.items, ...hardware, component(adapter, "dn25-pump-adapter")] };
  const p = secondCircuit(fixture({ type: "combined" }), { dn: 25, count: 1 });
  Object.assign(p.entities["system-input-2"], { selectedPumpId: id, workingPumpCount: 1, reservePumpCount: 0, staticHead: 0 });
  const port = { pumpId: id, dn: 25, connection: "flanged", maxPressure: 25, source: "CDM3-10" };
  Object.assign(p.entities["station-dn"], { secondaryPumpSuctionPort: port, secondaryPumpDischargePort: port });
  const rows = rowsOf(refresh(synchronizeCollectors(p), db, true, [pump], true));
  for (const side of ["suction", "discharge"]) {
    const group = kind => rows.find(r => r.section === side && r.assemblyRole === "secondary-pump-fasteners-" + kind);
    const bolt = group("bolts");
    assert.equal(bolt.equipmentId, "frame-hardware-bolt-m12-55");
    assert.ok(bolt.price > 0);
    assert.match(bolt.description, /опоры крепежа 18 мм/);
    assert.match(bolt.description, /Со стороны вставки до опоры крепежа 16 мм/);
    for (const kind of ["bolts", "nuts", "washers"]) assert.equal(group(kind).quantity, 4);
  }
});

test("missing 017W bolts use priced studs and two nuts and washers for every regular and last-pump discharging valve", () => {
  const p = fixture({ pumpDn: 150, valveDn: 150, material: "aisi304" });
  Object.assign(p.entities["station-settings"], { membraneTank: true, membraneTankVolume: 80 });
  const db = { ...database, items: database.items.filter(item => !item.fields.some(field => /^Болт /.test(String(field.value)))) };
  const rows = build(synchronizeCollectors(p), db);
  for (const [prefix, pumps] of [["primary", 2], ["primary-tank", 1]]) {
    const joint = kind => role(rows, `${prefix}-valve-fasteners-${kind}`);
    const studs = joint("studs");
    assert.match(studs.name, /Шпилька/);
    assert.equal(studs.quantity, 8 * pumps);
    assert.ok(studs.price > 0);
    assert.equal(joint("nuts").quantity, 2 * studs.quantity);
    assert.equal(joint("washers").quantity, 2 * studs.quantity);
    assert.equal(joint("bolts"), undefined);
  }
});

test("each flanged pump has one separate valve spacer, two spacer flanges and distinct bolt stacks", () => {
  const rows = build(fixture());
  const spacer = role(rows, "primary-between-valves-insertion");
  assert.equal(rows.filter(row => row.assemblyRole === spacer.assemblyRole).length, 1);
  assert.equal(spacer.quantity, 3); assert.equal(spacer.price, 4140);
  assert.match(spacer.details, /обратный клапан → вставка → затвор/);
  assert.equal(role(rows, "primary-pump-insertion"), undefined);
  assert.equal(role(rows, "primary-between-valves-flanges-weldFlange").quantity, 6);
  assert.equal(rows.filter(row => /flange/.test(row.assemblyRole)).reduce((sum, row) => sum + row.quantity, 0), 6);
  assert.equal(role(rows, "primary-pump-gasket"), undefined);
  assert.equal(role(rows, "primary-check-gaskets").quantity, 6);
  assert.equal(role(rows, "primary-valve-gaskets"), undefined);
  assert.equal(role(rows, "primary-check-fasteners-studs").quantity, 24);
  for (const kind of ["nuts", "washers"]) assert.equal(role(rows, `primary-check-fasteners-${kind}`).quantity, 48);
  assert.match(role(rows, "primary-check-fasteners-studs").name, /Шпилька/);
  assert.ok(role(rows, "primary-check-fasteners-studs").price > 0);
  assert.match(role(rows, "primary-valve-fasteners-bolts").name, /М16х115/);
  assert.match(role(rows, "primary-check-fasteners-studs").description, /фланца насоса/);
  assert.equal(role(rows, "network-gaskets").quantity, 2);
  assert.ok(rows.every(row => row.section === "discharge" && /^04\./.test(row.position)));
});

test("insertion table respects DN, PN, material and never invents length or price", () => {
  for (const material of ["st20", "aisi304"]) {
    const row = role(build(fixture({ material })), "primary-between-valves-insertion");
    assert.equal(row.price, material === "aisi304" ? null : 4140); assert.equal(row.status, "clarify");
    assert.match(row.description, /Предварительный вариант/);
    assert.equal(row.technicalStatus,"unverified");
    assert.doesNotMatch(row.details, /L\s*=|\d+ мм/);
  }
  for (const options of [{ pn: 25 }, { pumpDn: 50, valveDn: 50 }, { pumpDn: 300, valveDn: 300 }]) {
    const row = role(build(fixture(options)), "primary-between-valves-insertion");
    assert.equal(row.price, null); assert.equal(row.status, "clarify");
    assert.match(row.description, /изделие не найдено/);
  }
  const exact = structuredClone(suctionCatalogItems.find(item => item.id === "suction-table:ff-80"));
  exact.fields.push(field("Материал", "AISI 304"));
  assert.equal(selectDischargeInsertion([exact], 80, 16, "aisi304").item.id, exact.id);
  assert.equal(selectDischargeInsertion([exact], 80, 16, "st20").item, undefined);
  assert.equal(selectDischargeInsertion([exact], 80, 25, "aisi304").item, undefined);
});

test("pump outlet and valve DN select the reducer independently of the inlet", () => {
  const p = fixture({ pumpDn: 65 }), rows = build(p);
  const reducer = role(rows, "primary-reducer");
  assert.match(reducer.name, /DN80–65/); assert.ok(reducer.price > 0);
  assert.match(role(rows, "primary-pump-flange-weldFlange").details, /DN65/);
  assert.match(role(rows, "primary-between-valves-insertion").name, /DN80/);
  assert.equal(role(rows, "primary-pump-insertion"), undefined);
  assert.match(role(build(fixture({ pumpDn: 100 })), "primary-error").details, /больше DN арматуры/);
});

test("threaded pump uses a union and two nipples with six sealed joints and no FF spacer", () => {
  const p = fixture({ pumpDn: 25, valveDn: 50, connection: "threaded", pumpConnection: "threaded" });
  const rows = build(p), h = dischargeHydraulics(p.entities["station-dn"], p.entities["system-input"], p.entities["station-settings"]);
  assert.equal(h.dn, 25); assert.equal(h.locked, true);
  assert.equal(p.entities["station-collectors"].discharge.configuration.primary.dn, 25);
  assert.equal(role(rows, "primary-union").equipmentId, "suction-table:union-valtec-25");
  assert.equal(role(rows, "primary-pump-nipple").equipmentId, "резьбовые-фитинги-001-r0218");
  assert.equal(role(rows, "primary-pump-nipple").quantity, 3);
  assert.equal(role(rows, "primary-between-valves-nipple").price, 145.18);
  assert.equal(role(rows, "primary-between-valves-nipple").quantity, 3);
  assert.equal(role(rows, "primary-flax").quantity, 1.8); assert.equal(role(rows, "primary-flax").price, 51.5);
  assert.ok(!rows.some(row => /insertion|primary.*flange|primary.*gasket/.test(row.assemblyRole)));
  const filled = rowsOf(fill(p));
  assert.match(filled.find(row => row.option === "primaryCheckValve").details, /DN25/);
  assert.match(filled.find(row => row.option === "primaryDischargeValve").details, /DN25/);
});

test("automatic nipple selection uses the CAD-linked catalogue row and its pressure limit", async () => {
  const { selectStraightThreadedNipple } = await loadTs(new URL("../app/line-vibration.ts", import.meta.url));
  for (const [dn, position, maxPn] of [[15, 216, 40], [20, 217, 40], [25, 218, 40], [32, 219, 25], [40, 220, 25], [50, 221, 25]]) {
    const item = database.items.find(row => row.id === `резьбовые-фитинги-001-r0${position}`);
    const other = { ...item, id: "alternative-nipple" };
    assert.equal(selectStraightThreadedNipple([other, item], dn, maxPn), item);
    assert.equal(selectStraightThreadedNipple([other, item], dn, maxPn + 1), undefined);
    assert.equal(selectStraightThreadedNipple([other], dn, 16), undefined);
    const lower = { ...item, fields: [...item.fields, field("PN", 16)] };
    assert.equal(selectStraightThreadedNipple([lower], dn, 25), undefined);
  }
});

test("mixed connections orient RF correctly and account for actual threaded joints", () => {
  const threaded = build(fixture({ pumpDn: 40, valveDn: 40, connection: "threaded" }));
  assert.equal(role(threaded, "primary-adapter").equipmentId, undefined);
  assert.equal(role(threaded, "primary-adapter").price, null);
  assert.equal(role(threaded, "primary-pump-nipple"), undefined);
  assert.equal(role(threaded, "primary-between-valves-nipple").equipmentId, "резьбовые-фитинги-001-r0220");
  assert.equal(role(threaded, "primary-flax").quantity, 1.2);
  assert.equal(role(threaded, "primary-pump-gasket").quantity, 3);
  assert.equal(role(threaded, "primary-between-valves-insertion"), undefined);
  const flanged = build(fixture({ pumpDn: 40, valveDn: 40, pumpConnection: "threaded", type: "fire" }));
  assert.match(role(flanged, "primary-adapter").details, /резьбой к насосу/);
  assert.equal(role(flanged, "primary-flax").quantity, .3);
  assert.equal(role(flanged, "primary-between-valves-insertion").quantity, 3);
  assert.equal(role(flanged, "primary-limit-switches-bracket").quantity, 3);
  assert.equal(role(flanged, "primary-limit-switches-switch").quantity, 6);
  assert.equal(role(flanged, "primary-limit-switches"), undefined);
});

test("each wafer thickness independently controls its bolt length", () => {
  const withLength = length => ({ ...database, items: database.items.map(item => /межфланц/i.test(item.family) ? { ...item, family: "Клапан межфланцевый тестовый PN16", fields: [...item.fields, field("Производитель", "Дендор"), field("Строительная длина, мм", length)] } : item) });
  const short = build(fixture({ pumpDn: 65 }), withLength(30)), long = build(fixture({ pumpDn: 65 }), withLength(50));
  const boltLength = rows => { const row=role(rows, "primary-check-fasteners-bolts"); assert.ok(row.equipmentId, JSON.stringify(row)); return Number(row.name.match(/[хx](\d+)/)[1]); };
  assert.ok(boltLength(long) > boltLength(short));
  assert.equal(role(long, "primary-valve-fasteners-bolts").equipmentId, role(short, "primary-valve-fasteners-bolts").equipmentId);
  const row = role(long, "primary-check-fasteners-bolts");
  assert.ok(boltLength(long) >= Number(row.details.match(/не менее ([\d.]+)/)[1]));
  assert.ok(row.price < 1000, "piece price, not kilogram price");
  const fallback = role(build(fixture({ pumpDn: 65 }), withLength(100)), "primary-check-fasteners-studs");
  assert.ok(fallback.price > 0, "a longer wafer body uses a priced stud when the bolt is unavailable");
});

test("integral flanged check uses two joints; its flange thickness controls bolts", () => {
  const db = { ...database, items: database.items.filter(item => !/межфланц/i.test(item.family)).map(item => /012F/.test(item.family) ? { ...item, fields: [...item.fields, field("Толщина фланца, мм", 30)] } : item) };
  const rows = build(fixture(), db);
  assert.equal(role(rows, "primary-check-fasteners-bolts").quantity, 24);
  assert.equal(role(rows, "primary-check-pump-fasteners-bolts").quantity, 24);
  assert.ok(role(rows, "primary-check-pump-fasteners-bolts").price > 0);
  assert.equal(role(rows, "primary-check-pump-fasteners-bolts").equipmentId, role(rows, "primary-check-fasteners-bolts").equipmentId);
  assert.equal(role(rows, "primary-check-gaskets").quantity, 6);
  assert.ok(role(rows, "primary-check-fasteners-bolts").price > 0);
  const unknown = { ...db, items: db.items.map(item => ({ ...item, family: item.family.replace("012F", "XYZ"), fields: item.fields.filter(f => f.headerPath.at(-1) !== "Толщина фланца, мм") })) };
  assert.equal(role(build(fixture(), unknown), "primary-check-fasteners-bolts").price, null);
});

test("second circuit has independent counts, DN, PN and connection; network parts remain per collector", () => {
  for (const type of ["combined", "fire"]) {
    const p = fixture({ type }); p.entities["station-settings"].jockeyPump = true;
    let rows = build(secondCircuit(p));
    assert.equal(role(rows, "primary-between-valves-insertion").quantity, 3);
    assert.equal(role(rows, "secondary-between-valves-insertion"), undefined);
    assert.equal(role(rows, "secondary-pump-nipple").quantity, 2);
    assert.equal(role(rows, "secondary-between-valves-nipple").quantity, 2);
    assert.equal(role(rows, "secondary-flax").quantity, 1.2);
    rows = build(secondCircuit(p, { dn: 100, count: 4, pn: 25, connection: "flanged" }));
    const second = role(rows, "secondary-between-valves-insertion");
    assert.equal(second.quantity, 4); assert.equal(second.price, null); assert.match(second.details, /DN|PN25/);
    assert.equal(role(rows, "secondary-between-valves-flanges-weldFlange").quantity, 8);
    assert.equal(role(rows, "network-gaskets").quantity, 2);
    assert.equal(role(rows, "secondary-limit-switches"), undefined);
  }
});

test("missing components keep visible unresolved rows, including washers", () => {
  const db = { items: [], collectorCatalog: { ...catalog, components: [] } };
  const rows = build(fixture(), db);
  for (const key of ["primary-between-valves-flanges-weldFlange", "primary-check-fasteners-bolts", "primary-check-fasteners-nuts", "primary-check-fasteners-washers", "primary-check-gaskets"]) {
    assert.equal(role(rows, key).status, "clarify"); assert.equal(role(rows, key).price, null);
  }
  const p = fixture({ material: "aisi304" }), stainless = build(p);
  assert.equal(role(stainless, "primary-between-valves-flanges-collar").quantity, 6);
  assert.equal(role(stainless, "primary-between-valves-flanges-looseFlange"), undefined);
  assert.equal(role(stainless, "primary-between-valves-insertion").price, null);
  assert.match(role(stainless, "primary-between-valves-insertion").technicalNotes.join(" "), /Свободные фланцы должны входить/);
  assert.ok(role(stainless, "primary-valve-fasteners-bolts").price > 0);
  const missingThickness = structuredClone(database);
  for (const item of missingThickness.items) if (item.id.startsWith("фланцы-006-")) {
    item.fields = item.fields.filter(value => value.column !== "CALC_FLANGE_B");
  }
  assert.equal(role(build(p, missingThickness), "primary-valve-fasteners-bolts").price, null, "missing stainless thickness must not fall back to steel");
});

test("adopted DN65 PN16 loose flange uses eight fasteners per valve on discharge", () => {
  const rows = build(fixture({ pumpDn: 65, valveDn: 65, material: "aisi304" }));
  assert.equal(role(rows, "primary-valve-fasteners-bolts").quantity, 24);
  assert.equal(role(rows, "primary-valve-fasteners-nuts").quantity, 24);
});

test("full workspace automatically fills ECH projects despite false or absent legacy flags", () => {
  for (const flag of [false, undefined]) {
    let p = createProject();
    p.entities["station-settings"].pressureChecksEnabled = true;
    Object.assign(p.entities["system-input"], { selectedPumpId: "nu-b1879e1e3807d907", selectedPumpModel: "Aquastrong ECH10-30", flowRate: 21, head: 18, staticHead: 0, workingPumpCount: 2, reservePumpCount: 1, calculated: true });
    Object.assign(p.entities["station-dn"], { suctionCollectorDn: 65, dischargeCollectorDn: 65 });
    p.entities["station-spec"].autoHydraulics = flag;
    const manual = { position: "99.01", name: "Ручная позиция", details: "Сохранить", quantity: 2, unit: "шт.", price: 123, description: "Добавлено вручную", section: "electrical", status: "selected" };
    p.entities["station-spec"].items.push(manual);
    p.entities["station-model"].view = { rotation: 27, zoom: 1.2 };
    p = parseProjectConfig(JSON.parse(JSON.stringify(p)));
    const model = structuredClone(p.entities["station-model"]);
    // Initial opening/catalogue load: no force and no previously generated rows.
    p = refresh(synchronizeCollectors(p), database);
    assert.equal(p.entities["station-spec"].autoHydraulics, true);
    for (const [option, dn] of [["primarySuctionValve", 40], ["primaryDischargeValve", 32], ["primaryCheckValve", 32]]) {
      const row = rowsOf(p).find(row => row.option === option);
      assert.equal(row.quantity, 3); assert.ok(row.equipmentId);
      if (option === "primaryCheckValve") {
        assert.equal(row.equipmentId, "suction-table:check-library-32-pn16");
        assert.equal(row.price, null);
        assert.equal(row.status, "clarify");
      } else assert.ok(row.price > 0);
      assert.match(row.details, new RegExp(`DN${dn}.*[Рр]езьбовое`));
      assert.doesNotMatch(row.name, /Затвор дисковый/);
    }
    assert.ok(rowsOf(p).some(row => row.generatedBy === "suction-line"));
    assert.ok(rowsOf(p).some(row => row.generatedBy === "discharge-line"));
    assert.deepEqual(rowsOf(p).find(row => row.position === manual.position), { ...manual, option: undefined });
    assert.deepEqual(p.entities["station-model"], model);
    assert.equal(refresh(p, database), p);
    const reopened = refresh(parseProjectConfig(JSON.parse(JSON.stringify(p))), database);
    assert.deepEqual(rowsOf(reopened), rowsOf(p));
    p.entities["system-input"].workingPumpCount = 3;
    const changed = refresh(synchronizeCollectors(p), database);
    for (const option of ["primarySuctionValve", "primaryDischargeValve", "primaryCheckValve"]) assert.equal(rowsOf(changed).find(row => row.option === option).quantity, 4);
  }
});

test("full autofill waits for the working point and catalogue, then clears invalidated generated lines", () => {
  const draft = createProject();
  const untouched = refresh(synchronizeCollectors(draft), database);
  assert.ok(!rowsOf(untouched).some(row => ["suction-line", "discharge-line"].includes(row.generatedBy)));
  let p = fixture();
  p.entities["station-spec"].autoHydraulics = false;
  const waiting = refresh(p);
  assert.ok(!rowsOf(waiting).some(row => ["suction-line", "discharge-line"].includes(row.generatedBy)));
  const ready = refresh(waiting, database);
  assert.ok(rowsOf(ready).some(row => ["suction-line", "discharge-line"].includes(row.generatedBy)));
  const manual = { position: "99.01", name: "Ручная позиция", details: "", quantity: 1, unit: "шт.", price: 10, description: "", section: "electrical", status: "selected" };
  ready.entities["station-spec"].items.push(manual);
  ready.entities["system-input"].calculated = false;
  p = refresh(synchronizeCollectors(ready), database);
  assert.ok(!rowsOf(p).some(row => ["suction-line", "discharge-line"].includes(row.generatedBy)));
  assert.deepEqual(rowsOf(p).find(row => row.position === manual.position), { ...manual, option: undefined });
});

test("repeat fill, parameter changes and reload replace generated rows and preserve manual positions", () => {
  let p = fixture();
  const manual = { position: "04.99", name: "Вставка ФФ DN80 ручная", details: "Особое исполнение", quantity: 7, unit: "шт.", price: 123, description: "Добавлено вручную", section: "discharge", status: "selected" };
  p.entities["station-spec"].items.push(manual);
  for (const options of [{ count: 3, dn: 80, pn: 16, material: "st20" }, { count: 5, dn: 100, pn: 25, material: "aisi304" }, { count: 2, dn: 65, pn: 16, material: "st20" }]) {
    Object.assign(p.entities["system-input"], { reservePumpCount: 1, workingPumpCount: options.count - 1 });
    Object.assign(p.entities["station-dn"], { dischargeValveDn: options.dn, pn: options.pn, collectorMaterial: options.material });
    p.entities["station-dn"].pumpDischargePort.dn = options.dn;
    for (let i = 0; i < 3; i++) {
      p = fill(p); const rows = rowsOf(p), generated = rows.filter(row => row.generatedBy === "discharge-line");
      assert.equal(new Set(generated.map(row => row.assemblyRole)).size, generated.length);
      assert.equal(role(rows, "primary-between-valves-insertion").quantity, options.count);
      assert.equal(rows.filter(row => row.option === "dischargeCollector").length, 1);
      assert.equal(rows.filter(row => row.option === "primaryCheckValve").length, 1);
      assert.equal(rows.find(row => row.option === "primaryDischargeValve").quantity, options.count);
      assert.equal(rows.find(row => row.name === manual.name).price, manual.price);
      assert.equal(rows.find(row => row.name === manual.name).quantity, manual.quantity);
      assert.equal(refresh(p, database), p, "unchanged refresh returns the original project");
      assert.deepEqual(fill(p), p);
      p = parseProjectConfig(JSON.parse(JSON.stringify(p)));
    }
  }
  p.entities["system-input"].selectedPumpId = "new-pump-without-port";
  p = fill(p); assert.ok(role(rowsOf(p), "primary-error"));
  assert.equal(role(rowsOf(p), "primary-between-valves-insertion"), undefined);
});

test("disabling or invalidating the second circuit removes its generated rows", () => {
  let p = fill(secondCircuit(fixture({ type: "combined" }), { dn: 100, connection: "flanged" }));
  assert.equal(role(rowsOf(p), "secondary-between-valves-insertion").quantity, 2);
  p.entities["system-input-2"].calculated = false;
  p = fill(p); assert.ok(!rowsOf(p).some(row => row.generatedBy === "discharge-line" && row.assemblyRole.startsWith("secondary")));
  p.entities["station-settings"].stationType = "utility";
  p = fill(p); assert.ok(!rowsOf(p).some(row => row.option === "secondaryCheckValve"));
});

test("outlet pressure and instruments use inlet plus pump head, independently for each circuit", () => {
  let p = secondCircuit(fixture({ type: "combined" }), { dn: 80, connection: "flanged" });
  p.entities["station-settings"].pressureChecksEnabled = true;
  p.entities["system-input"].head = 200; p.entities["system-input-2"].head = 30;
  p = fill(p); let rows = rowsOf(p);
  assert.equal(commonDischargeHead(p), 210);
  assert.equal(role(rows, "primary-between-valves-insertion").dischargePressureCheck.checks[0].status, "exceeded");
  assert.equal(role(rows, "primary-between-valves-insertion").status, "clarify", "material warning remains unresolved");
  assert.equal(role(rows, "secondary-between-valves-insertion").dischargePressureCheck.checks[0].status, "within-limit");
  assert.equal(rows.find(row => row.option === "dischargeCollector").dischargePressureCheck.checks[0].status, "exceeded");
  assert.match(role(rows, "gauge").details, /Напор на выходе 210 м/);
  assert.equal(role(rows, "gauge").quantity, 2);
  p.entities["system-input"].head = 30;
  p = fill(p); rows = rowsOf(p);
  assert.equal(role(rows, "primary-between-valves-insertion").dischargePressureCheck.checks[0].status, "within-limit");
  assert.match(role(rows, "gauge").details, /Напор на выходе 40 м/);
  assert.doesNotMatch(role(rows, "gauge").details, /учтено разрежение/);
  p.entities["station-settings"].inletHead = null;
  p = fill(p);
  assert.equal(role(rowsOf(p), "gauge").price, null);
  assert.equal(role(rowsOf(p), "gauge").dischargePressureCheck.checks[0].status, "missing-head");
});

test("partial outlet data and conflicting collector overrides fail visibly", () => {
  let p = fixture(); p.entities["station-dn"].pumpDischargePort.dn = null;
  p = parseProjectConfig(JSON.parse(JSON.stringify(p)));
  assert.match(role(build(p), "primary-error").details, /напорного патрубка/);
  p = fixture(); p.entities["station-collectors"].discharge.overrides.primaryDn = 100;
  assert.match(role(build(synchronizeCollectors(p)), "primary-error").details, /переопределения/);
});

test("actual collector material overrides update check selection and matching spacer flanges", () => {
  const p = fixture(); p.entities["station-collectors"].discharge.overrides.material = "aisi304";
  const rows = rowsOf(fill(p)), check = rows.find(row => row.option === "primaryCheckValve");
  assert.match(check.details, /Нержавеющая сталь/); assert.equal(check.price, 5219);
  assert.equal(role(rows, "primary-between-valves-flanges-collar").quantity, 6);
});

test("network thread sealing and stale catalogue prices refresh without duplicating manual rows", () => {
  let p = fixture(); p.entities["station-collectors"].discharge.overrides = { dn: 50, connection: "threaded" };
  p = fill(p); assert.equal(role(rowsOf(p), "network-flax").quantity, .2);
  role(rowsOf(p), "network-flax").price = null;
  p = refresh(p, database); assert.equal(role(rowsOf(p), "network-flax").price, 51.5);
  assert.equal(refresh(p, database), p);
});

test("manual valves and instruments survive filling and reload even with catalogue-like names", () => {
  let p = fixture();
  const manual = [
    { name: "Клапан обратный DN80", section: "discharge" },
    { name: "Затвор дисковый", section: "discharge" },
    { name: "Манометр", section: "suction" },
    { name: "Манометр", section: "discharge" },
  ].map((item, index) => ({ ...item, position: `04.${90 + index}`, details: "Особое исполнение", description: `Ручная позиция ${index}`, quantity: 9, unit: "шт.", price: 100 + index, status: "selected" }));
  p.entities["station-spec"].items.push(...manual);
  for (let i = 0; i < 3; i++) {
    p = fill(parseProjectConfig(JSON.parse(JSON.stringify(fill(p)))));
    for (const expected of manual) {
      const rows = rowsOf(p).filter(item => item.description === expected.description);
      assert.equal(rows.length, 1); assert.equal(rows[0].quantity, 9);
      assert.equal(rows[0].price, expected.price); assert.equal(rows[0].option, undefined);
    }
  }
});

test("missing stud sizes remain unresolved with two nuts and washers per required stud", () => {
  const db = { ...database, items: database.items.filter(item => !item.fields.some(f => /^Шпилька /.test(String(f.value)))) };
  const rows = build(fixture(), db);
  assert.equal(role(rows, "primary-check-fasteners-studs").quantity, 24);
  assert.equal(role(rows, "primary-check-fasteners-studs").price, null);
  assert.equal(role(rows, "primary-check-fasteners-nuts").quantity, 48);
  assert.equal(role(rows, "primary-check-fasteners-washers").quantity, 48);
});

test("gasket fallback warnings and prices survive discharge pressure changes and reload", () => {
  let p = fixture({ pumpDn: 300, valveDn: 300 });
  p.entities["station-settings"].pressureChecksEnabled = true;
  p.entities["system-input"].head = 200;
  p = fill(p);
  let gasket = role(rowsOf(p), "primary-check-gaskets");
  assert.equal(gasket.status, "confirmation"); assert.equal(gasket.price, 350);
  assert.match(gasket.description, /PN прокладки ниже требуемого/);
  p.entities["system-input"].head = 30;
  p = fill(parseProjectConfig(JSON.parse(JSON.stringify(p))));
  gasket = role(rowsOf(p), "primary-check-gaskets");
  assert.equal(gasket.status, "confirmation"); assert.equal(gasket.price, 350);
  assert.match(gasket.description, /PN прокладки ниже требуемого/);
  assert.equal(gasket.dischargePressureCheck.checks[0].status, "within-limit");
  p.entities["station-settings"].pressureChecksEnabled = false;
  p = fill(p);
  gasket = role(rowsOf(p), "primary-check-gaskets");
  assert.equal(gasket.status, "confirmation"); assert.equal(gasket.price, 350);
  assert.match(gasket.description, /присоединительные размеры/);
  assert.doesNotMatch(gasket.description, /давлени|PN/i);
  assert.equal(gasket.dischargePressureCheck, undefined);
});

test("automatic filling survives a temporarily uncalculated primary circuit and reload", () => {
  let p = fill(fixture());
  p.entities["system-input"].calculated = false;
  p = fill(p, database, false);
  assert.equal(role(rowsOf(p), "primary-between-valves-insertion"), undefined);
  p = parseProjectConfig(JSON.parse(JSON.stringify(p)));
  p.entities["system-input"].calculated = true;
  p = fill(p, database, false);
  assert.equal(role(rowsOf(p), "primary-between-valves-insertion").quantity, 3);
});

test("collector status follows saved catalogue price and clears only the pressure warning", () => {
  let p = fill(fixture());
  const state = p.entities["station-collectors"].discharge;
  state.database = { id: "saved-discharge", code: state.code, price: 12345, calculation: calculateCollector(state.configuration, catalog) };
  state.databaseStatus = "found";
  Object.assign(p.entities["station-settings"], { pressureChecksEnabled: true, inletHead: 200 });
  p = fill(p);
  let row = rowsOf(p).find(item => item.option === "dischargeCollector");
  assert.equal(row.price, 12345);
  assert.equal(row.dischargePressureCheck.baseStatus, "selected");
  assert.equal(row.dischargePressureCheck.checks[0].status, "exceeded");
  p.entities["station-settings"].inletHead = 10;
  p = fill(p);
  row = rowsOf(p).find(item => item.option === "dischargeCollector");
  assert.equal(row.price, 12345);
  assert.equal(row.dischargePressureCheck.baseStatus, "selected");
  assert.equal(row.dischargePressureCheck.checks[0].status, "within-limit");
  assert.ok(row.dischargePressureCheck.checks.every(check => !/окраска/i.test(check.message)));
});

test("discharge transitions are concentric, while suction retains eccentric transitions", async () => {
  const { buildSuctionSpec } = await loadTs(new URL("../app/suction-spec.ts", import.meta.url));
  for (const vibration of [false, true]) {
    const p = fixture({ pumpDn: 50, valveDn: 80 });
    p.entities["station-settings"].vibrationCompensators = vibration;
    p.entities["station-dn"].pumpSuctionPort.dn = 65;
    for (const [section, generated] of [["discharge", build(p)], ["suction", buildSuctionSpec(p, database, catalog)]]) {
      const reducer = generated.find(r => r.assemblyRole === "primary-reducer");
      assert.ok(reducer, section);
      assert.equal(reducer.insertionRequirement.geometry, section === "discharge" ? "concentric" : "eccentric");
      if (reducer.equipmentId) {
        const item = database.items.find(i => i.id === reducer.equipmentId);
        assert.match(item.family, section === "discharge" ? /концентр/i : /эксцентр/i);
      }
    }
  }
});

test("a threaded fire line with no hydraulic insertion still includes one relay and bushing per pump", () => {
  const items = build(fixture({ type: "fire", pumpDn: 40, valveDn: 40, pumpConnection: "threaded", connection: "threaded" }));
  assert.ok(role(items, "primary-between-valves-nipple"));
  assert.ok(!items.some(row => row.insertionRequirement));
  assert.equal(role(items, "primary-sensor-relay").quantity, 3);
  assert.equal(role(items, "primary-sensor-bush").quantity, 3);
  assert.equal(role(items, "primary-sensor-valve"), undefined);
});

test("discharge inserts stay plain and fire pump relays follow the working-pump threshold", () => {
  for (const type of ["utility", "fire", "combined"]) for (const working of [1, 2, 3]) for (const reserve of [0, 1, 2]) for (const vibration of [false, true]) for (const pumpDn of [50, 80]) {
    const count = working + reserve;
    let p = fixture({ type, count, pumpDn, valveDn: 80 });
    Object.assign(p.entities["system-input"], { workingPumpCount: working, reservePumpCount: reserve });
    p.entities["station-settings"].vibrationCompensators = vibration;
    p.entities["station-settings"].jockeyPump = type === "fire";
    if (type !== "utility") p = secondCircuit(p, { dn: 80, connection: "flanged", count: 2 });
    const generated = build(p);
    const primary = generated.filter(r => r.insertionRequirement && r.assemblyRole.startsWith("primary-"));
    const required = type !== "utility" && working >= 2;
    const expectedRole = pumpDn !== 80 ? "primary-reducer" : vibration ? "primary-after-vibration-insertion" : "primary-between-valves-insertion";
    assert.equal(primary[0].assemblyRole, expectedRole);
    assert.equal(primary[0].quantity, count);
    assert.ok(primary.every(r => r.insertionRequirement.withSensorNipple === false));
    assert.deepEqual(generated.filter(r => r.assemblyRole === "primary-sensor-relay").map(r => r.quantity), required ? [count] : []);
    assert.deepEqual(generated.filter(r => r.assemblyRole === "primary-sensor-bush").map(r => r.quantity), required ? [count] : []);
    assert.ok(!generated.some(r => /^(primary-sensor-valve|secondary-sensor-)/.test(r.assemblyRole)));
    const secondary = generated.filter(r => r.insertionRequirement && r.assemblyRole.startsWith("secondary-"));
    if (type !== "utility") assert.ok(secondary.length);
    assert.ok(secondary.every(r => r.insertionRequirement.withSensorNipple === false));
  }
});
