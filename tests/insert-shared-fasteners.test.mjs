import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadTs } from "./load-ts.mjs";

const { selectJointFasteners, lineSpecParts, price } = await loadTs(new URL("../app/line-spec-parts.ts", import.meta.url));
const { makeInsertCatalog } = await loadTs(new URL("../app/component-insert-catalog.ts", import.meta.url));
const { generateInsertCalculations } = await loadTs(new URL("../app/component-insert-calculations.ts", import.meta.url));
const { galvanizedInsertFlangeId } = await loadTs(new URL("../app/galvanized-insert-flanges.ts", import.meta.url));
const source = JSON.parse(await readFile(new URL("../public/binding-components.json", import.meta.url), "utf8"));
const calculate = (data = source, patch = {}) => generateInsertCalculations({ dnFrom: 100, dnTo: 100, materials: ["st20"], withSensorNipple: false, includeEccentric: false,
  ...patch }, makeInsertCatalog(data));
const dimension = (row, name) => row.dimensions.find(dimension => dimension.name === name)?.value;
const valveStack = (dn, pn, model = "017W-line-spec") => {
  const { reference } = selectJointFasteners(source, "st20", dn, pn, true);
  return model === "010C-line-spec"
    ? { gaskets: 2, thickness: reference.wafer010CLength, fastener: "stud", source: reference.checkValveSource }
    : { gaskets: 0, thickness: reference.wafer017WLength, allowStudFallback: true };
};

test("DN200 PN16, four 186 mm bolt packages switch to 48 priced M20×215 studs and 96 nuts and washers", () => {
  const stack={gaskets:2,thickness:89,flangeThickness:69,allowStudFallback:true,source:"Контрольный пакет DN200 PN16"};
  const withoutFallback=selectJointFasteners(source,"st20",200,16,{...stack,allowStudFallback:false});
  assert.equal(withoutFallback.length,186);
  const rows=[];
  lineSpecParts(rows,"discharge","test",{material:"st20"},source,{components:[]}).fasteners("valve-fasteners",200,16,4,stack);
  assert.deepEqual(rows.map(r=>[r.assemblyRole,r.quantity]),[["valve-fasteners-studs",48],["valve-fasteners-nuts",96],["valve-fasteners-washers",96]]);
  assert.match(rows[0].name,/М20х215/);
  assert.match(rows[0].details,/не менее 210 мм/);
  assert.equal(rows[0].price,201.1);
  assert.ok(rows.every(r=>r.status==="selected"&&r.price>0));
});

test("a bolt without a piece price switches to a stud, retaining unknown cost when all suitable studs are unpriced", () => {
  const stack={gaskets:0,thickness:45,flangeThickness:40,allowStudFallback:true};
  const priced=selectJointFasteners(source,"st20",80,16,stack);
  assert.equal(priced.ends,1);
  const render=items=>selectJointFasteners({items},"st20",80,16,stack);
  const invalid=["Цена, ₽/кг","Цена, ₽/м (отрезок)","Цена за килограмм","Цена за метр","Цена за упаковку"].map(label=>({label,currency:"RUB",amount:50}));
  invalid.push({label:"Цена",currency:"RUB",amount:0});
  const pack={label:"Цена, ₽/100шт",currency:"RUB",amount:630};
  const piece={label:"Цена, ₽/шт",currency:"RUB",amount:7};
  assert.equal(price({prices:[pack,piece]}),7);
  assert.equal(price({prices:[pack]}),6.3);
  const items=source.items.map(i=>i.id===priced.bolt.id?{...i,prices:invalid}:i);
  const fallback=render(items);
  assert.equal(fallback.ends,2);
  assert.ok(fallback.length>priced.length && fallback.standardLength>=fallback.length);
  const duplicate={...priced.bolt,id:"test-priced-duplicate"};
  assert.equal(render([...items,duplicate]).bolt.id,duplicate.id);
  const rows=[];
  const noStudPrices = items.map(i => i.fields.some(f => f.headerPath.at(-1)==="Наименование" && /^Шпилька /i.test(String(f.value))) ? {...i,prices:[]} : i);
  lineSpecParts(rows,"suction","test",{material:"st20"},{items:noStudPrices},{components:[]})
    .fasteners("valve-fasteners",80,16,1,stack);
  assert.equal(rows[0].assemblyRole,"valve-fasteners-studs");
  assert.equal(rows[0].price,null);
  assert.equal(rows[0].status,"clarify");
});

