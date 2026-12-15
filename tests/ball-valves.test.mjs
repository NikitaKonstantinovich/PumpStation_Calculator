import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadTs } from "./load-ts.mjs";

// Exercise the actual selection and specification functions without mounting
// the workspace or triggering its project persistence effects.
const {selectValveComponent:select,valveSpecItem:specItem}=await loadTs(new URL("../app/station-hydraulic-calculation.ts",import.meta.url));

const binding = JSON.parse(await readFile(new URL("../public/binding-components.json", import.meta.url), "utf8"));
const { suctionCatalogItems } = await loadTs(new URL("../app/suction-catalog.ts", import.meta.url));
const items = [...binding.items, ...suctionCatalogItems];

test("valve colour falls back only within compatible sizes and actuator executions",()=>{
  const select100=(database,color)=>select(database,"butterfly",100,"flanged",16,color,"aisi304");
  const red=select100(items,"red"),blue=select100(items,"blue");
  assert.match(red.item.family,/красн/i);assert.match(blue.item.family,/син/i);
  assert.equal(select100([blue.item],"red").item.id,blue.item.id);
  assert.equal(select100([red.item],"blue").item.id,red.item.id);
  assert.equal(select([red.item,blue.item],"butterfly",80,"flanged",16,"red","aisi304"),null);
});

test("ball valves use LD Pride 47 ВР/ВР for both colours and collector materials", () => {
  for (const dn of [15, 20, 25, 32, 40, 50]) for (const color of ["red", "blue"]) for (const material of ["st20", "aisi304"]) {
    const selected = select(items, "ball", dn, "threaded", 16, color, material);
    const expected = items.find(item => item.family === "Кран шаровой латунный ВР · ручка-рычаг" && item.fields.some(field => field.value === `DN${dn}`));
    assert.equal(selected?.item.id, expected.id);
    assert.equal(selected.price.amount, expected.prices[0].amount);
    assert.equal(selected.material, "Латунь");
    const row = specItem(selected, "ball", { connection: "threaded", pn: 16, color, title: "Контур 2", totalPumpCount: 3 }, dn, "discharge", "04.02", "secondaryDischargeValve", material);
    assert.equal(row.equipmentId, expected.id);
    assert.equal(row.name, `Кран шаровой LD Pride 47.${dn}.В-В.Р`);
    assert.equal(row.quantity, 3);
    assert.equal(row.status, "selected");
    assert.match(row.details, /Латунь/);
    assert.match(row.details, /Ручка-рычаг/);
    assert.doesNotMatch(row.details, /Красное|Синее|AISI|Чугун/);
  }
});

test("missing brass lever size or price does not fall back to butterfly-handle or other valves", () => {
  assert.equal(select(items, "ball", 65, "threaded", 16, "red", "aisi304"), null);
  const noLever = items.filter(item => !/ручка-рычаг/.test(item.family));
  assert.equal(select(noLever, "ball", 25, "threaded", 16, "blue", "st20"), null);
  const unpriced = items.map(item => /ручка-рычаг/.test(item.family) ? { ...item, prices: [] } : item);
  assert.equal(select(unpriced, "ball", 25, "threaded", 16, "blue", "st20"), null);
  const legacy = select(items, "ball", 25, "threaded", 16, "blue", "st20").item;
  const otherSeries = { ...legacy, id: "other-series", prices: [{ ...legacy.prices[0], amount: 1 }] };
  assert.equal(select([otherSeries, ...items], "ball", 25, "threaded", 16, "blue", "st20").item.id, legacy.id);
});

test("ball-valve exception preserves explicit PN and connection constraints", () => {
  const rated = items.map(item => ({ ...item, family: `${item.family} PN16` }));
  assert.equal(select(rated, "ball", 25, "threaded", 25, "red", "aisi304"), null);
  assert.equal(select(items, "ball", 25, "flanged", 16, "blue", "aisi304"), null);
});

