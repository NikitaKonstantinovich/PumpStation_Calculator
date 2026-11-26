import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTs } from "./load-ts.mjs";
import { calculations, catalog, component, generateInsertCalculations, requirement, insertionDesign, selectStationInsertion } from "./fixtures/station-insertions.mjs";
import { load, resources, fixture, sync, rows, choose, parseProjectConfig } from "./fixtures/station-specification.mjs";
const { lineSpecParts, selectJointFasteners } = await load("line-spec-parts");
const { insertionPrice } = await load("calculated-insertion");
const { insertionEndThickness, pumpFlangeReference } = await load("line-joint-stack");
const { specificationLineTotal, assessSpecification } = await load("specification-readiness");
const { specificationExportRows, specificationCsv } = await load("specification-export");
const { addPumpConnectionAssembly, selectVibrationCompensator } = await load("line-vibration");
const { vibrationBoltSeat } = await load("vibration-fasteners");
const { vibrationExecution } = await load("vibration-dimensions");
const valid = (material = "st20", pn = 16, geometry = "straight") => {
  const c = calculations.find(c => c.material === material && c.pn === pn && c.geometry === geometry && c.complete && c.dnLarge === 80);
  assert.ok(c, `${material} PN${pn} ${geometry}`); return c;
};
test("exact calculated insert wins over the table for both materials and PN16/25, without price substitution", () => {
  for (const material of ["st20", "aisi304"]) for (const pn of [16, 25]) {
    const c = valid(material, pn), item = component(c), req = requirement(c);
    const selected = selectStationInsertion([...resources.components.items, item], req);
    assert.equal(selected.item.id, item.id); assert.equal(selected.exact, true);
    const unpriced = component({ ...c, price: null });
    assert.equal(selectStationInsertion([unpriced, ...resources.components.items], req).item.id, unpriced.id);
    assert.equal(selectStationInsertion([unpriced], req).technicalStatus, "ready");
    assert.equal(insertionPrice(unpriced.calculatedInsertion), null);
  }
});
test("all physical mismatches and unknown required dimensions refuse exact matching", () => {
  const c = valid(), item = component(c), req = requirement(c);
  const cases = [r => r.material = "aisi304", r => r.pn = 25, r => r.from.dn++, r => r.to.dn++, r => r.from.connection = "threaded", r => r.to.connection = "collar", r => r.geometry = "eccentric",
    r => r.design.totalLengthMm++, r => r.design.configuration.sensor.requested = true, r => r.design.configuration.axialLeftMm++, r => r.design.configuration.base = "different pipe", r => delete r.design, r => r.design.configuration.baseLengthMm = null, r => r.purpose = "unknown"];
  for (const change of cases) { const r = structuredClone(req); change(r); const selected = selectStationInsertion([item], r); assert.equal(selected.exact, false); assert.equal(selected.item, undefined); }
});
test("orientation, revision, stale source, and deterministic ties are independent of list ordering and price", () => {
  const c = valid("st20", 16, "eccentric"), a = component(c, "a"), b = component(c, "b", { revision: 2 });
  assert.equal(selectStationInsertion([a], requirement(c, true)).reversed, true);
  for (const items of [[a, b], [b, a]]) assert.equal(selectStationInsertion(items, requirement(c)).item.id, b.id);
  b.calculatedInsertion.currentCatalogVersion = "new-version";
  assert.equal(selectStationInsertion([b, a], requirement(c)).item.id, b.id);
  const published = selectStationInsertion([b], requirement(c));
  assert.equal(published.technicalStatus, "ready"); assert.equal(published.exact, true); assert.equal(insertionPrice(b.calculatedInsertion), c.price);
  assert.match(published.explanation, /ревизия 2/);
  a.calculatedInsertion.pricedAt = "2026-11-02";
  assert.equal(selectStationInsertion([b, a], requirement(c)).item.id, a.id, "revision numbers are local to each product");
});
test("missing BOM roles, partial costs and engineering assumptions remain incomplete", () => {
  const c = valid(), req = requirement(c);
  for (const change of [c => c.bom.pop(), c => c.bom[0].cost = null, c => c.bom[0].unitPrice = null, c => c.price++, c => c.complete = false]) {
    const item = component(c); change(item.calculatedInsertion.calculation); assert.equal(insertionPrice(item.calculatedInsertion), null);
    assert.ok(selectStationInsertion([item], req).findings.length);
  }
  const item = component(c); item.calculatedInsertion.calculation.assumptions = [{ code: "sensor-pn25-pressure", message: "TEST pressure decision", source: "TEST" }];
  assert.equal(selectStationInsertion([item], req).technicalStatus, "incomplete");
});
test("a saved DN15 relay fitting is excluded from ordinary lines and tank outlets in both pressure modes", () => {
  const calculated = structuredClone(valid("st20", 25));
  calculated.withSensorNipple = true;
  calculated.configuration.sensor = { requested:true, dn:15, gender:"male", part:JSON.stringify(["nipple", "st20", 15]), plug:"legacy DN15 plug" };
  const item = component(calculated);
  const generate = (checkPressure) => {
    const rows = [];
    const parts = lineSpecParts(rows, "discharge", "test", { material: "st20" }, { items: [item] }, resources.components.collectorCatalog, {}, true, checkPressure);
    return parts.insertion("primary-between-valves-insertion", "Вставка", 1, "DN80", { fromDn: 80, toDn: 80, fromConnection: "flanged", toConnection: "flanged", pn: 25, purpose: "between-valves" });
  };
  for (const checkPressure of [true, false]) {
    const row = generate(checkPressure);
    assert.equal(row.insertionRequirement.withSensorNipple, false);
    assert.equal(row.equipmentId, undefined);
    assert.equal(row.price, null);
    assert.equal(selectStationInsertion([item], { ...requirement(calculated, false, "between-valves"), location:"discharge:primary-tank-between-valves-insertion", tankConnection:true, withSensorNipple:true, checkPressure }).item, undefined);
  }
});
test("reopening a saved project restores the latest published unit price and counts three inserts once", async () => {
  const { refreshSavedSpecificationInsertions } = await load("saved-insertion-specification");
  const c = valid("aisi304"), req = requirement(c), old = component(c), project = fixture();
  const newerCalculation = structuredClone(c);
  const part = newerCalculation.bom.find(row => row.role === "base");
  part.unitPrice += 100;
  part.cost = part.quantity * part.unitPrice;
  newerCalculation.price = newerCalculation.bom.reduce((sum, row) => sum + row.cost, 0);
  const latest = component(newerCalculation, old.calculatedInsertion.id, { revision: 2, currentCatalogVersion: null });
  const oldRow = { position:"04.04", name:c.name, details:"", quantity:3, section:"discharge", generatedBy:"discharge-line",
    insertionRequirement:req, insertionAssembly:{snapshot:old.calculatedInsertion,accounting:"assembly",reversed:false},
    price:null, status:"clarify", technicalStatus:"stale", technicalNotes:["Расчёт вставки устарел относительно текущего каталога."] };
  const unrelated = {...oldRow, technicalNotes:["Исходные данные или насосы активных контуров не подтверждены"]};
  project.entities["station-spec"].items = [oldRow, unrelated];
  const restored = refreshSavedSpecificationInsertions(project,[latest]);
  const row = restored.entities["station-spec"].items[0];
  assert.equal(row.insertionAssembly.snapshot.revision, 2);
  assert.equal(row.price, newerCalculation.price);
  assert.equal(row.technicalStatus, "ready");
  assert.equal(specificationLineTotal(row), 3 * newerCalculation.price);
  assert.equal(restored.entities["station-spec"].items[1], unrelated);
  assert.equal(project.entities["station-spec"].items[0].price, null);
  assert.equal(refreshSavedSpecificationInsertions(restored,[latest]), restored);
});
test("a legacy fire insertion is replaced by its plain equivalent at the catalog price", async () => {
  const { refreshSavedSpecificationInsertions: refresh } = await load("saved-insertion-specification");
  const plain = valid("st20");
  const old = structuredClone(plain);
  old.withSensorNipple = true;
  old.configuration.sensor = { requested:true, dn:15, gender:"male", part:JSON.stringify(["nipple", "st20", 15]), plug:"legacy DN15 plug" };
  const oldItem = component(old, "old");
  const plainItem = component(plain, "plain");
  const req = { ...requirement(old), withSensorNipple: true };
  const p = fixture();
  p.entities["station-settings"].stationType = "fire";
  p.entities["station-dn"].insertionDesigns = { [req.location]: req.design };
  const oldRow = { position: "04.04", quantity: 3, section: "discharge", generatedBy: "discharge-line", assemblyRole: "primary-after-vibration-insertion",
    name: old.name, details: "Со сгоном под реле", price: old.price, equipmentId: oldItem.id, status: "selected", technicalStatus: "ready",
    insertionRequirement: req, insertionAssembly: { snapshot: oldItem.calculatedInsertion, accounting: "assembly", reversed: false, sensorConnection: "fire-pressure-switch" } };
  p.entities["station-spec"].items = [oldRow];
  const unresolved = refresh(p, [oldItem]);
  assert.equal(rows(unresolved)[0].price, null);
  assert.equal(rows(unresolved)[0].insertionAssembly, undefined);
  assert.equal(rows(unresolved)[0].insertionRequirement.withSensorNipple, false);
  for (const start of [p, unresolved]) {
    const latest = refresh(start, [oldItem, plainItem]);
    const [row] = rows(latest);
    assert.equal(row.equipmentId, plainItem.id);
    assert.equal(row.insertionAssembly.sensorConnection, undefined);
    assert.equal(row.insertionRequirement.withSensorNipple, false);
    assert.equal(specificationLineTotal(row), 3 * plain.price);
    assert.strictEqual(refresh(latest, [oldItem, plainItem]), latest);
  }
  assert.equal(oldRow.insertionRequirement.withSensorNipple, true);
});
test("both lines, circuits and vibration modes count the supplied BOM once and preserve external joints", () => {
  for (const material of ["st20", "aisi304"]) for (const pn of [16, 25]) for (const section of ["suction", "discharge"]) for (const prefix of ["primary", "secondary"]) for (const vibration of [false, true]) {
    const c = valid(material, pn, section === "suction" ? "eccentric" : "concentric"), item = component(c), result = [];
    const db = { ...resources.components, items: [...resources.components.items, item] };
    const designs = { [`${section}:${prefix}-reducer`]: insertionDesign(c) };
    const collector = { material }, parts = lineSpecParts(result, section, "test", collector, db, db.collectorCatalog, designs);
    parts.gasket(`${prefix}-external-valve-gaskets`,c.dnLarge,pn,6);
    addPumpConnectionAssembly({ parts, database: db, catalog: db.collectorCatalog, collector, port: { dn: c.dnSmall, connection: "flanged", source: "TEST" }, valveDn: c.dnLarge, connection: "flanged", pn, count: 3, prefix, title: prefix, vibration, terminal: "check" });
    const assembly = result.find(row => row.insertionAssembly);
    assert.ok(assembly, JSON.stringify({ material, pn, section, prefix, vibration }));
    assert.equal(assembly.quantity, 3); assert.equal(assembly.price, c.price);
    assert.equal(specificationLineTotal(assembly), 3 * c.price);
    const bom=assembly.insertionAssembly.snapshot.calculation.bom;
    for(const kind of ["weldFlange","looseFlange","collar"]){
      const supplied=bom.filter(part=>part.kind===kind).reduce((sum,part)=>sum+part.quantity,0);
      const external=result.filter(row=>row.assemblyRole.endsWith(`-${kind}`)).reduce((sum,row)=>sum+row.quantity,0);
      if(supplied===2) assert.equal(external,0,`included ${kind} must not be added again`);
      if(kind==="looseFlange"){
        assert.equal(supplied,[c.leftConnection,c.rightConnection].filter(end=>end==="collar").length);
        assert.equal(external,0,"free flanges are paid for only inside the insertion");
      }
    }
    assert.ok(result.some(row => /fasteners-bolts/.test(row.assemblyRole)));
    assert.ok(result.some(row => /gasket/.test(row.assemblyRole)));
    const pumpBolt = result.find(row => /pump-fasteners-bolts/.test(row.assemblyRole));
    if (vibration) {
      const compensator = selectVibrationCompensator(db.items, c.dnSmall, pn, "flanged");
      const mounting = compensator && vibrationExecution(compensator.item, compensator.pn);
      const { grip } = vibrationBoltSeat(compensator?.item, mounting, c.dnSmall, pn, "left");
      const { thickness } = pumpFlangeReference(db, material, c.dnSmall, pn, assembly);
      const stack = grip === null || thickness === null ? null : grip + thickness;
      const selected = selectJointFasteners(db, material, c.dnSmall, pn, {
        gaskets:mounting?.separateGasket === false ? 0 : 1, thickness:0, flangeThickness:stack,
      });
      assert.equal(pumpBolt.equipmentId, selected.bolt?.id);
    } else {
      const end = insertionEndThickness(assembly, "from", db);
      assert.ok(end > 0);
      const selected = selectJointFasteners(db, material, c.dnSmall, pn, {gaskets:1, thickness:0, flangeThickness:2*end});
      assert.ok(selected.bolt);
      assert.equal(pumpBolt.equipmentId, selected.bolt.id);
      assert.match(pumpBolt.description, new RegExp(`равной ${end} мм`));
      assert.ok(pumpBolt.price > 0);
    }
  }
});
test("included loose flanges follow either insertion orientation and are priced once in station exports", () => {
  for(const reversed of [false,true])for(const count of [1,4])for(const section of ["suction","discharge"]){
    const c=valid("aisi304",16,section==="suction"?"eccentric":"concentric"),item=component(c),db={...resources.components,items:[...resources.components.items,item]};
    const output=[],role="primary-audit",location=`${section}:${role}`;
    const fromDn=reversed?c.dnSmall:c.dnLarge,toDn=reversed?c.dnLarge:c.dnSmall;
    const parts=lineSpecParts(output,section,"audit",{material:"aisi304"},db,db.collectorCatalog,{[location]:insertionDesign(c)});
    const row=parts.insertion(role,"Insert",count,"",{fromDn,toDn,fromConnection:"flanged",toConnection:"flanged",pn:16,purpose:"pump-transition"});
    parts.flanges("primary-from-flange",fromDn,16,count,row,"from");
    parts.flanges("primary-to-flange",toDn,16,count,row,"to");
    assert.equal(row.insertionAssembly.reversed,reversed);
    assert.equal(output.length,1);assert.equal(row.price,c.price);
    assert(insertionEndThickness(row,"from",db)>0);assert(insertionEndThickness(row,"to",db)>0);
    const exported=specificationExportRows(output,[{title:section,sections:[{id:section}]}]);
    assert.equal(exported.filter(row=>row.kind==="item").length,1);
    assert.equal(exported.find(row=>row.kind==="item").cells[5],count*c.price);
    assert.match(specificationCsv(exported),/left-looseFlange/);
    assert.match(specificationCsv(exported),/right-looseFlange/);
  }
});

