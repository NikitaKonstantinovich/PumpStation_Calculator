import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { loadTs } from "./load-ts.mjs";

const app = name => new URL("../app/" + name + ".ts", import.meta.url);
const { genericEquipment, equipmentColumns, filterEquipment, filterEquipmentColumns, equipmentFilterOptions } = await loadTs(app("equipment-admin"));
const source = JSON.parse(await readFile("public/binding-components.json", "utf8"));
const items = catalog => source.items.filter(item => item.catalogId === catalog);
const row = item => genericEquipment("equipment", "binding:" + item.catalogId, item.catalogId, item);
const pipes = items("трубы");
const keys = ["Материал","DN","PN","Диаметр, мм","Толщина, мм","Линейная масса, кг/м","Цена, ₽/м","Цена, ₽/кг","Цена, ₽/т"];

test("new engineering graphs share fields and saved graphs can still read the old workbook paths", async t => {
  const rows = [row(pipes[0]),row(pipes.at(-1))];
  globalThis.pipeTestRows=rows;
  t.after(()=>{delete globalThis.pipeTestRows;});
  const stubs = {
    "equipment-catalog-server":"export const equipmentAsset=()=>{}, readEquipmentCatalog=async()=>({rows:globalThis.pipeTestRows});",
    "fastener-cards-server":"export const readFasteners=()=>{};",
    "component-insert-store-server":"export const readSavedInsertions=()=>{},savedInsertionComponent=()=>{};",
    "component-insert-catalog-server":"export const currentInsertCatalog=()=>{};",
    "manual-pump-server":"export const readManualPumps=()=>{};",
    "threaded-unions-server":"export const readThreadedUnions=()=>{};",
    "component-database":"export const assembleComponentDatabase=()=>{};",
  };
  const graph = await loadTs(app("engineering/equipment-server"),Object.fromEntries(Object.entries(stubs).map(([k,v])=>[app(k).href,v])));
  const type = (await graph.equipmentTypes()).find(type=>type.id===graph.categoryId("binding:трубы"));
  assert.ok(!type.fields.some(f=>f.name.includes("Трубы ")));
  for(const label of keys){
    const fields=type.fields.filter(f=>f.name===label);
    assert.equal(fields.length,1,label);
    for(const pipe of rows) assert.equal(graph.rowValues(pipe)[fields[0].key],pipe.values[label]);
  }
  for(const pipe of rows){
    const original=pipe.values.fields.find(f=>f.column==="I");
    let hash=2166136261;
    for(const c of original.headerPath.join(" / ")) hash=Math.imul(hash^c.charCodeAt(0),16777619);
    const oldKey="attr_"+(hash>>>0).toString(36);
    assert.equal(graph.rowValues(pipe)[oldKey],original.value);
    assert.ok(!type.fields.some(f=>f.key===oldKey));
  }
});

test("pipe sizes and quotes are shared, searchable and sortable across materials", () => {
  const records = pipes.map(row);
  assert.equal(records.length,120);
  const columns = equipmentColumns(records);
  assert.ok(!columns.some(key => /Сталь 20|AISI304/.test(key)));
  for (const key of keys) assert.equal(columns.filter(k=>k===key).length,1);
  for (const item of pipes) {
    const {values} = row(item);
    for (const key of keys) assert.ok(values[key], item.id+" "+key);
    for (const [key,col] of [["Цена, ₽/м","I"],["Цена, ₽/т","G"],["Цена, ₽/кг","J"]]) {
      assert.equal(values[key],item.prices.find(p=>p.sourceColumn===col).amount);
    }
  }
  for (const value of ["Ст20","AISI304"]) {
    const result = filterEquipment(records,{search:"",field:"Материал",value,status:"all",sort:"Цена, ₽/м",descending:false});
    assert.equal(result.length,60);
    assert.ok(result.every((r,i)=>!i || r.values["Цена, ₽/м"]>=result[i-1].values["Цена, ₽/м"]));
  }
  const changed = structuredClone(pipes[0]);
  const price = changed.prices.find(p=>p.sourceColumn==="I");
  price.amount=123.45;
  assert.equal(row(changed).values["Цена, ₽/м"],123.45);
  changed.prices.splice(changed.prices.indexOf(price),1);
  assert.equal(row(changed).values["Цена, ₽/м"],undefined);
});

test("pipe column filters combine DN, PN and material across the entire catalogue", () => {
  const records = pipes.map(row);
  const filters = new Map([["DN",new Set(["DN100","DN150"])],["PN",new Set(["PN16"])]]);
  const options = key => equipmentFilterOptions(filterEquipmentColumns(records,filters,key),key,filters.get(key));
  assert.equal(filterEquipmentColumns(records,filters).length,4);
  assert.deepEqual(options("PN"),["PN10","PN16","PN25"]);
  assert.deepEqual(options("Диаметр, мм"),["108","114,3","159","168,3"]);
  filters.set("Материал",new Set(["AISI304"]));
  assert.deepEqual(options("Диаметр, мм"),["114,3","168,3"]);
  assert.deepEqual(new Set(options("Материал")),new Set(["Ст20","AISI304"]));
  filters.set("Диаметр, мм",new Set(["114,3"]));
  const matches = filterEquipmentColumns(records,filters);
  assert.equal(matches.length,1);
  const {DN, PN, Материал} = matches[0].values;
  assert.deepEqual([DN, PN, Материал],["DN100","PN16","AISI304"]);
  filters.set("Материал",new Set(["Ст20"]));
  assert.deepEqual(filterEquipmentColumns(records,filters),[]);
  assert.deepEqual(options("Диаметр, мм"),["108","114,3","159"]);
  filters.clear();
  assert.deepEqual(filterEquipmentColumns(records,filters),records);
});