test("selection and geometry share the exact LD article and reject incompatible variants", async () => {
  const {lineGeometry}=await loadTs(new URL("../app/line-geometry-catalog.ts",import.meta.url));
  const stock=items.find(item=>item.id==="шаровые-краны-001-r0197");
  const field=(label,value)=>({column:label,headerPath:[label],value});
  const item={...stock,id:"priced-ld-valve",fields:[field("DN",40),field("Артикул","LD 47.301.40.0"),field("PN",40),field("Производитель","LD Pride")]};
  const choose=(candidate,pn=25)=>select([candidate],"ball",40,"threaded",pn,"blue","st20");
  const geometry=candidate=>lineGeometry(candidate,{parts:[],version:"test"},{flanges:{},models:{}});
  assert.equal(choose(item).item,item);
  assert.equal(choose(item).rating,25);
  assert.equal(choose(item,40),null);
  assert.deepEqual(geometry(item).cadSource,geometry(stock).cadSource);
  assert.equal(geometry(item).equipmentId,item.id);
  const alternateCode={...item,fields:item.fields.map(f=>f.column==="Артикул"?{...f,value:"LD Pride 47.40.В-В.Р"}:f)};
  assert.equal(choose(alternateCode).item,alternateCode);
  for(const invalid of [
    {...item,fields:item.fields.map(f=>f.column==="Производитель"?{...f,value:"Другой производитель"}:f)},
    {...item,fields:item.fields.map(f=>f.column==="Артикул"?{...f,value:"47.40.В-Н.Р"}:f)},
    {...item,fields:[...item.fields,field("Резьбовое соединение","НР/ВР")]},
    {...item,fields:[...item.fields,field("Управление","Бабочка")]},
    {...stock,fields:stock.fields.map(f=>f.headerPath.includes("DN")?{...f,value:"DN32"}:f)},
  ]){
    assert.equal(choose(invalid),null);
    assert.equal(geometry(invalid).cadSource,undefined);
  }
});

test("butterfly and check valve selection retain colour and material rules", () => {
  const butterfly = select(items, "butterfly", 50, "flanged", 16, "red", "aisi304");
  assert.match(butterfly.item.family, /Красный/);
  const check = select(items, "check", 50, "flanged", 16, "red", "aisi304");
  assert.match(check.item.family, /Красный/);
  assert.match(check.price.label, /Нержавеющая сталь/);
});

test("threaded check valve selects a brass core at the required pressure", () => {
  const selectCheck = (dn, pn, source = items) => select(source, "check", dn, "threaded", pn, "blue", "aisi304");
  assert.equal(selectCheck(40, 10).item.id, "обратные-клапаны-004-r0187");
  for (const [dn, pn] of [[25, 16], [25, 25], [32, 16], [40, 16]]) {
    const choice = selectCheck(dn, pn);
    assert.equal(choice.item.id, `suction-table:check-library-${dn}-pn${pn}`);
    assert.equal(choice.rating, pn);
    assert.equal(choice.price, null);
  }
  assert.equal(selectCheck(50, 16).item.id, "suction-table:check-valtec-50");
  assert.equal(selectCheck(40, 25), null);
  const compatible = selectCheck(40, 16).item;
  assert.equal(selectCheck(40, 16, [{ ...compatible, family: "Клапан обратный латунный с пластиковым сердечником" }]), null);
});

test("DENDOR 010C selects the small-size library row and respects PN for Cyrillic series IDs", () => {
  for (const [dn, pn] of [[32, 16], [40, 10]]) {
    const choice = select(items, "check", dn, "flanged", pn, "blue", "st20");
    assert.equal(choice.item.id, `suction-table:check-010c-${dn}`);
    assert.equal(choice.price, null);
    const row = specItem(choice, "check", { connection: "flanged", pn, color: "blue", title: "Контур", totalPumpCount: 1 }, dn, "discharge", "04.11", "primaryCheckValve", "st20");
    assert.equal(row.status, "clarify");
    assert.match(row.details, new RegExp(`соединение PN${pn}`));
  }
  assert.equal(select(items, "check", 65, "flanged", 25, "blue", "st20"), null);
});