test("insert and line hardware select the same valve bolt and check-valve stud for every DN, PN and material", () => {
  const catalog = makeInsertCatalog(source);
  for (const reference of catalog.engineering.boltReferences.filter(ref => !ref.endPartId)) {
    const stack = valveStack(reference.dn, reference.pn, reference.model);
    const ring = galvanizedInsertFlangeId(reference.material, reference.dn, reference.pn);
    const selected = selectJointFasteners(source, reference.material, reference.dn, reference.pn, stack, undefined, undefined, ring);
    const line = [];
    lineSpecParts(line, "suction", "fixture", { material: reference.material }, source, { components: [] })
      .fasteners("valve", reference.dn, reference.pn, 1, ring ? { ...stack, flangeThickness: selected.flangeThickness,
        holes: selected.reference.holes, source: selected.source } : stack);
    const bolt = line.find(row => row.assemblyRole === (reference.fastener === "stud" ? "valve-studs" : "valve-bolts"));
    assert.equal(reference.componentId, bolt.equipmentId ?? null);
    assert.equal(reference.minimumLengthMm, selected.length);
    assert.equal(reference.standardLengthMm, selected.standardLength);
    assert.equal(bolt.quantity, selected.reference.holes);
    assert.equal(line.find(row => row.assemblyRole === "valve-nuts").quantity, bolt.quantity * selected.ends);
    assert.equal(line.find(row => row.assemblyRole === "valve-washers").quantity, bolt.quantity * selected.ends);
  }
});

test("DN100 flange clearance uses full selected check-valve studs, 1.1 and actual pipe overlaps", () => {
  const rows = calculate().filter(row => row.geometry === "straight");
  for (const [pn, bolt, stud, gap, pipe, total] of [[10, 115, 155, 170.5, 204.5, 214.5], [16, 125, 165, 181.5, 223.5, 233.5], [25, 130, 175, 192.5, 238.5, 248.5]]) {
    const row = rows.find(row => row.pn === pn);
    assert.equal(row.complete, true, row.warnings.join("; "));
    assert.equal(row.baseLengthMm, pipe);
    assert.equal(row.totalLengthMm, total);
    assert.equal(row.bom.find(part => part.kind === "pipe").quantity, pipe / 1000);
    assert.equal(dimension(row, `017W DN100 PN${pn}: полная длина выбранного крепежа`), bolt);
    assert.equal(dimension(row, `010C DN100 PN${pn}: полная длина выбранного крепежа`), stud);
    assert.equal(dimension(row, "Минимальный внутренний зазор между фланцами"), gap);
    assert.equal(dimension(row, "Фактический внутренний зазор между фланцами"), gap);
    assert.equal(row.configuration.axialLeftMm, 5);
    assert.equal(row.configuration.axialRightMm, 5);
    assert.equal(row.price, row.bom.reduce((sum, item) => sum + item.cost, 0));
    assert.ok(row.bom.every(part => !["bolt", "nut", "washer"].includes(part.kind)));
  }
});

test("DN125 PN16 accepts exactly 2 mm bolt shortfall and selects the next catalog length above that shortfall", () => {
  const selected = selectJointFasteners(source, "st20", 125, 16, true);
  assert.equal(selected.length, 132);
  assert.equal(selected.standardLength, 130);
  assert.match(selected.boltShortfall, /2 мм/);
  const straight = calculate(source, { dnFrom: 125, dnTo: 125 }).find(row => row.geometry === "straight" && row.pn === 16);
  assert.equal(straight.complete, true, straight.warnings.join("; "));
  const longer = structuredClone(selected.bolt);
  longer.id = "TEST-ONLY-bolt-m16x140";
  longer.fields.find(field => field.headerPath.at(-1) === "Длина болта, мм").value = 140;
  const extended = selectJointFasteners({ items: [...source.items, longer] }, "st20", 125, 16,
    { ...selected.stack, flangeThickness: selected.flangeThickness + 0.1 });
  assert.equal(extended.standardLength, 140);
  assert.equal(extended.boltShortfall, null);
});

