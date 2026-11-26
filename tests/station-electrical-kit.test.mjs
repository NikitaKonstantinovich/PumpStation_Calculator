import test from "node:test";
import assert from "node:assert/strict";
import { load, fixture, parseProjectConfig } from "./fixtures/station-specification.mjs";

const { electricalKitItems, applyElectricalKit } = await load("station-electrical-kit");
const { withElectricalKitCatalog, electricalComponentId, electricalKitComponents } = await load("electrical-kit-catalog");
const { electricalBaseValues, validateElectricalBaseValues, PUMP_CABLE_SIZES } = await load("electrical-base-values");
const { pumpMotorCurrent } = await load("pump-motor-current");
const { projectBaseChanges, applyProjectBaseUpdate } = await load("base-values-project");
const { legacyBaseSnapshot } = await load("base-values");

function work(stationType = "utility") {
  const next = fixture(), settings = next.entities["station-settings"];
  Object.assign(settings, { stationType, baseValues: legacyBaseSnapshot() });
  const main = next.entities["system-input"];
  main.selectedPumpId = "p1";
  Object.assign(next.entities["system-input-2"], { ...main, selectedPumpId: "p2", workingPumpCount: 1, reservePumpCount: 1 });
  next.entities["station-spec"].items = [];
  return { next, original: structuredClone(next), resources: { pumps: [
    { id: "p1", model: "P1", power: 90, electric: { currentA: 7 } },
    { id: "p2", model: "P2", power: 11 },
  ] }, cabinetReady: true, reasons: [] };
}
const row = (items, name) => items.find(item => item.name === name);
const quantities = items => Object.fromEntries(items.map(item => [item.name, item.quantity]));

test("каталог ЭТМ сохраняет розничную единицу продажи, цена отрезка и упаковки пересчитывается в спецификацию", () => {
  const w = work("combined");
  const empty = { catalogs: [], items: [], statistics: { componentRows: 0, pricedComponentRows: 0 } };
  const catalogue = withElectricalKitCatalog(empty);
  assert.equal(empty.items.length, 0);
  assert.equal(withElectricalKitCatalog(catalogue), catalogue);
  assert.equal(new Set(catalogue.items.map(item => item.id)).size, catalogue.items.length);
  assert.equal(catalogue.statistics.pricedComponentRows, catalogue.items.filter(item => item.prices.length).length);
  const component = key => catalogue.items.find(item => item.id === electricalComponentId(key));
  for (const size of PUMP_CABLE_SIZES) {
    const section = size.section.slice(2).replace(",", ".");
    for (const family of ["ls", "frls", "shielded-ls", "shielded-frls"]) assert.ok(component("power-" + family + "-" + section));
    assert.ok(component("ring-" + section));
  }
  for (const item of electricalKitComponents) {
    const fields = Object.fromEntries(item.fields.map(f => [f.column, f.value]));
    if (!item.prices.length) { assert.ok(!fields.retailRub); continue; }
    assert.equal(fields.source, "https://www.etm.ru/cat/nn/" + fields.etmCode);
    assert.equal(item.prices[0].currency, "RUB");
    assert.equal(item.prices[0].amount, Number((fields.retailRub / fields.unitsPerSale).toFixed(6)));
  }
  w.resources.components = structuredClone(catalogue);
  w.next.entities["station-settings"].manufacturerDiscounts = { iek: 90 };
  const rows = electricalKitItems(w);
  for (const [key, quantity, conversion] of [["heat-shrink",25,10], ["tie",25,100], ["tag",10,100], ["kup",1,1]]) {
    const material = component(key);
    const item = rows.find(r => r.equipmentId === material.id);
    assert.equal(item.quantity, quantity);
    assert.equal(item.price, material.fields.find(f => f.column === "retailRub").value / conversion);
    assert.equal(item.listPrice, item.price);
    assert.equal(item.priceCurrency, "RUB");
  }
  const ring = w.resources.components.items.find(i => i.id === electricalComponentId("ring-4"));
  ring.prices[0].amount = 123.45;
  assert.equal(electricalKitItems(w).find(i => i.equipmentId === ring.id).price, 123.45);
  ring.prices = [];
  assert.equal(electricalKitItems(w).find(i => i.equipmentId === ring.id).price, null);
  w.resources.pumps[1].electric = { currentA: 7 };
  assert.equal(row(electricalKitItems(w), "Наконечник под кольцо 1,5 мм²").quantity, 10);
});