test("legacy insertions without included flanges require recalculation and cannot add external price rows",async()=>{
  const {selectAutomaticStationInsertion}=await load("station-insertion-selection");
  const old=structuredClone(valid("aisi304"));
  for(const side of ["left","right"])old.configuration[side].looseFlange=null;
  old.bom=old.bom.filter(part=>part.kind!=="looseFlange");old.price=old.bom.reduce((sum,part)=>sum+part.cost,0);
  old.identityKey=`insert:v1:${JSON.stringify(old.configuration)}`;
  const legacy=component(old,"legacy"),current=component(valid("aisi304"),"current");
  legacy.calculatedInsertion.pricedAt="2099-01-01";
  assert.equal(insertionPrice(legacy.calculatedInsertion),null);
  const req=requirement(old);
  assert.equal(selectStationInsertion([legacy],req).technicalStatus,"incomplete");
  assert.equal(selectAutomaticStationInsertion([legacy,current],{...req,design:undefined}).item.id,current.id);
  const output=[],role="primary-old",parts=lineSpecParts(output,"suction","audit",{material:"aisi304"},{...resources.components,items:[...resources.components.items,legacy]},resources.components.collectorCatalog,{[`suction:${role}`]:insertionDesign(old)});
  const row=parts.insertion(role,"Insert",3,"",{fromDn:old.dnLarge,toDn:old.dnSmall,fromConnection:"flanged",toConnection:"flanged",pn:16,purpose:"between-valves"});
  parts.flanges("primary-old-flanges",old.dnLarge,16,6,row);
  assert.equal(output.length,1);assert.equal(row.price,null);assert.equal(row.technicalStatus,"incomplete");
  assert.match(row.technicalNotes.join(" "),/Свободные фланцы должны входить/);
});

