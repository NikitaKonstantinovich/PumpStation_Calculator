import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { loadTs } from "./load-ts.mjs";

const app = new URL("../app/", import.meta.url);
const load = name => loadTs(new URL(name + ".ts", app));
const { shippedFasteners, fastenerComponent, replaceFasteners, fastenersForReview } = await load("fastener-cards");
const { fastenerEquipment } = await load("product-card");
const { withEquipmentCadSources } = await load("equipment-cad-sources");
const { ProductCard } = await loadTs(new URL("equipment-admin-panel.tsx", app));
const { readComponentMass } = await load("component-mass");
const { price } = await load("line-spec-parts");
const { missingFlangeHardware } = await load("flange-hardware");

test("normalized fasteners retain sizes, trusted CAD links and missing data for each product type", () => {
  const rows = shippedFasteners.map(item => withEquipmentCadSources(fastenerEquipment(item)));
  assert.equal(new Set(rows.map(row => row.key)).size, 222);
  assert.equal(rows.filter(row => row.cadModels?.length).length, 48);
  assert.equal(rows.filter(row => row.values["Проверка размеров"]).length, 4);
  assert.equal(rows.filter(row => row.values["Масса, кг/шт."] == null).length, 2);
  const nut = rows.find(row => row.values["Тип изделия"] === "Гайка" && row.cadModels);
  const html = renderToStaticMarkup(createElement(ProductCard,{row:nut}));
  assert(html.includes("Высота гайки, мм") && html.includes("/api/admin/equipment/files?") && html.includes("Конфигурация 3D-модели"));
  assert(!html.includes("Ширина, мм") && !html.includes("Толщина шайбы, мм"));
  const washer = rows.find(row => row.values.Стандарт === "DIN 433");
  const washerHtml = renderToStaticMarkup(createElement(ProductCard,{row:washer}));
  assert(washerHtml.includes("Под резьбу крепежа") && washerHtml.includes("Наружный диаметр, мм"));
  assert(!washerHtml.includes("Шаг резьбы") && !washerHtml.includes("Открыть паспорт"));
  assert(readComponentMass(shippedFasteners.find(item=>item.id==="hardware-grover-bl03116140z")).estimated);
  const frame = {id:"frame-hardware-test",catalogId:"метизы"};
  const raw = [...shippedFasteners,frame,...[...fastenersForReview].map(id=>({id,catalogId:"метизы"}))];
  assert.deepEqual(replaceFasteners(raw,[]),[frame]);
  assert(!missingFlangeHardware([],true).some(item=>item.id==="hardware-grover-bl03116140z"));
});

test("an edited base rate, mass and family or variant document flow through the live projection", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys=ON; CREATE TABLE component_calculator_source_revision(id INTEGER PRIMARY KEY,revision INTEGER); INSERT INTO component_calculator_source_revision VALUES(1,0)");
    for (const file of ["0021_threaded_unions","0022_approved_product_cards"])
      db.exec(await readFile(new URL("../drizzle/"+file+".sql", import.meta.url),"utf8"));
    const nut = db.prepare("SELECT id,family_code FROM fastener_variants WHERE rate_unit='кг' LIMIT 1").get();
    const read = id => fastenerComponent(db.prepare("SELECT * FROM fastener_cards WHERE id=?").get(id));
    const a="a".repeat(64), b="b".repeat(64);
    db.prepare("UPDATE fastener_families SET document_sha256=? WHERE code=?").run(a,nut.family_code);
    db.prepare("UPDATE fastener_variants SET rate_microrub=165920000,mass_kg=0.0173 WHERE id=?").run(nut.id);
    const product=fastenerEquipment(read(nut.id));
    assert(Math.abs(product.values["Цена, ₽/шт."]-2.870416)<1e-12);
    assert.equal(product.values.Документация,"/api/pumps/catalog-drawings/"+a+".pdf");
    db.prepare("UPDATE fastener_variants SET document_sha256=?,mass_kg=NULL WHERE id=?").run(b,nut.id);
    assert.equal(price(read(nut.id)),null);
    assert.equal(fastenerEquipment(read(nut.id)).values.Документация,"/api/pumps/catalog-drawings/"+b+".pdf");
    db.prepare("UPDATE fastener_variants SET rate_unit='100 шт.',rate_microrub=152330000 WHERE id=?").run(nut.id);
    assert.equal(price(read(nut.id)),1.5233);
    db.prepare("UPDATE fastener_variants SET rate_microrub=0 WHERE id=?").run(nut.id);
    assert.equal(price(read(nut.id)),0);
    assert(db.prepare("SELECT revision FROM component_calculator_source_revision").get().revision>=5);
  } finally {db.close();}
});