test("паспортный ток имеет приоритет, режим обмоток учитывает напряжение, расчёт поддерживает одно- и трёхфазные насосы", () => {
  const motor = electric => pumpMotorCurrent({ power: 11, electric });
  assert.equal(motor({ current_a: "7,4 А" }).currentA, 7.4);
  assert.equal(motor({ currentA: 0, current_a: "7,4 А" }).currentA, 7.4);
  assert.equal(motor({ ratings: [{ currentA: 9 }, { currentA: 14 }] }).currentA, 14);
  assert.equal(motor({ "Номинальный ток": "4,20 / 2,43 А", "Номинальное напряжение": "3x220-230D/380-400Y В (50 Гц)" }).currentA, 2.43);
  assert.equal(motor({ ratings: [{ voltageV: 690, currentA: 12 }, { voltageV: 400, currentA: 21 }] }).currentA, 21);
  assert.equal(motor({ ratings: [{ voltageV: 230, currentA: 21 }, { voltageV: 400, currentA: 12 }] }).currentA, 12);
  assert.equal(motor({ currentA: 0 }).currentA, 11000 / (Math.sqrt(3) * 380 * .87));
  assert.equal(pumpMotorCurrent({ power: 1.5, voltage: "1х220 В (50 Гц)" }).currentA, 1500 / (220 * .87));
  assert.equal(pumpMotorCurrent({ power: null, electric: { currentA: -2 } }), null);
});

test("подбор на точной границе и сразу выше неё использует свой лист для каждого размещения ШУ", () => {
  const w = work(), settings = w.next.entities["station-settings"];
  for (const separate of [false, true]) {
    Object.assign(settings, { cabinetSeparate: separate, pumpCableLengthM: 17.5 });
    const column = separate ? "shieldedA" : "plainA", cable = separate ? "Кабель ВВГЭнг(А)-LS" : "Кабель ВВГнг(А)-LS";
    for (const [index, size] of PUMP_CABLE_SIZES.entries()) {
      w.resources.pumps[0].electric.currentA = size[column] - 12;
      assert.equal(row(electricalKitItems(w), cable + " " + size.section).quantity, 3 * (separate ? 17.5 : 2));
      w.resources.pumps[0].electric.currentA += .01;
      const nextSize = PUMP_CABLE_SIZES[index + 1], rows = electricalKitItems(w);
      if (nextSize) assert.ok(row(rows, cable + " " + nextSize.section));
      else assert.match(row(rows, cable).technicalNotes.join(" "), /превышает диапазон/);
    }
  }
});

test("оба контура, приборы, EKF, комплекты РЕОН и УКПЗА дают полный метраж и расходники без задвоения", () => {
  const w = work("combined"), spec = w.next.entities["station-spec"];
  Object.assign(w.next.entities["station-settings"], { cabinetSeparate: true, pumpCableLengthM: 14.25 });
  const instrument = (name, quantity, props) => ({ name, quantity, section: "suction", unit: "шт.", details: "", ...props });
  spec.items = [
    instrument("Преобразователь давления", 2, { option: "pressureTransducer" }),
    instrument("Реле", 2, { assemblyRole: "pressure-switch" }),
    instrument("Реле РД-2Р", 2, { assemblyRole: "primary-sensor-relay" }),
    instrument("Кронштейн концевых выключателей EKF", 2, { assemblyRole: "primary-limit-switches-bracket" }),
    instrument("Концевой выключатель EKF", 4, { assemblyRole: "primary-limit-switches-switch" }),
    instrument("Разделительный затвор", 2, { hydraulicAssembly: { accounting: "parts", parts: [
      instrument("Комплект РЕОН", 1, { assemblyRole: "separator-limit-switches-kit" }),
    ] } }),
    instrument("Комплект РЕОН", 2, { hydraulicPart: { role: "separator-limit-switches-kit" } }),
    instrument("Концевик УКПЗА v1", 1),
    instrument("Манометр", 12, { assemblyRole: "gauge" }),
    instrument("Кабель пользователя", 3, { section: "electrical", assemblyRole: "node-manual:extra" }),
  ];
  const before = structuredClone(w), applied = applyElectricalKit(w), generated = electricalKitItems(w);
  assert.deepEqual(w, before);
  assert.deepEqual(applyElectricalKit(applied), applied);
  assert(applied.next.entities["station-spec"].items.some(i => i.assemblyRole === "node-manual:extra"));
  assert.deepEqual(quantities(generated), {
    "Кабель ВВГЭнг(А)-FRLS 4×1,5": 42.75, "Кабель ВВГЭнг(А)-FRLS 4×4": 28.5,
    "Кабель МКЭШнг(А)-LS 2×0,5": 12, "Кабель КПСЭнг(А)-FRLS 1×2×0,5": 16, "Кабель КПСнг(А)-FRLS 3×2×0,5": 2,
    "Гофра DN20": 72.75, "Гофра DN25": 28.5,
    "Наконечник под кольцо 1,5 мм²": 6, "Наконечник под кольцо 4 мм²": 4, "Трубка термоусаживаемая": 25, "Стяжка кабельная": 25,
    "КУП КУП2603-И": 1, "Бирка треугольная на кабель": 40, "Провод ПуГВ 1×2,5 жёлто-зелёный": 2,
  });
  assert(generated.every(i => i.section === "electrical" && i.technicalStatus === "ready" && i.price === null));
  spec.items[5].hydraulicAssembly.accounting = "assembly";
  spec.items.splice(6, 1);
  assert.deepEqual(quantities(electricalKitItems(w)), quantities(generated));
  w.resources.pumps[1].electric = { current_a: 7 };
  const sameCable = row(electricalKitItems(w), "Кабель ВВГЭнг(А)-FRLS 4×1,5");
  assert.equal(sameCable.quantity, 71.25);
  assert.match(sameCable.details, /Контур 1.*Контур 2/);
});