test("confirmed insert dimensions reach the bolt stack and exclude replacement by a generic flange", () => {
  const c = valid("st20"), item = component(c), row = { insertionAssembly: { snapshot: item.calculatedInsertion, reversed: false, accounting: "assembly" } };
  const thickness = insertionEndThickness(row, "from", resources.components); assert.ok(thickness > 0);
  const missing = structuredClone(row); missing.insertionAssembly.snapshot.calculation.bom.find(b => b.role === "left-flanged").componentId = "missing-real-flange";
  assert.equal(insertionEndThickness(missing, "from", resources.components), null);
  assert.equal(pumpFlangeReference(resources.components, "st20", 80, 16, missing).thickness, null);
  const stale = structuredClone(row); stale.insertionAssembly.snapshot.currentCatalogVersion = "new-version";
  assert.equal(pumpFlangeReference(resources.components, "st20", 80, 16, stale).thickness, null);
  assert.equal(selectJointFasteners(resources.components, "st20", 80, 16, { gaskets: 1, thickness: 0, flangeThickness: null }).bolt, undefined);
});
test("station sync, save/load, count change and second/jockey circuits retain manual rows and no duplicates", () => {
  for (const mode of ["utility", "combined", "fire"]) {
    let p = fixture(); p.entities["station-settings"].stationType = mode; p.entities["station-settings"].jockeyPump = mode === "fire";
    if (mode !== "utility") choose(p, "318", 1, 1, true);
    p.entities["station-spec"].items.push({ position: "m", name: "Manual", details: "", quantity: 1, price: 12, status: "selected", section: "suction" });
    p = sync(p);
    const candidates = [];
    for (const row of rows(p).filter(row => row.insertionRequirement)) {
      const req = row.insertionRequirement;
      const c = calculations.find(c => c.complete && c.material === req.material && c.pn === req.pn && c.geometry === req.geometry && c.dnLarge === Math.max(req.from.dn, req.to.dn) && c.dnSmall === Math.min(req.from.dn, req.to.dn));
      if (c) { candidates.push(component(c, row.assemblyRole)); (p.entities["station-dn"].insertionDesigns ??= {})[req.location] = insertionDesign(c); }
    }
    assert.ok(candidates.length);
    const data = { ...resources, components: { ...resources.components, items: [...resources.components.items, ...candidates] } };
    p = sync(p, data); assert.ok(rows(p).some(r => r.insertionAssembly));
    assert.deepEqual(sync(p, data), p);
    const restored = sync(parseProjectConfig(JSON.parse(JSON.stringify(p))), data);
    assert.deepEqual(restored.entities["station-dn"].insertionDesigns, p.entities["station-dn"].insertionDesigns);
    assert.equal(rows(restored).filter(r => r.name === "Manual").length, 1);
    choose(restored, "318", 3, 1); const changed = sync(restored, data);
    assert.ok(rows(changed).filter(r => r.insertionAssembly && r.assemblyRole.startsWith("primary")).every(r => r.quantity === 4));
    const identities = rows(changed).filter(r => r.generatedBy).map(r => `${r.section}:${r.assemblyRole ?? r.option}`);
    assert.equal(new Set(identities).size, identities.length);
    assert.equal(assessSpecification(changed).knownTotal, rows(changed).filter(r => r.quantity > 0).reduce((sum, row) => sum + specificationLineTotal(row), 0));
  }
});
test("draft and explanatory BOM survive CSV export without a second cost row", () => {
  const c = valid(), item = component({ ...c, price: null }), result = [], requirement = { fromDn:80,toDn:80,fromConnection:"flanged",toConnection:"flanged",pn:16,purpose:"between-valves" };
  const parts = lineSpecParts(result,"discharge","test",{material:"st20"},{items:[item]},resources.components.collectorCatalog,{"discharge:primary-between-valves-insertion":insertionDesign(c)});
  parts.insertion("primary-between-valves-insertion","Insert",3,"",requirement);
  const exported = specificationExportRows(result,[{title:"Line",sections:[{id:"discharge"}]}]);
  assert.equal(exported.filter(r=>r.kind==="item").length,1);
  const csv=specificationCsv(exported); assert.match(csv,/нет подтверждённой цены готовой вставки/); assert.match(csv,/не суммируется повторно/); assert.match(csv,/welding/);
  assert.equal(exported.find(r=>r.kind==="item").cells[5],null);
});
test("thread standard, gender and end orientation are mandatory, not inferred from DN", () => {
  // Hypothetical end is confined to this test; no source catalogue is altered.
  const c=structuredClone(calculations.find(c=>c.complete&&c.material==="st20"&&c.pn===16&&c.dnLarge===50&&c.geometry==="straight"&&c.leftConnection==="flanged"&&c.rightConnection==="flanged"));
  assert.ok(c);
  const physical=JSON.parse(c.configuration.left.part); physical[0]="threadEnd";physical[15]="G2";physical[16]="male";
  c.leftConnection="threaded";c.threadLeft="G2";c.configuration.left={connection:"threaded",part:JSON.stringify(physical),looseFlange:null};
  const part=c.bom.find(p=>p.role==="left-flanged");part.role="left-threaded";part.kind="threadEnd";
  const item=component(c), req=requirement(c);
  assert.equal(selectStationInsertion([item],req).exact,true);
  for(const patch of [{thread:"R2"},{gender:"female"},{thread:"G1"}]){
    const r=structuredClone(req);Object.assign(r.from,patch);assert.equal(selectStationInsertion([item],r).item,undefined);
  }
  const unknown=structuredClone(req);unknown.design.threadLeft=null;
  assert.equal(selectStationInsertion([item],unknown).item,undefined);
  assert.equal(selectStationInsertion([item],requirement(c,true)).reversed,true);
});
test("a sourced compensator thickness and the selected insert define only their own joint", async () => {
  const {equipmentFlangeThickness,flangeStack}=await load("line-joint-stack");
  const c=valid(), item=component(c), row={insertionAssembly:{snapshot:item.calculatedInsertion,reversed:false,accounting:"assembly"}};
  const own={fields:[{headerPath:["Толщина фланца, мм"],value:20},{headerPath:["Источник толщины фланца"],value:"TEST measured compensator"},{headerPath:["Дата проверки толщины фланца"],value:"2026-10-28"}]};
  assert.equal(equipmentFlangeThickness(own),20);
  const thickness=flangeStack(equipmentFlangeThickness(own),insertionEndThickness(row,"from",resources.components));
  assert.ok(selectJointFasteners(resources.components,"st20",80,16,{gaskets:1,thickness:0,flangeThickness:thickness}).bolt);
  assert.equal(equipmentFlangeThickness({...own,fields:own.fields.slice(0,2)}),null);
});