test("DN500 PN25 sizes the fallback stud for two nuts, two washers and both thread projections", () => {
  const selected = selectJointFasteners(source, "st20", 500, 25, true);
  assert.equal(selected.diameter, 33);
  assert.equal(selected.nutWidth, 26);
  assert.equal(selected.washerWidth, 5);
  assert.equal(selected.length, 267);
  assert.equal(selected.standardLength, null);
  const row = calculate(source, { dnFrom: 500, dnTo: 500 }).find(row => row.geometry === "straight" && row.pn === 25);
  assert.equal(row.complete, true);
  assert.equal(dimension(row, "017W DN500 PN25: расчётный минимум крепежа"), 267 + 26 + 5 + 5);
  const hardware = row.dimensions.find(value => value.name === "017W DN500 PN25: полная длина выбранного крепежа");
  assert.match(hardware.source, /гаек 2 ×.*шайб 2 ×.*шпилька метизы-006-r0147/);
  assert.equal(hardware.value, 1000);
  assert.equal(dimension(row, "Минимальный внутренний зазор между фланцами"), 1100);
  assert.equal(row.baseLengthMm, 1194);
  assert.equal(row.totalLengthMm, 1204);
  assert.ok(row.price > 0);
});

test("stainless DN250 PN25 uses the shortest fitting M27 stud for the valve and preserves the tank option", () => {
  const selected = selectJointFasteners(source, "aisi304", 250, 25, valveStack(250, 25));
  assert.equal(selected.bolt?.id, "метизы-007-r0215");
  assert.equal(selected.stack.fastener, "stud");
  assert.equal(selected.ends, 2);
  assert.equal(selected.length, 68 + 66 + 2 * (22 + 4 + 5));
  assert.equal(selected.standardLength, 250);

  for (const withSensorNipple of [false, true]) {
    const row = calculate(source, { dnFrom: 250, dnTo: 250, materials: ["aisi304"], withSensorNipple })
      .find(item => item.pn === 25 && item.geometry === "straight");
    assert.ok(row.complete && row.price > 0, row.warnings.join("; "));
    assert.equal(row.price, row.bom.reduce((sum, part) => sum + part.cost, 0));
    assert.equal(row.bom.some(part => part.role === "sensor-nipple"), withSensorNipple);
    assert.equal(dimension(row, "017W DN250 PN25: расчётный минимум крепежа"), 196);
    assert.equal(dimension(row, "010C DN250 PN25: расчётный минимум крепежа"), 248);
    assert.equal(dimension(row, "017W DN250 PN25: полная длина выбранного крепежа"), 250);
    assert.equal(dimension(row, "010C DN250 PN25: полная длина выбранного крепежа"), 250);
    assert.equal(dimension(row, "Фактический внутренний зазор между фланцами"), 275);
    assert.equal(row.baseLengthMm, 333);
    assert.equal(row.totalLengthMm, 343);
  }
});

test("an available M27 bolt takes priority and a short M27 stud cannot use the bolt tolerance", () => {
  const resized = (id, name, length) => {
    const stock = structuredClone(source.items.find(item => item.id === id));
    stock.id = `test-${id}-${length}`;
    stock.fields.find(f => f.headerPath.at(-1) === "Наименование").value = name;
    stock.fields.find(f => /^Длина (?:болта|шпильки), мм$/.test(f.headerPath.at(-1))).value = length;
    return stock;
  };
  const bolt = resized("метизы-001-r0059", "Болт М27х165 TEST", 165);
  const selected = selectJointFasteners({ items: [...source.items, bolt] }, "aisi304", 250, 25, valveStack(250, 25));
  assert.equal(selected.bolt?.id, bolt.id);
  assert.equal(selected.ends, 1);
  assert.equal(selected.length, 165);

  const short = resized("метизы-007-r0215", "Шпилька М27х195 TEST", 195);
  const items = source.items.filter(item => !item.fields.some(f => f.headerPath.at(-1) === "Диаметр резьбы, мм" && f.value === 27) ||
    !item.fields.some(f => f.headerPath.at(-1) === "Наименование" && /^Шпилька /.test(f.value)));
  const incomplete = { ...source, items: [...items, short] };
  const missing = selectJointFasteners(incomplete, "aisi304", 250, 25, valveStack(250, 25));
  assert.equal(missing.bolt, undefined);
  const row = calculate(incomplete, { dnFrom: 250, dnTo: 250, materials: ["aisi304"], withSensorNipple: true })
    .find(item => item.pn === 25 && item.geometry === "straight");
  assert.equal(row.complete, false);
  assert.equal(row.totalLengthMm, null);
  assert.equal(row.price, null);
});

