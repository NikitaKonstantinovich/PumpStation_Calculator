import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, readFile, rm, rename, copyFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { readCatalogSnapshot, nodeCatalogService } from "../services/local-storage/node-catalog.mjs";
import { catalogSnapshotCache } from "../services/local-storage/node-catalog-cache.mjs";
import { loadTs } from "./load-ts.mjs";
import { applyCdmCatalogScope } from "../app/cdm-catalog.mjs";

test("old snapshots exclude oval CDM executions and their issues while preserving round siblings and other series", () => {
  const item=(id,series,type)=>({variantId:id,pump:{id,manufacturer:"CNP",series,inlet:{connection_type:type},outlet:{connection_type:type}}});
  const snapshot={items:[item("oval","CDM","oval_flange"),item("round","CDM","flanged"),item("other","CDMF","oval_flange")],
    issues:[{variantId:"oval"},{variantId:"other"}],status:"ready"};
  const scoped=applyCdmCatalogScope(snapshot);
  assert.deepEqual(scoped.items.map(i=>i.variantId),["round","other"]);
  assert.deepEqual(scoped.issues,[{variantId:"other"}]);
  assert.equal(snapshot.items.length,3);
  assert.equal(applyCdmCatalogScope(scoped),scoped);
  assert.equal(applyCdmCatalogScope({...snapshot,items:[snapshot.items[0]]}).status,"empty");
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "pumpstation-node-catalog-")), path = join(directory, "catalog.sqlite");
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    INSERT INTO metadata VALUES('schema_version','fixture/v1'),('status','draft');
    CREATE TABLE manufacturers(id TEXT PRIMARY KEY,name TEXT);INSERT INTO manufacturers VALUES('m','Изготовитель');
    CREATE TABLE series(id TEXT PRIMARY KEY,manufacturer_id TEXT,code TEXT);INSERT INTO series VALUES('s','m','Серия');
    CREATE TABLE pump_types(id TEXT PRIMARY KEY,name_ru TEXT);INSERT INTO pump_types VALUES('vertical_multistage','Вертикальный');
    CREATE TABLE models(id TEXT PRIMARY KEY,series_id TEXT,pump_type_id TEXT,designation TEXT,medium TEXT,lifecycle_status TEXT,selection_enabled INTEGER,source_id TEXT,nominal_flow_m3h REAL);
    INSERT INTO models VALUES('a','s','vertical_multistage','Модель','water','source_active',1,'source-a',10),('b','s','vertical_multistage','Без кривой',NULL,'source_active',1,'source-b',NULL);
    CREATE TABLE variants(id TEXT PRIMARY KEY,model_id TEXT,designation TEXT,manufacturer_article TEXT,source_id TEXT,has_sensors INTEGER,sensor_status TEXT);
    INSERT INTO variants VALUES('variant-one','a','Общее название','article-1','v1',NULL,'unknown'),('variant-two','a','Общее название','article-2','v2',0,'confirmed_absent'),('variant-empty','b','Без данных','article-3','v3',NULL,'unknown');
    CREATE TABLE motor_configurations(variant_id TEXT PRIMARY KEY,power_kw REAL,frequency_hz REAL,speed_rpm REAL,source_id TEXT);
    INSERT INTO motor_configurations VALUES('variant-one',3,50,2900,'motor1'),('variant-two',4,50,2900,'motor2');
    CREATE TABLE curve_sets(id TEXT PRIMARY KEY,model_id TEXT,frequency_hz REAL,source_id TEXT);INSERT INTO curve_sets VALUES('set-a','a',50,'qh1');
    CREATE TABLE curves(id TEXT PRIMARY KEY,curve_set_id TEXT,kind TEXT,x_unit TEXT,y_unit TEXT);INSERT INTO curves VALUES('qh-a','set-a','qh','m3/h','m');
    CREATE TABLE curve_points(curve_id TEXT,ordinal INTEGER,flow_m3h REAL,value REAL);INSERT INTO curve_points VALUES('qh-a',0,0,45),('qh-a',1,10,30),('qh-a',2,20,0);
    CREATE TABLE price_snapshots(id TEXT PRIMARY KEY,model_id TEXT,list_amount_decimal TEXT,net_amount_decimal TEXT,currency TEXT,price_kind TEXT,source_date TEXT,source_id TEXT,discount_percent REAL);
    INSERT INTO price_snapshots VALUES('price-a','a','100','55','RUB','net','2026-01-01','price-source',45);
    CREATE TABLE variant_price_links(variant_id TEXT,price_id TEXT,applicability TEXT);INSERT INTO variant_price_links VALUES('variant-one','price-a','exact');
  `);
  db.close();
  return { directory, path, async close() { if (dirname(resolve(directory)) === resolve(tmpdir()) && basename(directory).startsWith("pumpstation-node-catalog-")) await rm(directory, {recursive:true,force:true}); } };
}
const hash = async path => createHash("sha256").update(await readFile(path)).digest("hex");

const oldChlfModel = "HM:CNP:CHLF:e067cf6ff1580dae";
const oldChlfVariant = oldChlfModel + ":1100232757";
const chlftVariant = "CNP:CHLFT:CHLFT2-20LSWPC";

test("new V2 snapshots hash the priced CHLF(T) offers and omit the superseded CHLF variants", async () => {
  const f = await fixture();
  try {
    const db = new DatabaseSync(f.path);
    db.exec(`
      UPDATE manufacturers SET name='CNP';
      INSERT INTO series VALUES('HM:CNP:CHLF','m','CHLF');
      UPDATE models SET id='${oldChlfModel}', designation='CHLF2-20', series_id='HM:CNP:CHLF', pump_type_id='horizontal_multistage' WHERE id='a';
      UPDATE variants SET id='${oldChlfVariant}',model_id='${oldChlfModel}',designation='CHLF2-20LSWSC',manufacturer_article='1100232757' WHERE id='variant-one';
      UPDATE variants SET id='${oldChlfModel}:1100240122',model_id='${oldChlfModel}',designation='CHLF2-20LSWLC',manufacturer_article='1100240122' WHERE id='variant-two';
      UPDATE curve_sets SET model_id='${oldChlfModel}' WHERE model_id='a';
      UPDATE motor_configurations SET variant_id='${oldChlfVariant}',power_kw=0.37 WHERE variant_id='variant-one';
      UPDATE motor_configurations SET variant_id='${oldChlfModel}:1100240122',power_kw=0.37 WHERE variant_id='variant-two';
    `);
    db.close();
    const before = await hash(f.path);
    const { id, created, ...payload } = readCatalogSnapshot(f.path);
    assert.ok(created);
    assert.equal(id, createHash("sha256").update(JSON.stringify(payload)).digest("hex"));
    assert.equal(readCatalogSnapshot(f.path).id, id);
    assert.equal(await hash(f.path), before);
    assert.equal(payload.items.filter(item => item.variantId.startsWith("HM:CNP:CHLF:")).length, 0);
    const replacement = payload.items.find(item => item.variantId === chlftVariant);
    assert.equal(replacement.pump.series, "CHLF(T)");
    assert.ok(replacement.pump.price > 0);
    assert.deepEqual(payload.items.filter(item => item.pump.series !== "CHLF(T)").map(item => item.variantId), ["variant-empty"]);
  } finally { await f.close(); }
});

test("registered catalogue normalizes separate variants, preserves unknowns and source data without writing the database", async () => {
  const f = await fixture();
  try {
    const before = await hash(f.path), snapshot = readCatalogSnapshot(f.path);
    assert.equal(await hash(f.path), before);assert.equal(snapshot.items.length,3);assert.equal(snapshot.sourceStatus,"draft");
    const first = snapshot.items.find(item=>item.variantId==="variant-one"), second = snapshot.items.find(item=>item.variantId==="variant-two");
    assert.equal(first.modelId,second.modelId);assert.notEqual(first.pump.id,second.pump.id);assert.equal(first.curveSetId,"set-a");assert.equal(first.frequencyHz,50);
    assert.equal(first.pump.price,55);assert.equal(first.pump.priceKind,"net");assert.equal(first.pump.inletDn,null);assert.equal(first.pump.weightKg,null);
    assert.equal(first.provenance.sensorStatus,"unknown");assert.equal(first.pump.mounting.hasSensors,null);assert.equal(second.pump.mounting.hasSensors,false);assert.equal(second.pump.price,null);
    const missing=snapshot.items.find(item=>item.variantId==="variant-empty");assert.equal(missing.pump.selectable,false);assert.equal(missing.curveSetId,null);assert.equal(missing.pump.medium,undefined);
    assert.equal(readCatalogSnapshot(f.path).id,snapshot.id);
    const db=new DatabaseSync(f.path);db.exec("UPDATE motor_configurations SET power_kw=5 WHERE variant_id='variant-one'");db.close();
    assert.notEqual(readCatalogSnapshot(f.path).id,snapshot.id);
    const changed=new DatabaseSync(f.path);changed.exec("INSERT INTO curve_sets VALUES('set-conflict','a',50,'source-other')");changed.close();const ambiguous=readCatalogSnapshot(f.path).items.find(i=>i.variantId==="variant-one");assert.equal(ambiguous.curveSetId,null);assert.equal(ambiguous.pump.selectable,false);assert(ambiguous.issues.some(issue=>issue.includes("однозначный")));
  } finally {await f.close();}
});

test("sourced execution policy removes alternative commercial offers from selection and keeps list prices discountable", async () => {
  const f = await fixture();
  try {
    const db = new DatabaseSync(f.path);
    db.exec(`
      UPDATE models SET designation='TD150-30.5/4' WHERE id='a';
      UPDATE variants SET designation='TD150-30.5/4SWHCJ' WHERE id='variant-one';
      UPDATE variants SET designation='TD150-30.5/4SWHTJ' WHERE id='variant-two';
      CREATE TABLE source_records(id TEXT PRIMARY KEY);INSERT INTO source_records VALUES('policy'),('offer'),('retail');
      CREATE TABLE series_selection_policies(series_id TEXT PRIMARY KEY,execution_suffix TEXT,source_id TEXT);
      INSERT INTO series_selection_policies VALUES('s','SWHCJ','policy');
      CREATE TABLE variant_commercial_bindings(variant_id TEXT PRIMARY KEY,designation TEXT,match_method TEXT,source_id TEXT);
      INSERT INTO variant_commercial_bindings VALUES('variant-one','TD150-30.5/4SWHCJ','exact_execution','offer');
      DELETE FROM variant_price_links;
      INSERT INTO price_snapshots VALUES('november','a','6786.25',NULL,'USD','list','2026-11-01','retail',NULL);
      INSERT INTO variant_price_links VALUES('variant-one','november','TD!C179');
    `);db.close();
    const before = await hash(f.path), snapshot = readCatalogSnapshot(f.path);
    assert.equal(await hash(f.path),before);
    assert.equal(snapshot.items.length,3);
    const one=snapshot.items.find(i=>i.variantId==='variant-one'),two=snapshot.items.find(i=>i.variantId==='variant-two');
    assert.equal(one.pump.selectable,true);assert.equal(two.pump.selectable,false);
    assert.deepEqual(one.pump.curve,two.pump.curve);
    assert.equal(one.pump.price,6786.25);assert.equal(one.pump.priceKind,'list');assert.equal(one.pump.priceCurrency,'USD');
    assert.equal(one.provenance.selectionPolicy.accepted,true);assert.equal(two.provenance.selectionPolicy.accepted,false);
    assert(one.provenance.sources.some(s=>s.id==='offer'));
    const {executePumpOperation}=await loadTs(new URL('../app/node-tools/pump-runtime.ts',import.meta.url));
    const context={values:{},defaults:{},role:'admin',resources:{pump_catalog_v2:snapshot}},run=(operation,values)=>executePumpOperation({id:operation,operation,fields:[],values:{},links:[],expressions:{}},values,context);
    const catalog=run('pump.catalog',{source:'pump_catalog_v2'}).value;
    const filtered=run('pump.filter',{catalog,request:{flowRate:10,head:30,staticHead:0,workingPumpCount:1,medium:'water'}}).value;
    assert.deepEqual(filtered.rows.map(r=>r.variantId),['variant-one']);
    const {coreCataloguePurchasePriceRub}=await loadTs(new URL('../app/pump-catalog.ts',import.meta.url));
    assert.equal(coreCataloguePurchasePriceRub(one.pump,{usdRate:100,cnyRate:14,manufacturerDiscounts:{cnp:40,aquastrong:0},}),678625);
    one.pump.manufacturer='CNP';
    assert.equal(coreCataloguePurchasePriceRub(one.pump,{usdRate:100,cnyRate:14,manufacturerDiscounts:{cnp:40,aquastrong:0}}),407175);
    for(const mutation of ["UPDATE variant_commercial_bindings SET designation='TD-otherSWHCJ'","UPDATE variant_commercial_bindings SET source_id='missing'","UPDATE series_selection_policies SET source_id='missing'"]){
      const change=new DatabaseSync(f.path);change.exec("UPDATE variant_commercial_bindings SET designation='TD150-30.5/4SWHCJ',source_id='offer'; UPDATE series_selection_policies SET source_id='policy';"+mutation);change.close();
      assert.equal(readCatalogSnapshot(f.path).items.find(i=>i.variantId==='variant-one').pump.selectable,false);
    }
  } finally {await f.close();}
});

test("source inline type reaches the type, manufacturer and series filters without changing unknown types", async () => {
  const f = await fixture();
  try {
    const db = new DatabaseSync(f.path);
    db.exec(`
      INSERT INTO pump_types VALUES('vertical_single_stage_inline','Вертикальный одноступенчатый инлайн'),('inline','Инлайн'),('unmapped_type','Неизвестный тип');
      UPDATE models SET pump_type_id='vertical_single_stage_inline' WHERE id='a';
      UPDATE models SET pump_type_id='unmapped_type',designation='Inline TD model' WHERE id='b';
    `);
    db.close();
    const before = await hash(f.path), snapshot = readCatalogSnapshot(f.path);
    assert.equal(await hash(f.path), before);
    const inline = snapshot.items.filter(item => item.modelId === "a");
    assert.equal(inline.length, 2);
    assert(inline.every(item => item.pump.type === "inline" && item.provenance.pumpType.id === "vertical_single_stage_inline"));
    assert.equal(snapshot.items.find(item => item.modelId === "b").pump.type, "unknown");
    const { executePumpOperation } = await loadTs(new URL("../app/node-tools/pump-runtime.ts", import.meta.url));
    const sourceBefore = JSON.stringify(snapshot);
    const context = { values: {}, defaults: {}, role: "admin", resources: { pump_catalog_v2: snapshot } };
    const run = (operation, values) => executePumpOperation({ id: operation, operation, fields: [], values: {}, links: [], expressions: {} }, values, context);
    const catalog = run("pump.catalog", { source: "pump_catalog_v2" }).value;
    const types = run("pump.options", { catalog, attribute: "type" }).options;
    assert.deepEqual(types.find(option => option.value === "inline"), { value: "inline", label: "Вертикальный in-line" });
    assert.deepEqual(run("pump.options", { catalog, attribute: "manufacturer", type: "inline" }).options, [{ value: "Изготовитель", label: "Изготовитель" }]);
    assert.deepEqual(run("pump.options", { catalog, attribute: "series", type: "inline", manufacturer: "Изготовитель" }).options, [{ value: "Серия", label: "Серия" }]);
    const filtered = run("pump.filter", { catalog, type: "inline", request: { flowRate: 10, head: 30, staticHead: 0, workingPumpCount: 1, medium: "water" } }).value;
    assert.deepEqual(filtered.rows.map(row => row.variantId).sort(), ["variant-one", "variant-two"]);
    assert.equal(JSON.stringify(snapshot), sourceBefore);
    const canonical = new DatabaseSync(f.path);
    canonical.exec("UPDATE models SET pump_type_id='inline' WHERE id='a'");
    canonical.close();
    assert(readCatalogSnapshot(f.path).items.filter(item => item.modelId === "a").every(item => item.pump.type === "inline"));
  } finally { await f.close(); }
});

test("horizontal source statuses reach selection without admitting disabled, draft or unknown records", async () => {
  const f = await fixture();
  try {
    const db = new DatabaseSync(f.path);
    db.exec("UPDATE models SET pump_type_id='horizontal_multistage' WHERE id='a'");
    const { executePumpOperation } = await loadTs(new URL("../app/node-tools/pump-runtime.ts", import.meta.url));
    for (const status of ["source_record", "historical_source_record_with_official_technical_evidence", "official_selector_visible", "source_active; current_PDF_match_is_separate_evidence", "draft", "retired", "unrecognized"]) {
      db.prepare("UPDATE models SET lifecycle_status=?,selection_enabled=1 WHERE id='a'").run(status);
      const snapshot = readCatalogSnapshot(f.path);
      const context = { values: {}, defaults: {}, role: "admin", resources: { pump_catalog_v2: snapshot } };
      const run = (operation, values) => executePumpOperation({ id: operation, operation, fields: [], values: {}, links: [], expressions: {} }, values, context);
      const catalog = run("pump.catalog", { source: "pump_catalog_v2" }).value;
      const filtered = run("pump.filter", { catalog, type: "horizontal_multistage", request: { flowRate: 10, head: 30, staticHead: 0, workingPumpCount: 1, medium: "water" } }).value;
      const allowed = !["draft", "retired", "unrecognized"].includes(status);
      assert.equal(filtered.rows.length, allowed ? 2 : 0, status);
      db.exec("UPDATE models SET selection_enabled=0 WHERE id='a'");
      assert(readCatalogSnapshot(f.path).items.filter(i => i.modelId === "a").every(i => !i.pump.selectable), status);
    }
    db.close();
  } finally { await f.close(); }
});

test("TD links original curves through the sourced series frequency and exact motor speed without changing raw facts", async () => {
  const f = await fixture();
  try {
    const db = new DatabaseSync(f.path);
    db.exec(`
      UPDATE manufacturers SET name='CNP';UPDATE series SET id='CNP:TD',code='TD';
      UPDATE models SET series_id='CNP:TD',pump_type_id='vertical_single_stage_inline';
      ALTER TABLE models ADD COLUMN reference_frequency_hz REAL;
      ALTER TABLE models ADD COLUMN reference_speed_rpm REAL;
      UPDATE models SET reference_frequency_hz=50,reference_speed_rpm=2900;
      UPDATE motor_configurations SET frequency_hz=NULL;
      ALTER TABLE curve_sets ADD COLUMN reference_speed_rpm REAL;UPDATE curve_sets SET reference_speed_rpm=2900;
      CREATE TABLE inline_series_profiles(series_id TEXT,default_frequency_hz REAL,source_id TEXT);
      INSERT INTO inline_series_profiles VALUES('CNP:TD',50,'td-facts');
      CREATE TABLE source_records(id TEXT,archive_path TEXT,json_pointer TEXT,record_sha256 TEXT);
      INSERT INTO source_records VALUES('td-facts','td.json.gz','/facts','source-hash');
    `);
    const before = await hash(f.path), item = () => readCatalogSnapshot(f.path).items.find(i => i.variantId === 'variant-one');
    const selected = item();
    assert.equal(selected.pump.selectable, true);assert.equal(selected.curveSetId, 'set-a');
    assert.deepEqual(selected.pump.curve, [[0,45],[10,30],[20,0]]);
    assert.equal(selected.frequencyHz,50);assert.equal(selected.pump.electric.frequencyHz,50);
    assert.equal(selected.provenance.motorFrequency.sourceId,'td-facts');
    assert(selected.provenance.sources.some(s=>s.id==='td-facts'));
    assert.equal(await hash(f.path),before);assert.equal(db.prepare('SELECT frequency_hz FROM motor_configurations LIMIT 1').get().frequency_hz,null);
    for (const [statement,restore] of [
      ["UPDATE motor_configurations SET frequency_hz=60","UPDATE motor_configurations SET frequency_hz=NULL"],
      ["UPDATE motor_configurations SET speed_rpm=1450","UPDATE motor_configurations SET speed_rpm=2900"],
      ["UPDATE motor_configurations SET speed_rpm=NULL","UPDATE motor_configurations SET speed_rpm=2900"],
      ["UPDATE models SET reference_frequency_hz=60","UPDATE models SET reference_frequency_hz=50"],
      ["UPDATE inline_series_profiles SET source_id='missing'","UPDATE inline_series_profiles SET source_id='td-facts'"],
      ["UPDATE curve_sets SET reference_speed_rpm=1450","UPDATE curve_sets SET reference_speed_rpm=2900"],
      ["INSERT INTO curve_sets VALUES('ambiguous','a',50,'other',2900)","DELETE FROM curve_sets WHERE id='ambiguous'"],
      ["UPDATE models SET series_id='other'","UPDATE models SET series_id='CNP:TD'"],
    ]) {
      if (statement.includes("series_id='other'")) db.exec("INSERT INTO series VALUES('other','m','Other')");
      db.exec(statement);assert.equal(item().pump.selectable,false,statement);db.exec(restore);
    }
    db.exec("CREATE TABLE preferred_curve_sets(model_id TEXT,curve_set_id TEXT,applicability TEXT,source_id TEXT);INSERT INTO curve_sets VALUES('wrong-speed','a',50,'other',1450);INSERT INTO preferred_curve_sets VALUES('a','wrong-speed','Explicit','source')");
    assert.equal(item().pump.selectable,false,'An explicit conflicting preferred curve cannot be bypassed');
    db.close();
  } finally {await f.close();}
});

test("preferred curve uses the source-approved set and preserves alternative curves and snapshot identity", async () => {
  const f = await fixture();
  try {
    const db = new DatabaseSync(f.path);
    db.exec(`
      CREATE TABLE preferred_curve_sets(model_id TEXT,curve_set_id TEXT,applicability TEXT,source_id TEXT);
      INSERT INTO curve_sets VALUES('preferred','a',50,'preferred-source');
      INSERT INTO curves VALUES('qh-preferred','preferred','qh','m3/h','m');
      INSERT INTO curve_points VALUES('qh-preferred',0,0,50),('qh-preferred',1,10,35),('qh-preferred',2,20,5);
      INSERT INTO preferred_curve_sets VALUES('a','preferred','Exact manufacturer table','preference-source');
    `);
    const before = await hash(f.path), first = readCatalogSnapshot(f.path), item = first.items.find(i => i.variantId === "variant-one");
    assert.equal(await hash(f.path), before);
    assert.equal(item.curveSetId, "preferred");
    assert.deepEqual(item.pump.curve, [[0,50],[10,35],[20,5]]);
    assert.equal(item.pump.selectable, true);
    assert.equal(item.provenance.curveSelection.matchedBy, "frequency_hz");
    assert.equal(item.provenance.curveSelection.source_id, "preference-source");
    db.exec("UPDATE preferred_curve_sets SET curve_set_id='set-a'");
    const second = readCatalogSnapshot(f.path);
    assert.notEqual(second.id, first.id);
    assert.deepEqual(second.items.find(i => i.variantId === "variant-one").pump.curve, [[0,45],[10,30],[20,0]]);
    assert.deepEqual(item.pump.curve, [[0,50],[10,35],[20,5]]);
    db.close();
  } finally { await f.close(); }
});

test("invalid, foreign, duplicated and frequency-conflicting curve preferences never silently fall back", async () => {
  const f = await fixture();
  try {
    const db = new DatabaseSync(f.path);
    db.exec(`
      CREATE TABLE preferred_curve_sets(model_id TEXT,curve_set_id TEXT,applicability TEXT,source_id TEXT);
      INSERT INTO curve_sets VALUES('foreign','b',50,'foreign-source'),('wrong-frequency','a',60,'other-source');
      INSERT INTO preferred_curve_sets VALUES('a','missing','Exact','source');
    `);
    for (const id of ["missing", "foreign", "wrong-frequency"]) {
      db.prepare("UPDATE preferred_curve_sets SET curve_set_id=?").run(id);
      const item = readCatalogSnapshot(f.path).items.find(i => i.variantId === "variant-one");
      assert.equal(item.curveSetId, null, id);assert.equal(item.pump.selectable, false, id);
    }
    db.exec("UPDATE preferred_curve_sets SET curve_set_id='set-a'; INSERT INTO preferred_curve_sets SELECT * FROM preferred_curve_sets");
    assert.equal(readCatalogSnapshot(f.path).items.find(i => i.variantId === "variant-one").pump.selectable, false);
    db.close();
  } finally { await f.close(); }
});

test("preferred curves without Hz require a confirmed matching motor speed and retain unknown Hz", async () => {
  const f = await fixture();
  try {
    const db = new DatabaseSync(f.path);
    db.exec(`
      ALTER TABLE curve_sets ADD COLUMN reference_speed_rpm REAL;
      UPDATE curve_sets SET frequency_hz=NULL,reference_speed_rpm=2900;
      CREATE TABLE preferred_curve_sets(model_id TEXT,curve_set_id TEXT,applicability TEXT,source_id TEXT);
      INSERT INTO preferred_curve_sets VALUES('a','set-a','Exact manufacturer table','source');
    `);
    const item = () => readCatalogSnapshot(f.path).items.find(i => i.variantId === "variant-one");
    assert.equal(item().pump.selectable, true);
    assert.equal(item().provenance.curveSet.frequency_hz, null);
    assert.equal(item().provenance.curveSelection.matchedBy, "speed_rpm");
    assert.equal(item().pump.frequencyHz, 50);
    db.exec("UPDATE motor_configurations SET speed_rpm=1450 WHERE variant_id='variant-one'");
    assert.equal(item().pump.selectable, false);
    db.exec("UPDATE motor_configurations SET speed_rpm=NULL,frequency_hz=NULL WHERE variant_id='variant-one'");
    assert.equal(item().pump.selectable, false);
    db.exec("UPDATE motor_configurations SET speed_rpm=2900,frequency_hz=60 WHERE variant_id='variant-one';UPDATE curve_sets SET frequency_hz=50");
    assert.equal(item().pump.selectable, false);
    db.close();
  } finally { await f.close(); }
});

test("preferred invalid Q/H points cannot be replaced by a valid alternative", async () => {
  const f = await fixture();
  try {
    const db = new DatabaseSync(f.path);
    db.exec(`
      CREATE TABLE preferred_curve_sets(model_id TEXT,curve_set_id TEXT,applicability TEXT,source_id TEXT);
      INSERT INTO curve_sets VALUES('invalid','a',50,'source');
      INSERT INTO curves VALUES('qh-invalid','invalid','qh','m3/h','m');
      INSERT INTO curve_points VALUES('qh-invalid',0,0,30),('qh-invalid',1,0,20);
      INSERT INTO preferred_curve_sets VALUES('a','invalid','Exact','source');
    `);
    db.close();
    const item = readCatalogSnapshot(f.path).items.find(i => i.variantId === "variant-one");
    assert.equal(item.curveSetId, "invalid");assert.equal(item.pump.selectable, false);assert.deepEqual(item.pump.curve, []);
  } finally { await f.close(); }
});

test("owner-approved CUC executions enter selection with null motor Hz/rpm and no blanket exception", async () => {
  const f = await fixture();
  try {
    const db = new DatabaseSync(f.path);
    db.exec(`CREATE TABLE preferred_curve_sets(model_id TEXT,curve_set_id TEXT,applicability TEXT,source_id TEXT);
      ALTER TABLE curve_sets ADD COLUMN reference_speed_rpm REAL;`);
    const executions = [
      ["HM:WELLMIX:CUC:22fa6be6ffd1ce41", "11019926", "CUC 20-10T"],
      ["HM:WELLMIX:CUC:1da35824cb0232d7", "11019924", "CUC 20-20T"],
      ["HM:WELLMIX:CUC:50c07a99bab45d5b", "11019923", "CUC 20-30T"],
    ];
    for (const [model, article, name] of executions) {
      const variant = model + ":" + article, set = model + ":curve-set:0", curve = set + ":qh";
      db.prepare("INSERT INTO models VALUES(?, 's', 'horizontal_multistage', ?, 'water', 'historical_source_record_with_official_technical_evidence', 1, 'source', 10)").run(model, name);
      db.prepare("INSERT INTO variants VALUES(?,?,?,?, 'source',NULL,'unknown')").run(variant, model, name, article);
      db.prepare("INSERT INTO motor_configurations VALUES(?,NULL,NULL,NULL,'source')").run(variant);
      db.prepare("INSERT INTO curve_sets VALUES(?,?,NULL,'source',2900)").run(set, model);
      db.prepare("INSERT INTO curves VALUES(?,?,'qh','m3/h','m')").run(curve, set);
      db.prepare("INSERT INTO curve_points SELECT ?,ordinal,flow_m3h,value FROM curve_points WHERE curve_id='qh-a'").run(curve);
      db.prepare("INSERT INTO preferred_curve_sets VALUES(?,?,'Exact factory article','source')").run(model, set);
    }
    const snapshot = readCatalogSnapshot(f.path);
    for (const [model, article] of executions) {
      const item = snapshot.items.find(i => i.variantId === model + ":" + article);
      assert.equal(item.pump.selectable, true);
      assert.deepEqual(item.pump.curve, [[0,45],[10,30],[20,0]]);
      for (const value of [item.frequencyHz, item.pump.frequencyHz, item.pump.speedRpm, item.pump.electric.frequencyHz, item.pump.electric.speedRpm]) assert.equal(value, null);
      assert.equal(item.provenance.curveSelection.matchedBy, "owner_approved_exact_curve");
      assert.equal(item.provenance.curveSet.reference_speed_rpm, 2900); // Curve provenance is not a motor rating.
    }
    const { executePumpOperation } = await loadTs(new URL("../app/node-tools/pump-runtime.ts", import.meta.url));
    const context = { values: {}, defaults: {}, role: "admin", resources: { pump_catalog_v2: snapshot } };
    const run = (operation, values) => executePumpOperation({ id: operation, operation, fields: [], values: {}, links: [], expressions: {} }, values, context);
    const catalog = run("pump.catalog", { source: "pump_catalog_v2" }).value;
    const filtered = run("pump.filter", { catalog, type: "horizontal_multistage", request: { flowRate: 10, head: 30, staticHead: 0, workingPumpCount: 1, medium: "water" } }).value;
    assert.equal(filtered.rows.length, 3);
    const reserved = run("pump.reserve", { candidates: filtered, minimum: -5 }).value;
    assert.equal(run("pump.measure", { candidates: reserved, pricing: {} }).value.rows.filter(row => row.selectable).length, 3);

    const [model, article] = executions[0], variant = model + ":" + article, set = model + ":curve-set:0";
    db.prepare("INSERT INTO variants SELECT 'unapproved',model_id,designation,manufacturer_article,source_id,has_sensors,sensor_status FROM variants WHERE id=?").run(variant);
    db.exec("INSERT INTO motor_configurations VALUES('unapproved',NULL,NULL,NULL,'source')");
    assert.equal(readCatalogSnapshot(f.path).items.find(i => i.variantId === "unapproved").pump.selectable, false);
    db.prepare("UPDATE motor_configurations SET frequency_hz=60 WHERE variant_id=?").run(variant);
    db.prepare("UPDATE curve_sets SET frequency_hz=50 WHERE id=?").run(set);
    assert.equal(readCatalogSnapshot(f.path).items.find(i => i.variantId === variant).pump.selectable, false);
    db.prepare("UPDATE motor_configurations SET frequency_hz=NULL WHERE variant_id=?").run(variant);
    db.prepare("UPDATE preferred_curve_sets SET curve_set_id='set-a' WHERE model_id=?").run(model);
    assert.equal(readCatalogSnapshot(f.path).items.find(i => i.variantId === variant).pump.selectable, false);
    db.close();
  } finally { await f.close(); }
});

test("source rejects unregistered queries and distinguishes an empty catalogue from a missing or invalid source",async()=>{
  const f=await fixture();
  const service=nodeCatalogService(f.path);
  try {
    const req=path=>new Request("http://catalog.internal"+path);
    assert.equal((await service(req("/snapshot?source=pump_catalog_v2&path=other.sqlite"))).status,400);
    assert.equal((await service(req("/snapshot?source=legacy"))).status,400);
    const unavailable=nodeCatalogService(join(f.directory,"missing.sqlite"));assert.equal((await unavailable(req("/snapshot?source=pump_catalog_v2"))).status,503);
    const db=new DatabaseSync(f.path);db.exec("DELETE FROM variants");db.close();
    const response=await service(req("/snapshot?source=pump_catalog_v2"));assert.equal(response.status,200);assert.equal((await response.json()).status,"empty");
  } finally {service.close();await f.close();}
});

async function dimensionFixture() {
  const f=await fixture(),db=new DatabaseSync(f.path);
  db.exec(`
    ALTER TABLE models ADD COLUMN family_id TEXT;UPDATE models SET family_id='family-a' WHERE id='a';
    CREATE TABLE dimension_definitions(code TEXT PRIMARY KEY,name_ru TEXT,unit TEXT,meaning TEXT);
    INSERT INTO dimension_definitions VALUES('overall_height','Общая высота','mm','От опоры'),('base_length','Длина основания','mm','Вдоль потока');
    CREATE TABLE dimension_sets(id TEXT PRIMARY KEY,model_id TEXT,exact_designation TEXT,scope TEXT,source_document_name TEXT,source_document_sha256 TEXT,document_page INTEGER,applicability TEXT,source_id TEXT);
    CREATE TABLE dimension_values(dimension_set_id TEXT,source_key TEXT,source_symbol TEXT,dimension_code TEXT,value_mm REAL,mapping_status TEXT,value_method TEXT);
    CREATE TABLE preferred_dimension_sets(variant_id TEXT,dimension_set_id TEXT,printed_page INTEGER,applicability TEXT,source_id TEXT);
    CREATE TABLE inline_dimension_selections(model_id TEXT,dimension_set_id TEXT,evidence_level TEXT,source_id TEXT);
    CREATE TABLE catalogue_geometry_profiles(id TEXT PRIMARY KEY,family_id TEXT,axis_definition TEXT,applicability TEXT,source_id TEXT,pdf_page INTEGER,printed_page INTEGER);
    CREATE TABLE catalogue_geometry_values(profile_id TEXT,code TEXT,value REAL,unit TEXT,source_symbol TEXT,source_dimension_text TEXT,dimension_code TEXT);
    CREATE TABLE variant_geometry_bindings(variant_id TEXT,profile_id TEXT,applicability TEXT);
    CREATE TABLE assets(id TEXT PRIMARY KEY,kind TEXT,path TEXT);
    INSERT INTO assets VALUES('local-file','dimension_image','C:/private/library/pump.png'),('public-file','dimension_image','frontend/public/drawings/pump.png');
    CREATE TABLE external_asset_references(variant_id TEXT,kind TEXT,url TEXT,local_asset_id TEXT);
    INSERT INTO external_asset_references VALUES('variant-one','drawing_pdf','https://manufacturer.example/pump.pdf','local-file');
  `);
  return {...f,db,async close(){db.close();await f.close();}};
}

test("variant dimension preferences keep separate exact bindings, source symbols, scope and provenance without inventing asset URLs",async()=>{
  const f=await dimensionFixture();
  try {
    f.db.exec(`
      INSERT INTO dimension_sets VALUES('d1','a','Общее название','designation','C:/private/catalogue/official.pdf','hash-one',7,'catalogue_designation_not_factory_as_built','dims-one'),('d2','a','Общее название','designation','official2.pdf','hash-two',8,'another_motor_execution','dims-two');
      INSERT INTO dimension_values VALUES('d1','H','H','overall_height',800,'semantic_source_key','official_source'),('d1','H1','H1',NULL,250,'symbol_only','source_symbol'),('d1','H-alternative','H','overall_height',999,'alternative_execution','other_motor'),('d2','H','H','overall_height',900,'semantic_source_key','official_source');
      INSERT INTO preferred_dimension_sets VALUES('variant-one','d1',6,'selected_variant_binding','pref-one'),('variant-two','d2',7,'selected_variant_binding','pref-two');
    `);
    const before=await hash(f.path),snapshot=readCatalogSnapshot(f.path),first=snapshot.items.find(item=>item.variantId==='variant-one'),second=snapshot.items.find(item=>item.variantId==='variant-two');
    assert.equal(await hash(f.path),before);assert.equal(first.pump.dimensions.overall_height,800);assert.equal(second.pump.dimensions.overall_height,900);
    assert.equal(first.pump.dimensions.scope,'variant_bound_designation');assert.equal(first.pump.dimensions.sourceValues.length,3);assert.equal(first.pump.dimensions.sourceValues.find(row=>row.key==='H1').code,null);assert.equal(first.pump.dimensions.H1,undefined);
    assert.equal(first.provenance.dimensions.document,'official.pdf');assert.equal(first.provenance.dimensions.documentSha256,'hash-one');assert.equal(first.provenance.dimensions.page,7);assert.equal(first.provenance.dimensions.printedPage,6);assert.equal(first.provenance.dimensions.sourceId,'dims-one');assert.equal(first.provenance.dimensions.bindingSourceId,'pref-one');
    assert(first.issues.some(issue=>issue.includes('Альтернативные')));assert.equal(first.pump.drawing,null);assert.equal(first.pump.assets,undefined);
    assert(!JSON.stringify(first.pump).includes('C:/private'));assert(!JSON.stringify(first.pump).includes('/drawings/pump.png'));assert(!JSON.stringify(first.pump).includes('manufacturer.example'));
  } finally {await f.close();}
});

test("model reference dimensions and literal designation references never become verified factory article dimensions",async()=>{
  const f=await dimensionFixture();
  try {
    f.db.exec(`
      INSERT INTO dimension_sets VALUES('reference','b',NULL,'model_reference','reference.pdf','hash-ref',2,'reference_not_every_pressure_variant','ref-source'),('designation','a','Общее название','designation','designation.pdf','hash-exact',4,'exact_designation_only','designation-source');
      INSERT INTO dimension_values VALUES('reference','H','H','overall_height',1000,'semantic_source_key','model_reference'),('designation','H','H','overall_height',850,'semantic_source_key','exact_designation');
      INSERT INTO inline_dimension_selections VALUES('b','reference','official_model_table','inline-source');
    `);
    const snapshot=readCatalogSnapshot(f.path),reference=snapshot.items.find(item=>item.variantId==='variant-empty'),designation=snapshot.items.find(item=>item.variantId==='variant-one');
    assert.equal(reference.pump.dimensions.scope,'model_reference');assert.equal(reference.pump.dimensions.overall_height,1000);assert.equal(reference.provenance.dimensions.selection,'explicit_model_selection');assert(reference.pump.dimensions.note.includes('не подтверждена'));
    assert.equal(designation.pump.dimensions.scope,'designation_reference');assert.equal(designation.pump.dimensions.overall_height,850);assert.equal(designation.provenance.dimensions.selection,'exact_designation_reference');assert(designation.pump.dimensions.note.includes('привязка к артикулу отсутствует'));
    f.db.exec("UPDATE dimension_sets SET exact_designation='Other manufacturer execution' WHERE id='designation'");
    assert.equal(readCatalogSnapshot(f.path).items.find(item=>item.variantId==='variant-one').pump.dimensions,undefined);
  } finally {await f.close();}
});

test("ambiguous dimension sets, conflicting semantic values and wrong model bindings remain explicitly unknown",async()=>{
  const f=await dimensionFixture();
  try {
    f.db.exec(`
      INSERT INTO dimension_sets VALUES('d1','a','Общее название','designation','one.pdf','h1',1,'exact','s1'),('d2','a','Общее название','designation','two.pdf','h2',2,'exact','s2');
      INSERT INTO dimension_values VALUES('d1','H','H','overall_height',800,'semantic_source_key','source'),('d2','H','H','overall_height',900,'semantic_source_key','source');
    `);
    let item=readCatalogSnapshot(f.path).items.find(item=>item.variantId==='variant-one');
    assert.equal(item.pump.dimensions.scope,'unknown');assert.equal(item.pump.dimensions.overall_height,undefined);assert(item.issues.some(issue=>issue.includes('однозначный набор')));
    f.db.exec("INSERT INTO preferred_dimension_sets VALUES('variant-one','d1',1,'explicit','pref');INSERT INTO dimension_values VALUES('d1','H-conflict','H','overall_height',801,'semantic_source_key','other_source')");
    item=readCatalogSnapshot(f.path).items.find(item=>item.variantId==='variant-one');
    assert.equal(item.pump.dimensions.overall_height,null);assert.equal(item.pump.dimensions.sourceValues.length,2);assert(item.issues.some(issue=>issue.includes('Неоднозначные значения')));
    f.db.exec("UPDATE dimension_sets SET model_id='b' WHERE id='d1'");
    item=readCatalogSnapshot(f.path).items.find(item=>item.variantId==='variant-one');
    assert.equal(item.pump.dimensions.scope,'unknown');assert(item.issues.some(issue=>issue.includes('не соответствует модели')));
  } finally {await f.close();}
});

test("explicit family geometry stays in its own scoped block and is never inferred for another execution",async()=>{
  const f=await dimensionFixture();
  try {
    f.db.exec(`
      INSERT INTO catalogue_geometry_profiles VALUES('base','family-a','x along flow','motor_independent_base','base-source',10,9);
      INSERT INTO catalogue_geometry_values VALUES('base','base_length_along_flow',150,'mm',NULL,'150','base_length'),('base','mounting_hole_count',4,'count',NULL,'4',NULL);
      INSERT INTO variant_geometry_bindings VALUES('variant-one','base','exact_listed_execution');
    `);
    const before=await hash(f.path),snapshot=readCatalogSnapshot(f.path),first=snapshot.items.find(item=>item.variantId==='variant-one'),second=snapshot.items.find(item=>item.variantId==='variant-two');
    assert.equal(await hash(f.path),before);assert.equal(first.pump.dimensions.scope,'unknown');assert.equal(first.pump.dimensions.base_length,undefined);assert.equal(first.pump.dimensions.baseGeometry.base_length,150);assert.equal(first.pump.dimensions.baseGeometry.scope,'variant_bound_family_geometry');assert.equal(first.pump.dimensions.baseGeometry.sourceValues.find(row=>row.key==='mounting_hole_count').unit,'count');assert.equal(first.provenance.dimensions.baseGeometry.sourceId,'base-source');assert.equal(second.pump.dimensions,undefined);
    f.db.exec("UPDATE catalogue_geometry_profiles SET family_id='different-family'");
    const rejected=readCatalogSnapshot(f.path).items.find(item=>item.variantId==='variant-one');assert.equal(rejected.pump.dimensions,undefined);assert(rejected.issues.some(issue=>issue.includes('Геометрия основания')));
  } finally {await f.close();}
});

test("immutable stored snapshots retain old catalogue data after live source changes and pinned lookup never falls back",async()=>{
  const f=await fixture(), sql=new DatabaseSync(":memory:");
  const service=nodeCatalogService(f.path);
  const unique="__nodeCatalog"+crypto.randomUUID().replaceAll("-","");
  try {
    sql.exec(await readFile(new URL("../drizzle/0018_node_catalog_snapshots.sql",import.meta.url),"utf8"));
    class Statement {constructor(query,params=[]){this.query=query;this.params=params;}bind(...params){return new Statement(this.query,params);}async first(){return sql.prepare(this.query).get(...this.params)??null;}async all(){return{results:sql.prepare(this.query).all(...this.params)};}async run(){return{meta:{changes:sql.prepare(this.query).run(...this.params).changes}};}}
    globalThis[unique]={db:{prepare:query=>new Statement(query),async batch(statements){sql.exec("BEGIN");try{const result=[];for(const statement of statements)result.push(await statement.run());sql.exec("COMMIT");return result;}catch(e){sql.exec("ROLLBACK");throw e;}}},service:{fetch:request=>service(typeof request==="string"?new Request(request):request)}};
    const base=new URL("../app/",import.meta.url), replacements={
      [new URL("auth-server.ts",base).href]:`export const db=()=>globalThis.${unique}.db;export const currentUser=async request=>request.headers.has("x-role")?{role:request.headers.get("x-role")}:null;export const json=(v,status=200,headers={})=>Response.json(v,{status,headers});`,
      [new URL("node-tools/catalog-binding-server.ts",base).href]:`export const catalogService=()=>globalThis.${unique}.service;`,
      [new URL("release-policy.ts",base).href]:"export const IS_BETA=false;"
    };
    const server=await loadTs(new URL("node-tools/catalog-server.ts",base),replacements), route=await loadTs(new URL("api/node-catalog/route.ts",base),replacements);
    assert.equal((await route.GET(new Request("http://fixture/api/node-catalog?source=pump_catalog_v2"))).status,401);
    assert.equal((await route.GET(new Request("http://fixture/api/node-catalog?source=other",{headers:{"x-role":"base"}}))).status,400);
    const old=await server.catalogSnapshot(), db=new DatabaseSync(f.path);db.exec("UPDATE motor_configurations SET power_kw=6 WHERE variant_id='variant-one'");db.close();
    const current=await server.catalogSnapshot();assert.notEqual(current.id,old.id);assert.equal((await server.catalogSnapshot(old.id)).items.find(i=>i.variantId==="variant-one").pump.power,3);
    assert.equal((await server.catalogSnapshot(current.id)).items.find(i=>i.variantId==="variant-one").pump.power,6);
    globalThis[unique].service=undefined;assert.equal((await server.catalogSnapshot(old.id)).id,old.id);await assert.rejects(()=>server.catalogSnapshot(),/не подключён/);await assert.rejects(()=>server.catalogSnapshot("0".repeat(64)),e=>e.status===404);
    await assert.rejects(()=>server.catalogSnapshot("invalid"),e=>e.status===400);
    sql.prepare("INSERT INTO node_catalog_snapshots(id,source,header) VALUES(?,?,?)").run("c".repeat(64),"pump_catalog_v2","{");await assert.rejects(()=>server.catalogSnapshot("c".repeat(64)),e=>e instanceof server.CatalogError&&e.status===503);
    assert.throws(()=>sql.exec("UPDATE node_catalog_chunks SET payload='[]'"),/immutable/);assert.throws(()=>sql.exec("DELETE FROM node_catalog_snapshots"),/immutable/);
  } finally {delete globalThis[unique];sql.close();service.close();await f.close();}
});

test("catalogue reader selects article kind without evaluating unrelated view columns", async()=>{
  const f=await fixture();
  try {
    const db=new DatabaseSync(f.path);
    db.exec("CREATE VIEW v_catalog AS SELECT id AS variant_id, 'manufacturer' AS article_kind, json('invalid') AS unused_expensive_field FROM variants");
    db.close();
    assert(readCatalogSnapshot(f.path).items.every(item=>item.provenance.articleKind==='manufacturer'));
  } finally {await f.close();}
});

test("prepared catalogue reuses its snapshot and detects WAL commits with an open writer",async()=>{
  const f=await fixture(),writer=new DatabaseSync(f.path);
  writer.exec("PRAGMA journal_mode=WAL; INSERT INTO metadata VALUES('cache_test','wal')");
  let reads=0;
  const cache=catalogSnapshotCache(f.path,path=>{reads++;return readCatalogSnapshot(path);});
  try {
    const old=await cache.current();
    assert.strictEqual(await cache.current(),old);assert.equal(reads,1);
    writer.exec("UPDATE motor_configurations SET power_kw=7 WHERE variant_id='variant-one'");
    const next=await cache.current();assert.notEqual(next.id,old.id);assert.equal(reads,2);
    assert.strictEqual(await cache.current(),next);assert.equal(reads,2);
    assert.equal(old.items.find(i=>i.variantId==='variant-one').pump.power,3);
    assert.equal(next.items.find(i=>i.variantId==='variant-one').pump.power,7);
    writer.exec("DROP TABLE metadata");
    await assert.rejects(()=>cache.current(),/metadata/);
    await assert.rejects(()=>cache.current(),/metadata/);
  } finally {cache.close();writer.close();await f.close();}
});

test("prepared catalogue detects atomic replacement and never serves a removed source",async()=>{
  const f=await fixture(),replacement=join(f.directory,'replacement.sqlite');
  const cache=catalogSnapshotCache(f.path,readCatalogSnapshot);
  try {
    const old=await cache.current();
    await copyFile(f.path,replacement);
    const writer=new DatabaseSync(replacement);writer.exec("UPDATE motor_configurations SET power_kw=8 WHERE variant_id='variant-one'");writer.close();
    await rename(f.path,join(f.directory,'old.sqlite'));
    await rename(replacement,f.path);
    assert.notEqual((await cache.current()).id,old.id);
    await rename(f.path,replacement);
    await assert.rejects(()=>cache.current(),/ENOENT/);
  } finally {cache.close();await f.close();}
});

test("version endpoint returns a small descriptor of the prepared snapshot",async()=>{
  const f=await fixture(),service=nodeCatalogService(f.path);
  const request=endpoint=>new Request('http://catalog.internal/'+endpoint+'?source=pump_catalog_v2');
  try {
    const id=await service.prepare();
    const version=await (await service(request('version'))).json();
    assert.deepEqual(version,{sourceId:'pump_catalog_v2',id});
    assert.equal((await (await service(request('snapshot'))).json()).id,id);
    const writer=new DatabaseSync(f.path);writer.exec("UPDATE motor_configurations SET power_kw=9 WHERE variant_id='variant-one'");writer.close();
    const next=await (await service(request('version'))).json();
    assert.notEqual(next.id,id);
    assert.equal((await (await service(request('snapshot'))).json()).id,next.id);
  } finally {service.close();await f.close();}
});

test("new project resolves an archived version without downloading or reading its payload",async()=>{
  const f=await serverFixture();
  try {
    f.state.service={fetch:async()=>Response.json(f.snapshot)};
    await f.server.catalogSnapshot();
    const original=f.state.db.prepare;
    f.state.db.prepare=query=>{assert(!query.includes('node_catalog_chunks'));return original(query);};
    let calls=0;
    f.state.service={fetch:async url=>{calls++;assert(new URL(url).pathname==='/version');return Response.json({sourceId:'pump_catalog_v2',id:f.snapshot.id});}};
    assert.equal(await f.server.catalogVersion(),f.snapshot.id);
    assert.equal(await f.server.catalogVersion(),f.snapshot.id);
    assert.equal(calls,2);
  } finally {await f.close();}
});

test("new source version is archived once and never replaces old project pins",async()=>{
  const f=await serverFixture();
  try {
    f.state.service={fetch:async()=>Response.json(f.snapshot)};
    const old=await f.server.catalogSnapshot();
    const next={...f.snapshot,id:'b'.repeat(64),items:f.snapshot.items.map(item=>({...item,pump:{...item.pump,power:8}}))};
    let downloads=0;
    f.state.service={fetch:async url=>new URL(url).pathname==='/version'?Response.json({sourceId:'pump_catalog_v2',id:next.id}):(downloads++,Response.json(next))};
    assert.deepEqual(await Promise.all([f.server.catalogVersion(),f.server.catalogVersion()]),[next.id,next.id]);
    assert.equal(downloads,1);
    assert.equal(await f.server.catalogVersion(),next.id);assert.equal(downloads,1);
    f.state.service=undefined;
    assert.deepEqual(await f.server.catalogSnapshot(old.id),old);
    assert.deepEqual(await f.server.catalogSnapshot(next.id),JSON.parse(JSON.stringify(next)));
  } finally {await f.close();}
});

test("a source update between version lookup and download pins the actual complete snapshot",async()=>{
  const f=await serverFixture();
  try {
    const advertised='b'.repeat(64),actual={...f.snapshot,id:'d'.repeat(64)};
    f.state.service={fetch:async url=>Response.json(new URL(url).pathname==='/version'?{sourceId:'pump_catalog_v2',id:advertised}:actual)};
    assert.equal(await f.server.catalogVersion(),actual.id);
    assert.equal(f.sql.prepare('SELECT count(*) AS count FROM node_catalog_snapshots WHERE id=?').get(advertised).count,0);
    assert.equal((await f.server.catalogSnapshot(actual.id)).id,actual.id);
  } finally {await f.close();}
});

test("invalid or unavailable latest versions do not silently reuse an older pin",async()=>{
  const f=await serverFixture();
  try {
    f.state.service={fetch:async()=>Response.json(f.snapshot)};
    const old=await f.server.catalogSnapshot();
    for(const response of [()=>Response.json({sourceId:'other',id:old.id}),()=>Response.json({sourceId:'pump_catalog_v2',id:'invalid'}),()=>Response.json({error:'Source unavailable'},{status:503})]){
      f.state.service={fetch:async()=>response()};
      await assert.rejects(()=>f.server.catalogVersion(),error=>error.status===503);
      assert.equal((await f.server.catalogSnapshot(old.id)).id,old.id);
    }
  } finally {await f.close();}
});

async function serverFixture() {
  const f=await fixture(),sql=new DatabaseSync(":memory:"),unique="__nodeCatalogRetry"+crypto.randomUUID().replaceAll("-","");
  try {
    sql.exec(await readFile(new URL("../drizzle/0018_node_catalog_snapshots.sql",import.meta.url),"utf8"));
    class Statement {constructor(query,params=[]){this.query=query;this.params=params;}bind(...params){return new Statement(this.query,params);}async first(){return sql.prepare(this.query).get(...this.params)??null;}async all(){return{results:sql.prepare(this.query).all(...this.params)};}async run(){return{meta:{changes:sql.prepare(this.query).run(...this.params).changes}};}}
    const state={db:{prepare:query=>new Statement(query),async batch(statements){sql.exec("BEGIN");try{const result=[];for(const statement of statements)result.push(await statement.run());sql.exec("COMMIT");return result;}catch(e){sql.exec("ROLLBACK");throw e;}}},service:undefined};
    globalThis[unique]=state;
    const base=new URL("../app/",import.meta.url),replacements={
      [new URL("auth-server.ts",base).href]:`export const db=()=>globalThis.${unique}.db;`,
      [new URL("node-tools/catalog-binding-server.ts",base).href]:`export const catalogService=()=>globalThis.${unique}.service;`
    };
    const server=await loadTs(new URL("node-tools/catalog-server.ts",base),replacements);
    return {server,state,sql,snapshot:readCatalogSnapshot(f.path),manualStore:()=>loadTs(new URL("manual-pump-server.ts",base),replacements),async close(){delete globalThis[unique];sql.close();await f.close();}};
  } catch(e) {delete globalThis[unique];sql.close();await f.close();throw e;}
}

test("saved manual pumps participate in both circuits and edits reach only new catalogue pins", async () => {
  const f = await serverFixture();
  try {
    f.state.service = { fetch: async url => Response.json(new URL(url).pathname === "/version"
      ? { sourceId: f.snapshot.sourceId, id: f.snapshot.id } : f.snapshot) };
    const original = await f.server.catalogSnapshot();
    const { saveManualPump } = await f.manualStore();
    const data = { model: "Модель", manufacturer: "Ручной ввод", series: "Серия", type: "vertical_multistage",
      curve: "0; 45\n10; 30\n20; 0", price: "50", priceCurrency: "RUB", article: "Р-1" };
    const saved = await saveManualPump("admin", { data });
    for (const fields of [{ model: "Неактивный", active: false }, { model: "Подбор отключён", selectable: false },
      { model: "Без кривой", curve: "" }, { model: "Канализационный", medium: "wastewater" }]) {
      await saveManualPump("admin", { data: { ...data, ...fields } });
    }
    const pin = await f.server.catalogVersion();
    assert.notEqual(pin, original.id);
    const snapshot = await f.server.catalogSnapshot(pin);
    assert.deepEqual(await f.server.catalogSnapshot(), snapshot);
    assert.equal(await f.server.catalogVersion(), pin);
    assert.deepEqual(snapshot.items.slice(0, original.items.length), original.items);
    const manual = snapshot.items.find(item => item.variantId === saved.pump.id);
    assert.deepEqual(manual.pump, saved.pump);
    assert.equal(manual.frequencyHz, null);
    assert.ok(manual.curveSetId);

    const { executePumpOperation, validatePumpSelection } = await loadTs(new URL("../app/node-tools/pump-runtime.ts", import.meta.url));
    function select(snapshot, contour, filters = {}) {
      const context = { resources: { pump_catalog_v2: snapshot } };
      const run = (operation, inputs) => executePumpOperation({ id: operation, operation }, inputs, context).value;
      const catalog = run("pump.catalog", { source: snapshot.sourceId });
      const request = { contour, requireVerticalPump: contour === "secondary", flowRate: 10, head: 30, staticHead: 0, workingPumpCount: 1, medium: "water" };
      const filtered = run("pump.filter", { catalog, request, ...filters });
      const reserved = run("pump.reserve", { candidates: filtered, minimum: -5 });
      const measured = run("pump.measure", { candidates: reserved, pricing: {} });
      return run("pump.rank", { candidates: measured, mode: "price", limit: 100 });
    }
    for (const contour of ["main", "secondary"]) {
      const ranked = select(snapshot, contour);
      assert.deepEqual(ranked.rows.map(row => row.variantId), [saved.pump.id, "variant-one", "variant-two"]);
      assert.deepEqual(ranked.rows[0].candidate.point, ranked.rows[1].candidate.point);
      assert.equal(ranked.rows[0].purchasePriceRub, 50);
      assert.equal(validatePumpSelection(ranked, { variantId: saved.pump.id, snapshotId: pin, requestKey: ranked.requestKey }).valid, true);
      assert.deepEqual(select(snapshot, contour, { manufacturer: data.manufacturer }).rows.map(row => row.variantId), [saved.pump.id]);
    }

    await saveManualPump("admin", { id: saved.pump.id, revision: saved.revision, data: { ...data, selectable: false } }, true);
    const updated = await f.server.catalogSnapshot();
    assert.notEqual(updated.id, pin);
    assert.equal(await f.server.catalogVersion(), updated.id);
    assert.ok(select(updated, "main").rows.every(row => row.variantId !== saved.pump.id));
    f.state.service = undefined;
    assert.deepEqual(await f.server.catalogSnapshot(original.id), original);
    assert.deepEqual(await f.server.catalogSnapshot(pin), snapshot);
    const pinned = await f.server.pinnedCatalogPumps(pin, [saved.pump.id, "variant-one"]);
    assert.deepEqual(pinned.get(saved.pump.id), saved.pump);
    assert.deepEqual(pinned.get("variant-one"), original.items.find(item => item.variantId === "variant-one").pump);
    assert.equal(await f.server.catalogSnapshot(original.id, original), original);
    assert.equal(await f.server.catalogSnapshot(pin, snapshot), snapshot);
    for (const archive of [original.id, pin]) {
      f.sql.exec("SAVEPOINT append_chunk");
      f.sql.prepare("INSERT INTO node_catalog_chunks(snapshot_id,ordinal,payload) SELECT ?,max(ordinal)+1,'[{}]' FROM node_catalog_chunks WHERE snapshot_id=?").run(archive,archive);
      await assert.rejects(() => f.server.catalogSnapshot(pin, snapshot), error => error.status === 503);
      f.sql.exec("ROLLBACK TO append_chunk; RELEASE append_chunk");
    }
  } finally { await f.close(); }
});

test("a first catalogue pin includes existing manual entries even with an empty imported source", async () => {
  const f = await serverFixture();
  try {
    const empty = { ...f.snapshot, id: "e".repeat(64), status: "empty", items: [] };
    f.state.service = { fetch: async url => Response.json(new URL(url).pathname === "/version"
      ? { sourceId: empty.sourceId, id: empty.id } : empty) };
    const { saveManualPump } = await f.manualStore();
    const { pump } = await saveManualPump("admin", { data: { model: "Ручной насос", curve: "0; 40\n20; 10" } });
    const pin = await f.server.catalogVersion();
    const snapshot = await f.server.catalogSnapshot(pin);
    assert.notEqual(pin, empty.id);
    assert.equal(snapshot.status, "ready");
    assert.deepEqual(snapshot.items.map(item => item.pump), [pump]);
    assert.equal((await f.server.catalogSnapshot(empty.id)).status, "empty");

    const prepare = f.state.db.prepare;
    f.state.db.prepare = sql => sql.includes("FROM manual_pumps")
      ? { all: async () => ({ success: false }) } : prepare(sql);
    await assert.rejects(() => f.server.catalogVersion(), error => error.status === 503);
    await assert.rejects(() => f.server.catalogSnapshot(), error => error.status === 503);
    assert.deepEqual(await f.server.catalogSnapshot(pin), snapshot);
  } finally { await f.close(); }
});

test("historic CHLF pins resolve CHLF(T) across catalogue and spacing without rewriting stored variants", async () => {
  const f = await serverFixture();
  try {
    const { items, ...header } = f.snapshot;
    const source = items[0];
    const old = { ...source, modelId: oldChlfModel, variantId: oldChlfVariant,
      pump: { ...source.pump, id: oldChlfVariant, manufacturer: "CNP", series: "CHLF", type: "horizontal_multistage",
        model: "CHLF2-20", execution: "CHLF2-20LSWSC", article: "1100232757", power: 0.37 } };
    const snapshotId = "d".repeat(64);
    const bytes = JSON.stringify([old, ...items]);
    f.sql.prepare("INSERT INTO node_catalog_snapshots(id,source,header) VALUES(?,?,?)")
      .run(snapshotId, header.sourceId, JSON.stringify({ ...header, id: snapshotId }));
    f.sql.prepare("INSERT INTO node_catalog_chunks(snapshot_id,ordinal,payload) VALUES(?,?,?)").run(snapshotId, 0, bytes);

    const effective = await f.server.catalogSnapshot(snapshotId);
    assert.equal(effective.id, snapshotId);
    assert.ok(!effective.items.some(item => item.variantId === oldChlfVariant));
    const replacement = effective.items.find(item => item.variantId === chlftVariant);
    assert.ok(replacement?.pump.price > 0);
    const archived = JSON.parse(bytes).slice(1);
    assert.deepEqual(effective.items.filter(item => archived.some(other => other.variantId === item.variantId)), archived);
    const selected = await f.server.pinnedCatalogPumps(snapshotId, [oldChlfVariant, chlftVariant, source.variantId]);
    assert.equal(selected.has(oldChlfVariant), false);
    assert.deepEqual(selected.get(chlftVariant), replacement.pump);
    assert.deepEqual(selected.get(source.variantId), archived[0].pump);
    assert.equal(f.sql.prepare("SELECT payload FROM node_catalog_chunks WHERE snapshot_id=?").get(snapshotId).payload, bytes);
  } finally { await f.close(); }
});

test("a pinned CHLF(T) receives its mounting and ports while its original price and curve remain in force", async () => {
  const { applyChlftCatalog } = await import("../app/chlft-catalog.mjs");
  const f = await serverFixture();
  try {
    const id = "CNP:CHLFT:CHLFT20-20LSWPC";
    const current = applyChlftCatalog({ items: [{ variantId: oldChlfVariant, pump: { model: "CHLF20-20" } }] }).items.find(item => item.variantId === id);
    assert.ok(current.pump.mounting?.frameV1 && current.pump.spatialData);
    const archived = structuredClone(current);
    Object.assign(archived.pump, { price: 123.45, priceCurrency: "EUR", curve: [[0, 21], [20, 18]],
      weightKg: 28, mounting: { historicNote: "original" }, dimensions: { base_length: 161 },
      inlet: { thread_designation: "G2", historicSource: "archive" }, outlet: { thread_designation: "G2" } });
    delete archived.pump.spatialData;
    const snapshot = JSON.parse(JSON.stringify({ ...f.snapshot, id: "c".repeat(64), items: [archived, ...f.snapshot.items] }));
    f.state.service = { fetch: async () => Response.json(snapshot) };
    const first = await f.server.catalogSnapshot();
    const pinned = await f.server.catalogSnapshot(snapshot.id);
    const fastRead = await f.server.pinnedCatalogPumps(snapshot.id, [id]);
    const pump = pinned.items[0].pump;
    assert.deepEqual(first, pinned);
    assert.deepEqual(fastRead.get(id), pump);
    assert.deepEqual(pump.spatialData, current.pump.spatialData);
    assert.deepEqual(pump.mounting, { ...current.pump.mounting, historicNote: "original" });
    assert.equal(pump.dimensions.base_length, 161);
    assert.equal(pump.inlet.historicSource, "archive");
    assert.equal(pump.inlet.dn, current.pump.inlet.dn);
    assert.equal(pump.outlet.dn, current.pump.outlet.dn);
    assert.deepEqual([pump.price, pump.priceCurrency, pump.curve, pump.weightKg], [123.45, "EUR", [[0, 21], [20, 18]], 28]);
    assert.deepEqual(pinned.items.slice(1), snapshot.items.slice(1));
    const raw = f.sql.prepare("SELECT payload FROM node_catalog_chunks WHERE snapshot_id=? ORDER BY ordinal").all(snapshot.id);
    assert.deepEqual(raw.flatMap(row => JSON.parse(row.payload)), snapshot.items);
    assert.equal(applyChlftCatalog(pinned), pinned);
  } finally { await f.close(); }
});

test("a separately archived single-phase CHLF(T) card gains only its own engineering dimensions", async () => {
  const { applyChlftCatalog } = await import("../app/chlft-catalog.mjs");
  const variantId = "CNP:CHLFT:CHLFT2-20LDWPC";
  const entry = { variantId, pump: { id: variantId, article: "CHLFT2-20LDWPC", voltage: "220", price: 101 } };
  const result = applyChlftCatalog({ items: [entry] });
  assert.equal(result.items.length, 1);
  const pump = result.items[0].pump;
  assert.equal(pump.mounting.frameV1.holes.length, 4);
  assert.match(pump.spatialData.source, /1 ф/);
  assert.deepEqual([pump.id,pump.voltage,pump.price], [variantId,"220",101]);
});

test("immutable pump catalog reads ordered pages and rejects gaps", async () => {
  const f = await serverFixture();
  try {
    const { items: [first], ...header } = JSON.parse(JSON.stringify(f.snapshot));
    const id = "9".repeat(64);
    const items = Array.from({ length: 50 }, (_, index) => {
      const variantId = "fixture-" + index;
      return { ...first, variantId, pump: { ...first.pump, id: variantId } };
    });
    const create = f.sql.prepare("INSERT INTO node_catalog_snapshots(id,source,header) VALUES(?,?,?)");
    const insert = f.sql.prepare("INSERT INTO node_catalog_chunks(snapshot_id,ordinal,payload) VALUES(?,?,?)");
    create.run(id, header.sourceId, JSON.stringify({ ...header, id }));
    for (const [ordinal, item] of items.entries()) insert.run(id, ordinal, JSON.stringify([item]));

    const reads = [];
    const prepare = f.state.db.prepare;
    f.state.db.prepare = query => {
      const stmt = prepare(query);
      if (query.includes("FROM node_catalog_chunks")) {
        const bind = stmt.bind.bind(stmt);
        stmt.bind = (...params) => { reads.push(params.slice(-2)); return bind(...params); };
      }
      return stmt;
    };
    assert.deepEqual((await f.server.catalogSnapshot(id)).items, items);
    assert.deepEqual(reads, [[-1,24], [23,24], [47,24]]);
    reads.length = 0;
    assert.deepEqual((await f.server.pinnedCatalogPumps(id, [items[49].variantId])).get(items[49].variantId), items[49].pump);
    assert.deepEqual(reads, [[-1,24], [23,24], [47,24]]);

    const broken = "8".repeat(64);
    create.run(broken, header.sourceId, JSON.stringify({ ...header, id: broken }));
    insert.run(broken, 0, JSON.stringify([items[0]]));
    insert.run(broken, 2, JSON.stringify([items[1]]));
    await assert.rejects(() => f.server.catalogSnapshot(broken), error => error.status === 503);
    await assert.rejects(() => f.server.pinnedCatalogPumps(broken, [items[0].variantId]), error => error.status === 503);
  } finally { await f.close(); }
});

test("spacing reuses selected pumps only within their immutable snapshot", async () => {
  const f = await serverFixture();
  try {
    f.state.service = { fetch: async () => Response.json(f.snapshot) };
    const snapshot = await f.server.catalogSnapshot();
    const ids = snapshot.items.slice(0, 2).map(item => item.variantId);
    let chunkReads = 0;
    const prepare = f.state.db.prepare;
    f.state.db.prepare = query => {
      if (query.includes("FROM node_catalog_chunks")) chunkReads++;
      return prepare(query);
    };
    const first = await f.server.pinnedCatalogPumps(snapshot.id, ids);
    assert.deepEqual(ids.map(id => first.get(id)?.id), ids);
    assert.equal(chunkReads, 1);
    assert.deepEqual(await f.server.pinnedCatalogPumps(snapshot.id, [ids[1]]), new Map([[ids[1], first.get(ids[1])]]));
    assert.equal(chunkReads, 1);
    await assert.rejects(() => f.server.pinnedCatalogPumps("a".repeat(64), ids), error => error.status === 404);
    assert.equal((await f.server.pinnedCatalogPumps(snapshot.id, ["unknown"])).size, 0);
    const selected = snapshot.items[2].variantId;
    const insert = f.sql.prepare("INSERT INTO node_catalog_chunks(snapshot_id,ordinal,payload) VALUES(?,?,?)");
    // Build separate damaged pins to verify unselected rows on a cold lookup.
    for (const [key, invalid] of [
      ["b".repeat(64), snapshot.items[0]],
      ["c".repeat(64), { ...snapshot.items[0], variantId: "broken", pump: { id: "broken", curve: [["bad", 2]] } }],
    ]) {
      const { items, ...header } = snapshot;
      f.sql.prepare("INSERT INTO node_catalog_snapshots(id,source,header) VALUES(?,?,?)")
        .run(key, header.sourceId, JSON.stringify({ ...header, id: key }));
      insert.run(key, 0, JSON.stringify([...items, invalid]));
      await assert.rejects(() => f.server.pinnedCatalogPumps(key, [selected]), error => error.status === 503);
    }
  } finally { await f.close(); }
});

test("latest catalogue retries one transient transport or decode failure and preserves its pinned snapshot",async()=>{
  const f=await serverFixture();
  try {
    for(const failure of [()=>{throw new TypeError("connection reset");},()=>new Response("truncated json")]) {
      let calls=0;
      f.state.service={fetch:async()=>++calls===1?failure():Response.json(f.snapshot)};
      const snapshot=await f.server.catalogSnapshot();
      assert.equal(calls,2);assert.equal(snapshot.id,f.snapshot.id);
      assert.equal((await f.server.catalogSnapshot(snapshot.id)).id,snapshot.id);assert.equal(calls,2);
    }
  } finally {await f.close();}
});

test("simultaneous latest catalogue requests share one source read and stored result",async()=>{
  const f=await serverFixture();
  try {
    let calls=0,release;
    f.state.service={fetch:()=>{calls++;return new Promise(resolve=>{release=resolve;});}};
    const requests=[f.server.catalogSnapshot(),f.server.catalogSnapshot(),f.server.catalogSnapshot()];
    assert.equal(calls,1);
    release(Response.json(f.snapshot));
    const snapshots=await Promise.all(requests);
    assert.equal(calls,1);assert.equal(snapshots[0].id,f.snapshot.id);
    assert.strictEqual(snapshots[0],snapshots[1]);assert.strictEqual(snapshots[1],snapshots[2]);
  } finally {await f.close();}
});

test("permanent transport failures stop after two attempts and release the pending latest request",async()=>{
  const f=await serverFixture();
  try {
    let calls=0;
    f.state.service={fetch:async()=>{calls++;throw new TypeError("connection reset");}};
    const failed=error=>error instanceof f.server.CatalogError&&error.status===503;
    await assert.rejects(()=>f.server.catalogSnapshot(),failed);assert.equal(calls,2);
    await assert.rejects(()=>f.server.catalogSnapshot(),failed);assert.equal(calls,4);
    f.state.service={fetch:async()=>{calls++;return Response.json(f.snapshot);}};
    assert.equal((await f.server.catalogSnapshot()).id,f.snapshot.id);assert.equal(calls,5);
  } finally {await f.close();}
});

test("invalid snapshot contracts and explicit HTTP errors are never retried",async()=>{
  const f=await serverFixture();
  try {
    for(const [response,status] of [
      [()=>Response.json({...f.snapshot,sourceId:"invalid"}),503],
      [()=>Response.json({error:"Invalid source"},{status:400}),400],
      [()=>Response.json({error:"Unavailable source"},{status:503}),503],
      [()=>new Response("unreadable error body",{status:503}),503]
    ]) {
      let calls=0;
      f.state.service={fetch:async()=>{calls++;return response();}};
      await assert.rejects(()=>f.server.catalogSnapshot(),error=>error instanceof f.server.CatalogError&&error.status===status);
      assert.equal(calls,1);
    }
    f.state.service={fetch:async()=>Response.json(f.snapshot)};
    assert.equal((await f.server.catalogSnapshot()).id,f.snapshot.id);
  } finally {await f.close();}
});

test("missing or damaged pinned snapshots and storage failures never retry the live source",async()=>{
  const f=await serverFixture();
  try {
    let calls=0;
    f.state.service={fetch:async()=>{calls++;return Response.json(f.snapshot);}};
    const snapshot=await f.server.catalogSnapshot();assert.equal(calls,1);
    await assert.rejects(()=>f.server.catalogSnapshot("0".repeat(64)),error=>error.status===404);assert.equal(calls,1);
    await assert.rejects(()=>f.server.catalogSnapshot("invalid"),error=>error.status===400);assert.equal(calls,1);
    f.sql.prepare("INSERT INTO node_catalog_snapshots(id,source,header) VALUES(?,?,?)").run("c".repeat(64),"pump_catalog_v2","{");
    await assert.rejects(()=>f.server.catalogSnapshot("c".repeat(64)),error=>error.status===503);assert.equal(calls,1);
    const originalDb=f.state.db;
    f.state.db={prepare(){throw Error("storage unavailable");}};
    await assert.rejects(()=>f.server.catalogSnapshot(snapshot.id),error=>error.status===503);assert.equal(calls,1);
    await assert.rejects(()=>f.server.catalogSnapshot(),error=>error.status===503);assert.equal(calls,2);
    f.state.db=originalDb;
    assert.equal((await f.server.catalogSnapshot(snapshot.id)).id,snapshot.id);assert.equal(calls,2);
  } finally {await f.close();}
});


test("electrical ratings preserve non-380V modes and paired currents without changing source bytes", async () => {
  const f = await fixture();
  try {
    const db = new DatabaseSync(f.path);
    db.exec(`CREATE TABLE motor_ratings(variant_id TEXT,voltage_v REAL,current_a REAL,phase_count INTEGER,connection_scheme TEXT);
      INSERT INTO motor_ratings VALUES('variant-one',230,8,3,'delta'),('variant-one',400,4.6,3,'star'),('variant-two',220,12,1,NULL);
      CREATE TABLE pressure_ratings(variant_id TEXT,temperature_c REAL,max_working_pressure_bar REAL);
      INSERT INTO pressure_ratings VALUES('variant-one',20,16),('variant-one',120,10);
      UPDATE variants SET manufacturer_article=NULL WHERE id='variant-two';`);
    db.close();
    const before = await hash(f.path), snapshot = readCatalogSnapshot(f.path);
    assert.equal(await hash(f.path),before);
    const a = snapshot.items.find(i=>i.variantId==='variant-one').pump, b = snapshot.items.find(i=>i.variantId==='variant-two').pump;
    assert.deepEqual(a.electric.ratings,[{voltageV:230,currentA:8,phaseCount:3,connectionScheme:'delta'},{voltageV:400,currentA:4.6,phaseCount:3,connectionScheme:'star'}]);
    assert.equal(a.voltage,null); assert.equal(a.electric.currentA,null);
    assert.equal(b.voltage,'220'); assert.equal(b.electric.currentA,12); assert.equal(b.article,undefined);
    assert.deepEqual(a.fluid.pressureRatings,[{temperatureC:20,maxWorkingPressureBar:16},{temperatureC:120,maxWorkingPressureBar:10}]);
  } finally { await f.close(); }
});