test("only the discharge tank branch accepts a side-facing DN25 male outlet in automatic and manual selection", async () => {
  const { insertionOrientations, selectAutomaticStationInsertion, stationLineInsertionDesign } = await load("station-insertion-selection");
  const c = generateInsertCalculations({ dnFrom: 80, dnTo: 80, materials: ["st20"], withSensorNipple: true, includeEccentric: false }, catalog).find(c => c.complete && c.pn === 16 && c.geometry === "straight");
  assert.ok(c);
  const item = component(c), req = { ...requirement(c, false, "between-valves"), location:"discharge:primary-tank-between-valves-insertion", withSensorNipple:true, tankConnection:true };
  for (const select of [selectStationInsertion, selectAutomaticStationInsertion]) {
    assert.equal(select([item], req).item?.id, item.id);
    for (const patch of [{ location:"suction:primary-tank-between-valves-insertion" }, { purpose:"after-vibration" }, { purpose:"pump-transition" }, { tankConnection:undefined }, { withSensorNipple:undefined }, { geometry:"eccentric" }])
      assert.equal(select([item], { ...req, ...patch }).item, undefined);
    assert.equal(select([item], { ...req, tankConnection:false, withSensorNipple:false }).item, undefined);
  }
  for (const patch of [{ dn:15 }, { gender:"female" }, { orientation:undefined }, { plug:"cap" }, { part:null }]) {
    const invalid = component(c); Object.assign(invalid.calculatedInsertion.calculation.configuration.sensor, patch);
    assert.deepEqual(insertionOrientations(invalid, req), []);
  }
  const wrongPart = component(c), sensor = wrongPart.calculatedInsertion.calculation.configuration.sensor;
  const identity = JSON.parse(sensor.part); identity[2] = 15; sensor.part = JSON.stringify(identity);
  assert.deepEqual(insertionOrientations(wrongPart, req), []);
  const plain = valid();
  assert.equal(stationLineInsertionDesign(req.location, insertionDesign(plain), true), undefined);
  assert.equal(stationLineInsertionDesign(req.location, req.design, true), req.design);
  assert.equal(stationLineInsertionDesign(req.location, req.design).configuration.sensor.requested, false);
  assert.deepEqual(insertionOrientations(component(plain), req), []);
  for (const geometry of ["concentric", "eccentric"]) {
    const obsolete = structuredClone(valid("st20", 16, geometry));
    obsolete.withSensorNipple = true;
    obsolete.configuration.sensor = structuredClone(c.configuration.sensor);
    const reducer = component(obsolete);
    const need = { ...req, ...requirement(obsolete, false, "between-valves"), location:req.location };
    assert.equal(stationLineInsertionDesign(req.location, need.design, true), undefined);
    for (const select of [selectStationInsertion, selectAutomaticStationInsertion]) {
      assert.deepEqual(select([reducer], need).candidates, []);
      assert.deepEqual(select([reducer], { ...need, purpose:"pump-transition" }).candidates, []);
    }
    // Even a stale straight label cannot turn an unequal-DN reducer into a valve spacer.
    obsolete.geometry = obsolete.configuration.geometry = "straight";
    assert.deepEqual(insertionOrientations(component(obsolete), { ...need, geometry:"straight" }), []);
    assert.equal(stationLineInsertionDesign(req.location, insertionDesign(obsolete), true), undefined);
  }
});