test("reducer geometry never supplies a quote and simultaneous valve and PN variants survive", async () => {
  for(const catalog of [source,JSON.parse(await readFile("public/component-insert-source.json","utf8"))]){
    const reducers=catalog.items.filter(item=>item.catalogId==="переходы");
    assert.equal(reducers.flatMap(i=>i.prices).length,648);
    assert.ok(reducers.every(i=>i.prices.every(p=>!/Диаметр|Толщина/.test(p.label))));
  }
  const reducer = structuredClone(items("переходы")[0]);
  reducer.prices.push({label:reducer.family+" / Диаметр, мм",amount:26.9,currency:"RUB",sourceColumn:"D"});
  const {values} = row(reducer);
  assert.equal(values.prices.length,1);
  assert.equal(values["Цена, ₽/шт."],398);
  assert.equal(values["Диаметр, мм"],26.9);
  assert.equal(values["Диаметр меньший, мм"],21.3);
  for (const catalog of ["задвижки","затворы","обратные-клапаны","компенсаторы"]) {
    for (const item of items(catalog)) {
      const prices = Object.entries(row(item).values).filter(([key])=>key.endsWith("Цена, ₽/шт."));
      assert.deepEqual(prices.map(p=>p[1]).sort(),item.prices.map(p=>p.amount).sort(),item.id);
    }
  }
  const kms = row(items("компенсаторы")[0]);
  for (const pn of [10,16,25]) assert.ok(kms.values["PN"+pn+" / Масса, кг"]>0);
});

test("D1 projects live scaled prices per unit, preserving source cells and rejecting only exact reducer duplicates", async t => {
  const db=new DatabaseSync(":memory:");
  t.after(()=>db.close());
  db.exec(await readFile("drizzle/0000_burly_jackpot.sql","utf8"));
  db.exec("INSERT INTO catalog_imports (id,source_file,source_sha256,source_size_bytes,source_modified_at) VALUES (1,'fixture','"+"a".repeat(64)+"',1,'2026-01-01')");
  const samples=[pipes[0],pipes.at(-1),items("переходы")[0]];
  for(const [index,item] of samples.entries()){
    const id=index+1;
    const cat=item.catalogId==="трубы"?1:2;
    db.prepare("INSERT OR IGNORE INTO component_catalogs(id,import_id,source_id,name,source_sheet) VALUES(?,1,?,?,?)").run(cat,item.catalogId,item.catalogId,item.catalogId);
    db.prepare("INSERT INTO component_families(id,catalog_id,source_id,title,source_range) VALUES(?,?,?,?,'A1:J2')").run(id,cat,item.tableId,item.family);
    db.prepare("INSERT INTO components(id,family_id,source_id,source_row) VALUES(?,?,?,2)").run(id,id,item.id);
    for(const f of item.fields.filter(f=>/^[B-J]$/.test(f.column))){
      const type=typeof f.value==="number"?"number":"text";
      const a=db.prepare("INSERT INTO attribute_definitions(family_id,source_column,key,label,header_path_json,data_type) VALUES(?,?,?,?,?,?)")
        .run(id,f.column,f.column,f.headerPath.at(-1),JSON.stringify(f.headerPath),type);
      db.prepare("INSERT INTO component_attribute_values(component_id,attribute_definition_id,value_type,numeric_value,text_value) VALUES(?,?,?,?,?)")
        .run(id,a.lastInsertRowid,type,type==="number"?f.value:null,type==="text"?f.value:null);
    }
    for(const p of item.prices) db.prepare("INSERT INTO component_prices(component_id,label,amount_microunits,source_column) VALUES(?,?,?,?)")
      .run(id,p.label,Math.round(p.amount*1e6),p.sourceColumn);
  }
  db.exec("INSERT INTO component_prices(component_id,label,amount_microunits,source_column) VALUES(3,'Переход / Диаметр, мм',26900000,'D'),(3,'Переход / Диаметр меньший, мм',1,'E')");
  const migration = await readFile("drizzle/0023_component_fields.sql","utf8");
  db.exec(migration);
  db.exec(migration);
  assert.deepEqual(db.prepare("SELECT source_column FROM component_prices WHERE component_id=3 ORDER BY source_column").all().map(r=>r.source_column),["E","I"]);
  assert.equal(db.prepare("SELECT COUNT(DISTINCT field_key) n FROM component_field_definitions WHERE family_id<=2").get().n,9);
  const all=()=>db.prepare("SELECT * FROM component_pipe_specs ORDER BY component_id").all();
  assert.deepEqual(all().map(r=>r.material),["Ст20","AISI304"]);
  assert.equal(all()[0].outer_diameter_mm,21.3);
  db.exec("UPDATE component_prices SET amount_microunits=12345,scale=100 WHERE component_id=1 AND source_column='I'");
  assert.equal(all()[0].price_rub_per_m,123.45);
  db.exec("DELETE FROM component_prices WHERE component_id=1 AND source_column='I'");
  assert.equal(all()[0].price_rub_per_m,null);
  assert.ok(all()[0].price_rub_per_kg>0);
  assert.equal(db.prepare("PRAGMA foreign_key_check").all().length,0);
});