test("тип НУ и жокей-насос определяют активные контуры, а пустая длина или ток остаются видимыми в составе", () => {
  const w = work(), settings = w.next.entities["station-settings"];
  for (const [stationType, jockeyPump, family, count] of [
    ["smart", true, "LS", 3], ["utility", false, "LS", 3], ["fire", false, "FRLS", 3], ["fire", true, "FRLS", 5], ["combined", false, "FRLS", 5],
  ]) {
    Object.assign(settings, { stationType, jockeyPump });
    const items = electricalKitItems(w);
    assert.equal(row(items, "Кабель ВВГнг(А)-" + family + " 4×1,5").quantity, 6);
    assert.equal(items.filter(item => item.assemblyRole.startsWith("electrical-kit:ring-terminal/")).reduce((n, item) => n + item.quantity, 0), count * 2);
  }
  Object.assign(settings, { stationType: "utility", cabinetSeparate: true });
  const empty = row(electricalKitItems(w), "Кабель ВВГЭнг(А)-LS 4×1,5");
  assert.equal(empty.quantity, 0);
  assert.match(empty.technicalNotes.join(" "), /Укажите длину/);
  settings.pumpCableLengthM = -3;
  assert.equal(row(electricalKitItems(w), "Кабель ВВГЭнг(А)-LS 4×1,5").quantity, 0);
  settings.pumpCableLengthM = 8;
  Object.assign(w.resources.pumps[0], { power: null, electric: {} });
  const unknown = row(electricalKitItems(w), "Кабель ВВГЭнг(А)-LS");
  assert.equal(unknown.quantity, 24);
  assert.match(unknown.technicalNotes.join(" "), /ток и мощность/);
  assert.equal(parseProjectConfig(w.next).entities["station-settings"].pumpCableLengthM, 8);
});

test("закреплённые запас, длина и соответствия гофры меняют подбор после обновления базовых значений", () => {
  const w = work(), old = w.next.entities["station-settings"].baseValues;
  const next = structuredClone(old), rules = electricalBaseValues();
  Object.assign(rules, { currentReserveA: 0, frameCableLengthM: 3.5 });
  rules.conduits.find(r => r.section === "4×1,5").dn = 32;
  next.values.preferences.electrical = rules;
  next.versions.preferences = "electrical-update";
  w.resources.pumps[0].electric.currentA = 19;
  assert.equal(row(electricalKitItems(w), "Кабель ВВГнг(А)-LS 4×4").quantity, 6);
  assert.equal(projectBaseChanges(w.next, next).filter(c => c.section === "preferences").length, 3);
  w.next = applyProjectBaseUpdate(w.next, next, ["preferences"]);
  const rows = electricalKitItems(w);
  assert.equal(row(rows, "Кабель ВВГнг(А)-LS 4×1,5").quantity, 10.5);
  assert.equal(row(rows, "Гофра DN32").quantity, 10.5);
  assert.equal(old.values.preferences.electrical, undefined);
  assert.deepEqual(validateElectricalBaseValues(rules), []);
  for (const change of [r => r.currentReserveA = -1, r => r.frameCableLengthM = 0, r => r.conduits[0].dn = 12.5, r => r.conduits[0].section = "4×4"]) {
    const invalid = electricalBaseValues(rules); change(invalid); assert(validateElectricalBaseValues(invalid).length);
    w.next.entities["station-settings"].baseValues.values.preferences.electrical = invalid;
    assert.equal(electricalKitItems(w)[0].technicalStatus, "incomplete");
  }
});

test("пустая строка гофры использует ближайшее большее силовое сечение, а за пределами таблицы сохраняется метраж", () => {
  const w = work(), motor = w.resources.pumps[0];
  motor.electric.currentA = 100; // 112 A, 4×35 без экрана.
  const rows = electricalKitItems(w);
  assert.equal(row(rows, "Гофра DN50").quantity, 6);
  assert.match(row(rows, "Гофра DN50").details, /по сечению 4×50/);
  motor.electric.currentA = 250;
  const missing = row(electricalKitItems(w), "Гофра для 4×120 (DN уточнить)");
  assert.equal(missing.quantity, 6);
  assert.equal(missing.technicalStatus, "incomplete");
  const rules = electricalBaseValues();
  w.next.entities["station-settings"].baseValues.values.preferences.electrical = rules;
  rules.conduits.find(r => r.section === "4×150").dn = 90;
  assert.equal(row(electricalKitItems(w), "Гофра DN90").quantity, 6);
});