test("a DN250 PN25 tank insertion remains selected and priced with a single nonblocking PN reminder", async () => {
  const { selectAutomaticStationInsertion } = await load("station-insertion-selection");
  const { specificationItemPresentation } = await load("specification-presentation");
  const { specificationTechnicalStatus } = await load("specification-readiness");
  const c = generateInsertCalculations({dnFrom:250, dnTo:250, materials:["st20"], withSensorNipple:true, includeEccentric:false}, catalog)
    .find(row => row.pn === 25 && row.leftConnection === "flanged" && row.rightConnection === "flanged");
  assert.ok(c?.complete && c.price > 0);
  assert.deepEqual(c.assumptions.map(a => a.code), ["tank-nipple-pressure-check"]);
  assert.equal(c.machining, undefined);
  assert.deepEqual(c.dimensions.filter(d => d.name.includes("без расточки")).map(d => d.value), [273,273]);
  assert.doesNotMatch(c.description, /проверить посадку/i);
  const item = component(c), role = "primary-tank-between-valves-insertion", location = "discharge:" + role;
  const archived = component(c, "archived");
  archived.calculatedInsertion.calculation.assumptions = [{code:"flange-nominal-fit", message:"Historical flange fit text", source:"Saved decision"}];
  for (const checkPressure of [true,false]) {
    const req = {...requirement(c,false,"between-valves"), location, tankConnection:true, withSensorNipple:true, checkPressure};
    for (const select of [selectStationInsertion, selectAutomaticStationInsertion]) {
      const selection = select([item], req);
      assert.equal(selection.item?.id, item.id);
      assert.equal(selection.exact, true);
      assert.deepEqual(selection.findings.map(f => f.code), ["tank-nipple-pressure-check"]);
      const historical = select([archived], req);
      assert.equal(historical.technicalStatus, "ready");
      assert.equal(historical.findings.length, 1);
      assert.match(historical.findings[0].message, /PN сгона 16/);
      assert.doesNotMatch(historical.findings[0].message, /Historical flange fit text/);
    }
    const output = [], parts = lineSpecParts(output,"discharge","test",{material:"st20"},{items:[item]},resources.components.collectorCatalog,{},true,checkPressure);
    const row = parts.insertion(role,c.name,1,"DN250",{fromDn:250,toDn:250,fromConnection:"flanged",toConnection:"flanged",pn:25,purpose:"between-valves",tankConnection:true});
    assert.equal(row.status, "selected"); assert.equal(specificationTechnicalStatus(row), "ready");
    assert.equal(specificationLineTotal(row), c.price);
    assert.equal(row.technicalNotes.length, 1);
    const display = specificationItemPresentation(row);
    assert.equal(display.hasWarning, true); assert.equal(display.severity, "warning");
    assert.match(display.warningText, /PN сгона 16/); assert.match(display.warningText, /PN вставки 25/);
  }
});