test("a missing nut or unsupported material stack cannot acquire a steel bolt length", () => {
  const missingNut = structuredClone(source);
  missingNut.items = missingNut.items.filter(item => !(item.catalogId === "метизы" && /^Гайка /.test(String(item.fields.find(field => field.headerPath.at(-1) === "Наименование")?.value))));
  const row = calculate(missingNut).find(row => row.geometry === "straight" && row.pn === 16);
  assert.equal(row.baseLengthMm, null);
  assert.ok(row.warnings.some(reason => /размера гайки М16/.test(reason)));
  const missingFlange=structuredClone(source);
  missingFlange.items=missingFlange.items.filter(item=>item.id!==galvanizedInsertFlangeId("aisi304", 100, 16));
  const stainless = calculate(missingFlange, { materials: ["aisi304"] }).find(row => row.geometry === "straight" && row.pn === 16);
  assert.equal(stainless.baseLengthMm, null);
  assert.ok(stainless.warnings.some(reason => /толщины фланцев AISI304/.test(reason)));
  assert.equal(selectJointFasteners(source, "st20", 25, 16, true).length, null);
});

test("the maximum can be controlled by the valve bolt and changes physical identity and cost", () => {
  const changed = structuredClone(source);
  const hypotheticalBolt = structuredClone(selectJointFasteners(changed, "st20", 100, 16, true).bolt);
  hypotheticalBolt.id = "TEST-ONLY-bolt-m16x180";
  hypotheticalBolt.fields.find(field => field.headerPath.at(-1) === "Наименование").value = "Болт М16х180 TEST ONLY";
  hypotheticalBolt.fields.find(field => field.headerPath.at(-1) === "Длина болта, мм").value = 180;
  changed.items.push(hypotheticalBolt);
  changed.items = changed.items.filter(item => {
    const fields = Object.fromEntries(item.fields.filter(field => field.headerPath.length).map(field => [field.headerPath.at(-1), field.value]));
    return !(/^Болт /.test(fields.Наименование ?? "") && fields["Диаметр резьбы, мм"] === 16 && fields["Длина болта, мм"] < 180);
  });
  const next = selectJointFasteners(changed, "st20", 100, 16, true);
  const row = calculate(changed).find(row => row.geometry === "straight" && row.pn === 16);
  assert.equal(next.standardLength, 180);
  assert.equal(row.baseLengthMm, 240);
  assert.equal(row.totalLengthMm, 250);
  assert.equal(dimension(row, "Фактический внутренний зазор между фланцами"), 198);
  const previous = calculate().find(row => row.geometry === "straight" && row.pn === 16);
  assert.notEqual(row.identityKey, previous.identityKey);
  assert.ok(row.price > previous.price);
});

test("a missing check-valve stud cannot be ignored just because the valve has a bolt", () => {
  const data = structuredClone(source);
  data.items = data.items.filter(item => !item.fields.some(field => field.headerPath.at(-1) === "Наименование" && /^Шпилька /.test(String(field.value))));
  const row = calculate(data).find(row => row.geometry === "straight" && row.pn === 16);
  assert.equal(row.baseLengthMm, null);
  assert.equal(row.price, null);
  assert.ok(row.warnings.some(reason => /шпильки М16.*162/.test(reason)));
});

test("confirmed 5 mm recess cannot be overridden by an old client seating choice", () => {
  const previous = calculate().find(row => row.geometry === "straight" && row.pn === 16);
  for (const choice of [{ mode: "flush" }, { mode: "face-offset", valueMm: 2 }, { mode: "insertion-depth", valueMm: 26 }]) {
    const row = calculate(source, { seating: { flanged: choice } }).find(row => row.geometry === "straight" && row.pn === 16);
    assert.equal(row.identityKey, previous.identityKey);
    assert.deepEqual(row.configuration.seating.flanged, { mode: "face-offset", valueMm: 5 });
  }
});

