import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadTs } from "./load-ts.mjs";

const { suctionCatalogItems, insertionPrices } = await loadTs(new URL("../app/suction-catalog.ts", import.meta.url));
const flangeStock = JSON.parse(await readFile(new URL("../data/flange-hardware-supplement.json", import.meta.url), "utf8"));
const { isLegacyNomenclature, markLegacyNomenclature, routeNomenclature,
  LEGACY_NOMENCLATURE_CATALOG_ID, LEGACY_NOMENCLATURE_LABEL, NOMENCLATURE_STATUS_COLUMN } = await loadTs(new URL("../app/component-nomenclature.ts", import.meta.url));

test("only seven historical inserts move to old nomenclature, keeping IDs, names, pressures and prices", () => {
  const legacy = suctionCatalogItems.filter(isLegacyNomenclature);
  assert.equal(legacy.length, 7);
  assert.deepEqual(insertionPrices, { 65: 4140, 80: 4140, 100: 4140, 125: 8000, 150: 16000, 200: 32000, 250: 50000 });
  assert.deepEqual(legacy.map(item => item.id), [65, 80, 100, 125, 150, 200, 250].map(dn => `suction-table:ff-${dn}`));
  for (const item of legacy) {
    const dn = Number(item.id.split("-").at(-1));
    assert.equal(item.catalogId, LEGACY_NOMENCLATURE_CATALOG_ID);
    assert.equal(item.family, `Вставка ФФ DN${dn}–${dn}`);
    assert.deepEqual(item.prices, [{ label: "Цена из таблицы, ₽", amount: insertionPrices[dn], currency: "RUB" }]);
    assert.equal(item.fields.find(field => field.column === "PN").value, "PN16");
    assert.equal(item.fields.find(field => field.column === NOMENCLATURE_STATUS_COLUMN).value, LEGACY_NOMENCLATURE_LABEL);
    assert.deepEqual(markLegacyNomenclature(item), item);
  }
  const other = suctionCatalogItems.filter(item => !isLegacyNomenclature(item));
  const hardware = other.filter(item => item.catalogId === "метизы");
  assert.deepEqual(hardware.map(item => item.id).sort(), flangeStock.map(item => item.id).sort());
  const valtecSizes = [15, 20, 25, 32, 40, 50];
  const currentIds = [
    ...[25, 32, 40, 50].map(dn => `union-${dn}`),
    ...valtecSizes.flatMap(dn => [`check-valtec-${dn}`, `union-valtec-${dn}`]),
    ...[[25, 16], [25, 25], [32, 16], [40, 16], [65, 16]].map(([dn, pn]) => `check-library-${dn}-pn${pn}`),
    "check-010c-32", "check-010c-40",
  ];
  assert.deepEqual(other.filter(item => item.catalogId !== "метизы").map(item => item.id).sort(),
    currentIds.map(id => `suction-table:${id}`).sort());
  assert.ok(other.every(item => item.catalogId !== LEGACY_NOMENCLATURE_CATALOG_ID && !item.id.includes(":ff-")));
  for (const item of other.filter(item => item.id.startsWith("suction-table:check-010c-"))) {
    assert.equal(item.catalogId, "обратные-клапаны");
    assert.equal(item.fields.find(field => field.column === "PN").value, "PN10/16");
    assert.deepEqual(item.prices, []);
  }
});

test("catalogue routing depends on explicit classification, not an old name or directory alone", () => {
  const current = { id: "unknown", catalogId: "ответные-части", family: LEGACY_NOMENCLATURE_LABEL,
    fields: [{ column: "note", headerPath: ["Описание"], value: LEGACY_NOMENCLATURE_LABEL }], prices: [{ amount: 123 }] };
  assert.equal(isLegacyNomenclature(current), false);
  assert.equal(routeNomenclature(current), current);
  assert.equal(isLegacyNomenclature({ ...current, catalogId: LEGACY_NOMENCLATURE_CATALOG_ID }), false);
  const marked = markLegacyNomenclature(current);
  const imported = { ...marked, catalogId: "ответные-части" };
  assert.equal(routeNomenclature(imported).catalogId, LEGACY_NOMENCLATURE_CATALOG_ID);
  assert.equal(routeNomenclature(imported).id, current.id);
  assert.deepEqual(routeNomenclature(imported).prices, current.prices);
  assert.equal(imported.catalogId, "ответные-части");
});