test("a loaded tank insertion retains its design, quantity and published DN25 price across refresh", async () => {
  const { refreshSavedSpecificationInsertions: refresh } = await load("saved-insertion-specification");
  const c = generateInsertCalculations({ dnFrom:80, dnTo:80, materials:["st20"], withSensorNipple:true, includeEccentric:false }, catalog)
    .find(c => c.complete && c.pn === 16 && c.geometry === "straight" && c.leftConnection === "flanged" && c.rightConnection === "flanged");
  assert.ok(c);
  const item = component(c), req = { ...requirement(c, false, "between-valves"), location:"discharge:primary-tank-between-valves-insertion", withSensorNipple:true, tankConnection:true };
  const project = fixture();
  Object.assign(project.entities["station-settings"], {membraneTank:true, membraneTankVolume:50});
  project.entities["station-spec"].items = [{ position:"04.04", quantity:1, section:"discharge", generatedBy:"discharge-line", name:c.name, details:"Бак 50 л",
    price:null, status:"clarify", insertionRequirement:req, insertionAssembly:{snapshot:item.calculatedInsertion,accounting:"assembly",reversed:false} }];
  const restored = refresh(project,[item]), [row] = rows(restored);
  assert.equal(row.equipmentId, item.id); assert.equal(row.price, c.price); assert.equal(row.quantity, 1);
  assert.equal(row.insertionRequirement.tankConnection, true); assert.equal(row.insertionAssembly.snapshot.calculation.configuration.sensor.dn, 25);
  assert.equal(refresh(restored,[item]), restored);

  const archived = structuredClone(item);
  delete archived.calculatedInsertion.calculation.bom;
  delete archived.calculatedInsertion.calculation.assumptions;
  const selected = selectStationInsertion([archived], req);
  assert.equal(selected.technicalStatus, "incomplete");
  assert.equal(selected.exact, false);
  assert.ok(selected.findings.some(f => f.code === "incomplete-bom"));
  const pnNote = selected.findings.find(f => f.code === "tank-nipple-pressure-check")?.message;
  assert.match(pnNote, /PN сгона 16/);
  assert.match(pnNote, /PN вставки 16/);
  const reopened = structuredClone(restored);
  rows(reopened)[0].insertionAssembly.snapshot = archived.calculatedInsertion;
  const [incomplete] = rows(refresh(reopened,[archived]));
  assert.equal(incomplete.technicalStatus, "incomplete");
  assert.equal(incomplete.price, null);
  assert.ok(incomplete.technicalNotes.some(note => note.includes("вложенного состава")));
  assert.ok(incomplete.technicalNotes.includes(pnNote));
  const url = new URL("../app/specification-insertions.tsx", import.meta.url);
  const source = (await readFile(url,"utf8")).replace('import "./specification-insertions.css";',"");
  const { SpecificationInsertion } = await loadTs(url,{[url.href]:source});
  const html = renderToStaticMarkup(createElement(SpecificationInsertion,{item:incomplete,automatic:true}));
  assert.match(html, /Исполнение и состав вставки/);
  assert.match(html, /<ul><\/ul>/);
  const csv = specificationCsv(specificationExportRows([incomplete],[{title:"Напор",sections:[{id:"discharge"}]}]));
  assert.match(csv, /вложенного состава/);
  assert.ok(csv.includes(pnNote));
});

