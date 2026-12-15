import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { loadTs } from "./load-ts.mjs";

const app = new URL("../app/", import.meta.url);
const load = path => loadTs(new URL(path + ".ts", app));
const migration = await readFile(new URL("../drizzle/0021_threaded_unions.sql", import.meta.url), "utf8");
const { shippedThreadedUnions } = await load("threaded-unions");
const { threadedUnionEquipment } = await load("threaded-union-card");
const { readComponentMass } = await load("component-mass");
const { selectThreadedUnion } = await load("line-vibration");
const { assembleComponentDatabase } = await load("component-database");
const { lineCatalogItems } = await load("suction-catalog");
const { withEquipmentCadSources } = await load("equipment-cad-sources");
const { ProductCard } = await loadTs(new URL("equipment-admin-panel.tsx", app));

test("the equipment card and station draw from the same normalized, editable union catalogue", async () => {
  const sqlite = new DatabaseSync(":memory:");
  globalThis.unionTestDb = { prepare(query) {
    const statement = sqlite.prepare(query);
    return { first: () => statement.get(), all: () => ({ success: true, results: statement.all() }) };
  }};
  try {
    const { readThreadedUnions } = await loadTs(new URL("threaded-unions-server.ts", app), {
      [new URL("auth-server.ts", app).href]: "export const db=()=>globalThis.unionTestDb;",
    });
    assert.deepEqual(await readThreadedUnions(), shippedThreadedUnions);
    sqlite.exec("PRAGMA foreign_keys=ON");
    sqlite.exec(migration);
    sqlite.exec(await readFile(new URL("../drizzle/0022_approved_product_cards.sql", import.meta.url),"utf8"));
    assert.deepEqual(await readThreadedUnions(), shippedThreadedUnions);
    assert.equal(sqlite.prepare("SELECT count(*) AS n FROM threaded_union_families").get().n, 3);
    assert.equal(shippedThreadedUnions.length, 10);
    assert.equal(new Set(shippedThreadedUnions.map(row => row.id)).size, 10);

    const raw = { source: {sha256:"test"}, catalogs: [{id:"ответные-части",name:"Ответные части"}],
      statistics: {}, items: [{id:"suction-table:rf-20",catalogId:"ответные-части",family:"Ответная часть",fields:[],prices:[]}] };
    const saved = { id:"calculated-insertion:existing",catalogId:"ответные-части",family:"Вставка",fields:[],prices:[] };
    const build = unions => assembleComponentDatabase(raw, {components:[]}, [saved], unions);
    const station = build(await readThreadedUnions());
    assert(!station.catalogs.some(c => c.id === "ответные-части"));
    assert(!station.items.some(row => row.id.startsWith("suction-table:rf-")));
    assert.equal(station.items.find(row => row.id===saved.id).catalogId, "расчётные-вставки");
    const unions = station.items.filter(row => row.catalogId === "американки");
    assert.equal(unions.length,10);
    for (const row of unions) {
      const values = withEquipmentCadSources(threadedUnionEquipment(row));
      const valtec = row.id.includes("union-valtec-");
      assert.equal(new Set(row.fields.map(f => f.headerPath.join("/"))).size, row.fields.length);
      assert.equal(typeof values.values.DN, "number");
      assert.equal(typeof values.values.PN, "number");
      assert.equal(readComponentMass(row).estimated, !valtec);
      assert.equal(values.values["Цена, ₽/шт."], row.prices[0].amount);
      assert(!("fields" in values.values || "family" in values.values || "prices" in values.values));
      if (valtec) {
        assert(values.cadModels.some(m => m.path.endsWith(".stp")));
        assert.equal(values.values["Материал уплотнения"], "EPDM");
      }
      const html = renderToStaticMarkup(createElement(ProductCard,{row:values}));
      assert(html.includes(row.family));
      assert(html.includes("Присоединения"));
      for (const label of ["Марка","Серия","Тип массы","Источник массы","Источник цены","Паспорт"]) assert(!html.includes(">"+label+"<"));
      assert.equal(html.includes("Открыть паспорт (PDF)"),valtec);
      assert.equal(html.includes("TAIZHOU JIAHENG VALVES"),valtec);
      assert.equal((html.match(/>Масса, кг</g) ?? []).length, 1);
    }

    const valtecId = "suction-table:union-valtec-25";
    sqlite.prepare("UPDATE threaded_union_variants SET pn=25, price_kopecks=123456 WHERE id=?").run(valtecId);
    const updated = build(await readThreadedUnions());
    const selected = selectThreadedUnion(lineCatalogItems(updated), 25, 25);
    assert.equal(selected.id, valtecId);
    assert.equal(threadedUnionEquipment(selected).values["Цена, ₽/шт."], 1234.56);
    assert.equal(selectThreadedUnion(updated.items, 25, 40), undefined);
    sqlite.exec("DELETE FROM threaded_union_variants");
    const empty = build(await readThreadedUnions());
    assert.equal(selectThreadedUnion(lineCatalogItems(empty), 25, 16), undefined);
  } finally {
    delete globalThis.unionTestDb;
    sqlite.close();
  }
});