test("pump reducer ignores valve lengths at both DN while keeping bore-fit validation", () => {
  const catalog = makeInsertCatalog(source);
  delete catalog.engineering.reducerExtension;
  const reducer = catalog.parts.find(part => part.kind === "reducer" && part.material === "st20" && part.dn === 300 && part.dnSmall === 250 && part.pn === 16 && part.lengthMm);
  assert.ok(reducer);
  // Isolate the axial-clearance rule from the independent missing profile data.
  Object.assign(reducer, { cylindricalLengthLargeMm: 50, cylindricalLengthSmallMm: 50 });
  Object.assign(reducer.dimensionSources, { cylindricalLengthLargeMm: "TEST measured profile", cylindricalLengthSmallMm: "TEST measured profile" });
  const request = { dnFrom: 300, dnTo: 300, materials: ["st20"], withSensorNipple: false, includeEccentric: true };
  const row = generateInsertCalculations(request, catalog).find(row => row.bom.some(item => item.componentId === reducer.id));
  assert.equal(row.baseLengthMm, reducer.lengthMm);
  assert.equal(row.totalLengthMm, reducer.lengthMm + 10);
  assert.equal(row.bom.filter(item => item.kind === "pipe").length, 0);
  assert.ok(row.price > 0);
  assert.ok(row.warnings.every(reason => !/Недостаточный внутренний зазор/.test(reason)));
  assert.equal(dimension(row, "Фактический внутренний зазор между фланцами"), undefined); // b300=32, b250=31, two recesses=10
  const smallerCheck = catalog.engineering.boltReferences.find(ref => ref.model === "010C-line-spec" && ref.dn === 250 && ref.pn === 16 && ref.material === "st20" && ref.endPartId);
  catalog.standardBolts.push({ id: "TEST-ONLY-long-stud", diameterMm: smallerCheck.threadDiameterMm, lengthMm: 400, source: "TEST ONLY" });
  Object.assign(smallerCheck, { componentId: "TEST-ONLY-long-stud", standardLengthMm: 400 });
  const longer = generateInsertCalculations(request, catalog).find(row => row.bom.some(item => item.componentId === reducer.id));
  assert.equal(dimension(longer, "Минимальный внутренний зазор между фланцами"), undefined);
  assert.equal(longer.identityKey, row.identityKey);
  // A different manufactured reducer retains its own catalogue length.
  reducer.lengthMm = 493;
  reducer.dimensionSources.lengthMm = "TEST manufactured reducer, not GOST catalogue data";
  for (const flange of catalog.parts.filter(p => p.kind === "weldFlange" && p.material === "st20" && p.dn === 250)) flange.boreDiameterMm = reducer.outerDiameterSmall - 1;
  const boundary = generateInsertCalculations(request, catalog).find(row => row.bom.some(item => item.componentId === reducer.id));
  assert.ok(boundary.warnings.every(reason => !reason.includes("Недостаточный внутренний зазор")));
  assert.equal(dimension(boundary, "Фактический внутренний зазор между фланцами"), undefined);
  // A sufficient axial gap cannot override the independent bore-fit constraint.
  assert.ok(boundary.warnings.some(reason => reason.includes("диаметральный посадочный зазор")));
  assert.ok(boundary.machining.some(operation => operation.targetBoreMm === null));
  assert.equal(boundary.totalLengthMm, 503);
  assert.equal(boundary.bom.filter(item => item.kind === "pipe").length, 0);
});

test("missing sourced flange thickness does not produce an exportable clearance calculation", () => {
  const catalog = makeInsertCatalog(source);
  for (const part of catalog.parts.filter(part => part.kind === "weldFlange" && part.dn === 100)) delete part.dimensionSources.thicknessMm;
  const row = generateInsertCalculations({ dnFrom: 100, dnTo: 100, materials: ["st20"], withSensorNipple: false, includeEccentric: false }, catalog).find(row => row.geometry === "straight" && row.pn === 16);
  assert.equal(row.baseLengthMm, null);
  assert.equal(row.price, null);
  assert.ok(row.warnings.some(reason => /толщин обоих фланцев/.test(reason)));
});