test("CDM32 and flanged CDM1 produce priced DN25 pump adapters, ball valves and measured offsets on both sides", async () => {
  const {calculateCollector} = await load("collector-calculations");
  const {insertionOrientations, selectAutomaticStationInsertion} = await load("station-insertion-selection");
  let project = choose(fixture(), "9", 1, 0, true);
  Object.assign(project.entities["station-settings"], {stationType:"fire", jockeyPump:true, membraneTank:true,
    membraneTankVolume:100, vibrationCompensators:false});
  project = sync(project);
  const published = new Map();
  for (const row of rows(project).filter(r => r.insertionRequirement)) {
    const req = row.insertionRequirement;
    const candidates = generateInsertCalculations({dnFrom:Math.min(req.from.dn,req.to.dn),dnTo:Math.max(req.from.dn,req.to.dn),
      materials:[req.material],withSensorNipple:req.withSensorNipple === true,includeEccentric:req.geometry === "eccentric"},catalog);
    const selected = candidates.find(c => c.complete && insertionOrientations(component(c),req).length);
    assert.ok(selected, req.location);
    if (!published.has(selected.identityKey)) published.set(selected.identityKey,component(selected,req.location));
    (project.entities["station-dn"].insertionDesigns ??= {})[req.location] = insertionDesign(selected);
  }
  const data = {...resources,components:{...resources.components,items:[...resources.components.items,...published.values()]}};
  project = sync(project,data);
  for (const side of ["suction","discharge"]) {
    const card = project.entities["station-collectors"][side];
    card.calculation = calculateCollector(card.configuration, data.components.collectorCatalog);
    assert.ok(card.calculation.complete,card.calculation.warnings.join("\n"));
    Object.assign(card,{calculationConfirmedAt:new Date().toISOString(),calculationSourceFingerprint:card.sourceFingerprint,
      currentCatalogVersion:card.calculation.catalogVersion,status:"complete"});
  }
  project = sync(project,data);
  for (const side of ["suction","discharge"]) {
    const line = rows(project).filter(r=>r.section === side);
    const adapter = line.find(r=>r.assemblyRole === "secondary-adapter");
    assert.equal(adapter.insertionAssembly.snapshot.calculation.totalLengthMm,43);
    assert.equal(selectAutomaticStationInsertion(data.components.items,adapter.insertionRequirement).item.id,adapter.equipmentId);
    assert.equal(adapter.technicalStatus,"ready");
    assert.match(line.find(r=>r.option === (side === "suction" ? "secondarySuctionValve" : "secondaryDischargeValve")).name,/LD Pride 47\.25/);
    const offset = line.find(r=>r.elevationInsertion);
    assert.equal(offset.elevationInsertion.route.deltaZMm,-30);
    assert.ok(offset.price>0,offset.technicalNotes?.join("\n"));
    assert.equal(offset.elevationInsertion.parts.find(p=>p.role==="threadEnd").quantity,1);
    const installed = line.find(r=>r.elevationCollectorAdjustment).elevationCollectorAdjustment.bom;
    assert.ok(installed.find(b=>b.role==="branch2-weld-stub").quantity>0);
    assert.ok(installed.every(b=>b.componentId!=="thread-end:dnru-d270-18512"));
  }
  const tank = rows(project).find(r=>r.insertionRequirement?.tankConnection);
  assert.equal(tank.technicalStatus,"ready");
  assert.equal(tank.quantity,1);
});

test("a published tank insert is priced once after calculation and reload, then removed when the option is turned off", async () => {
  const { insertionOrientations } = await load("station-insertion-selection");
  const tankRows = p => rows(p).filter(row => row.insertionRequirement?.tankConnection);
  let project = fixture();
  Object.assign(project.entities["station-settings"], { membraneTank:true, membraneTankVolume:50 });
  project = sync(project);
  const req = tankRows(project)[0].insertionRequirement;
  const candidates = generateInsertCalculations({dnFrom:req.from.dn, dnTo:req.from.dn, materials:[req.material], withSensorNipple:true, includeEccentric:false}, catalog);
  const insert = candidates.find(c => c.complete && insertionOrientations(component(c), req).length);
  assert.ok(insert, JSON.stringify(req));
  const published = component(insert, "published-tank");
  const data = { ...resources, components:{...resources.components, items:[...resources.components.items, published]} };
  (project.entities["station-dn"].insertionDesigns ??= {})[req.location] = insertionDesign(insert);
  project = sync(project, data);
  for (const current of [project, sync(parseProjectConfig(JSON.parse(JSON.stringify(project))), data)]) {
    const selected = rows(current).filter(r => r.equipmentId === published.id);
    assert.equal(selected.length, 1); assert.equal(selected[0].pumpPlacement, "last"); assert.equal(selected[0].quantity, 1);
    assert.equal(specificationLineTotal(selected[0]), insert.price);
    assert.equal(tankRows(current)[0], selected[0]);
  }
  project.entities["station-settings"].membraneTank = false;
  project = sync(project, data);
  assert.equal(tankRows(project).length, 0);
  assert.ok(!rows(project).some(r => r.equipmentId === published.id));
});
