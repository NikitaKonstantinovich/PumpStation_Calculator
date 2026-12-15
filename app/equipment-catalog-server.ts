import { readFasteners } from "./fastener-cards-server";
import { fastenersForReview, replaceFasteners } from "./fastener-cards";
import { fastenerEquipment } from "./product-card";
import { reonValveItems } from "./reon-valves";
import { electricalKitCatalog, electricalKitComponents } from "./electrical-kit-catalog";
import { reonVibrationItems } from "./reon-vibration";
import { env } from "cloudflare:workers";
import { db } from "./auth-server";
import { readManualPumps } from "./manual-pump-server";
import { stationPositionCatalog } from "./station-position-store-server";
import { mergePumpCatalog } from "./pump-catalog-client";
import { genericEquipment, pumpEquipment, type EquipmentCatalog } from "./equipment-admin";
import type { Pump } from "./pump-catalog";
import physicalSupplement from "./pump-card-supplement.json";
import { pumpSketchFor } from "./pump-sketches";
import { suctionCatalogBase } from "./suction-catalog";
import { readThreadedUnions } from "./threaded-unions-server";
import { UNION_CATALOG_ID, isReplacedBindingItem, threadedUnionEquipment } from "./threaded-union-card";
import { withEquipmentCadSources } from "./equipment-cad-sources";
import { componentMassByUnit, withAssemblyMass, withComponentMass } from "./component-masses";
import { withComponentMasses } from "./component-mass-catalog";
import type { ComponentItem } from "./component-database-types";

type RecordData = Record<string, unknown>;
type BindingData = {items: RecordData[]; catalogs?: Array<{id:string;name:string}>; source?: {sha256?: string}};
export async function equipmentAsset(path: string, method = "GET") {
  return (env as unknown as {ASSETS: Fetcher}).ASSETS.fetch(new Request(`http://equipment.internal${path}`, {method}));
}
async function assetJson<T>(path: string): Promise<T> {
  const response = await equipmentAsset(path);
  if (!response.ok || !response.headers.get("content-type")?.includes("json")) throw new Error(`Не удалось прочитать ${path}`);
  return response.json() as Promise<T>;
}
async function all(sql: string, ...args: (string | number)[]) {
  const result = await db().prepare(sql).bind(...args).all<RecordData>();
  if (!result.success) throw new Error("Не удалось прочитать каталог оборудования.");
  return result.results ?? [];
}
function decode(row: RecordData): RecordData {
  return Object.fromEntries(Object.entries(row).map(([key,value]) => {
    const name = key.replace(/_json$/, "").replace(/_microunits$/, "").replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
    return [name,key.endsWith("_json") && typeof value === "string" ? JSON.parse(value) : key.endsWith("_microunits") && typeof value === "number" ? value / 1_000_000 : key === "is_active" ? Boolean(value) : value];
  }));
}
async function bindingCatalog(): Promise<BindingData> {
  const active = await db().prepare("SELECT id,source_sha256 AS sha256 FROM catalog_imports WHERE is_active=1 ORDER BY imported_at DESC,id DESC LIMIT 1").first<{id:number;sha256:string}>();
  if (!active) {
    const [full, supplement] = await Promise.all([assetJson<BindingData>("/binding-components.json"), assetJson<BindingData>("/component-insert-source.json")]);
    const rows = new Map(full.items.map(item => [item.id,item]));
    for (const item of supplement.items) rows.set(item.id,{...rows.get(item.id),...item});
    return {...full,items:[...rows.values()]};
  }
  // Deliberately includes inactive records and every typed attribute (including dates and false).
  const views = await all("SELECT name FROM sqlite_master WHERE type='view' AND name IN ('component_field_definitions','component_catalog_prices')");
  if (views.length === 1) throw new Error("Неполная миграция полей комплектующих 0023.");
  // Pre-0023 and workbook-only profiles use the same projection in component-fields.ts.
  const definitions = views.length ? "component_field_definitions" : "attribute_definitions";
  const quotes = views.length ? "component_catalog_prices" : "component_prices";
  const [items, fields, prices, catalogs] = await Promise.all([
    all("SELECT c.*,c.source_id AS sourceId,cat.source_id AS catalogId,f.source_id AS tableId,f.title AS family,cat.source_sheet AS sourceSheet FROM components c JOIN component_families f ON f.id=c.family_id JOIN component_catalogs cat ON cat.id=f.catalog_id WHERE cat.import_id=? ORDER BY c.id",active.id),
    all(`SELECT v.*,a.source_column AS sourceColumn,a.header_path_json AS headerPath,a.unit${views.length ? ",a.field_key,a.variant" : ""}
      FROM component_attribute_values v JOIN ${definitions} a ON a.id=v.attribute_definition_id
      JOIN component_families f ON f.id=a.family_id JOIN component_catalogs cat ON cat.id=f.catalog_id WHERE cat.import_id=? ORDER BY v.id`,active.id),
    all(`SELECT p.* FROM ${quotes} p JOIN components c ON c.id=p.component_id JOIN component_families f ON f.id=c.family_id
      JOIN component_catalogs cat ON cat.id=f.catalog_id WHERE cat.import_id=? ORDER BY p.id`,active.id),
    all("SELECT source_id AS id,name FROM component_catalogs WHERE import_id=?",active.id),
  ]);
  const byComponent = (rows:RecordData[]) => {
    const map = new Map<unknown,RecordData[]>();
    for (const row of rows) { const list = map.get(row.component_id) ?? []; list.push(row); map.set(row.component_id,list); }
    return map;
  };
  const fieldMap=byComponent(fields),priceMap=byComponent(prices);
  return {source:{sha256:active.sha256},catalogs:catalogs as BindingData["catalogs"],items:items.map(item => ({...decode(item),id:item.sourceId,
    fields:(fieldMap.get(item.id) ?? []).map(field => ({...decode(field),column:field.sourceColumn,headerPath:JSON.parse(String(field.headerPath)),value:field.numeric_value ?? field.text_value ?? (field.boolean_value == null ? null : Boolean(field.boolean_value)) ?? field.date_value ?? (typeof field.json_value === "string" ? JSON.parse(field.json_value) : null)})),
    prices:(priceMap.get(item.id) ?? []).map(price => ({...decode(price),amount:Number(price.amount_microunits)/Number(price.scale)})),
  }))};
}

async function controlCatalog() {
  // Full local profiles can use the published cabinet catalogue without the
  // optional SQL configurator. Distinguish that supported layout from a broken
  // database: query failures or a partially installed schema must still fail.
  const tables=await all("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('control_cabinets','control_components','control_cabinet_items')");
  if(!tables.length)return [[],[],[]] as RecordData[][];
  if(tables.length!==3)throw new Error("SQL-каталог шкафов установлен не полностью: отсутствуют связанные таблицы.");
  return Promise.all([all("SELECT * FROM control_cabinets"),all("SELECT * FROM control_components"),all("SELECT * FROM control_cabinet_items")]);
}

async function readCatalog(): Promise<EquipmentCatalog> {
  const [pumps, manual, binding, standardCabinets, electrical, [cabinets,controlParts,cabinetItems], collectors, collectorItems, insertions, stations] = await Promise.all([
    assetJson<Pump[]>("/pumps.json"),readManualPumps(),bindingCatalog(),assetJson<RecordData[]>("/control-cabinets.json"),
    assetJson<{components:RecordData[];cabinets:RecordData[]}>("/control-cabinet-database.json"),
    controlCatalog(),
    all("SELECT * FROM collectors"),all("SELECT * FROM collector_items"),all("SELECT * FROM component_insertions"), stationPositionCatalog(),
  ]);
  const categoryNames = new Map(binding.catalogs?.map(c => [c.id,c.name]));
  const rows = mergePumpCatalog(pumps,manual.map(record=>record.pump)).map(pump=>{
    const row=pumpEquipment(pump),extra=(physicalSupplement as Record<string,unknown>)[pump.id];
    if(extra)row.values["Дополнительные физические характеристики"]=extra;
    const sketch=pumpSketchFor(pump);
    if(!row.sources.drawing&&sketch){row.sources.drawing=sketch.src;row.values["Каталожный чертёж"]={"Описание":sketch.caption,"Источник":sketch.source};}
    return row;
  });
  const [fasteners, unions] = await Promise.all([readFasteners(), readThreadedUnions()]);
  const componentRows=new Map([...suctionCatalogBase, ...reonValveItems, ...reonVibrationItems, ...binding.items.filter(item => !isReplacedBindingItem(item)), ...unions].map(item=>[item.id,item]));
  const activeItems=replaceFasteners([...componentRows.values()] as ComponentItem[], fasteners);
  const massRows=replaceFasteners(withComponentMasses(activeItems), fasteners);
  for (const item of binding.items.filter(item => item.catalogId === "метизы" && fastenersForReview.has(String(item.id)))) {
    const audit=genericEquipment("equipment","review:метизы","Метизы · на проверку",item);
    rows.push({...audit, active:false, incomplete:true, name:`Метизы, строка ${item.sourceRow}`,
      values:{"Причина проверки":"Отсутствуют наименование и единицы измерения", N:audit.values.N, O:audit.values.O}});
  }
  const componentMasses=new Map(massRows.map(item=>[item.id,componentMassByUnit(item)]));
  rows.push(...electricalKitComponents.map(item => genericEquipment("equipment", "binding:" + electricalKitCatalog.id, electricalKitCatalog.name,
    { ...item, price: item.prices[0]?.amount ?? null, priceCurrency: "RUB" })));
  rows.push(...massRows.map(item => item.catalogId === UNION_CATALOG_ID ? threadedUnionEquipment(item)
    : item.productCard === "fastener" ? fastenerEquipment(item) : genericEquipment("equipment",`binding:${item.catalogId}`,categoryNames.get(String(item.catalogId)) ?? String(item.catalogId),item)));
  rows.push(...standardCabinets.map(item=>genericEquipment("cabinet","cabinets","Шкафы управления",item)));
  rows.push(...(cabinets.length ? cabinets.map(row=>({...decode(row),items:cabinetItems.filter(item=>item.cabinet_id===row.id).map(decode)})) : electrical.cabinets).map(row=>genericEquipment("control-cabinet","cabinets","Шкафы управления",withComponentMass(row))));
  rows.push(...(controlParts.length ? controlParts.map(decode) : electrical.components).map(row=>genericEquipment("control-part",`electrical:${row.category}`,`Электрика · ${row.category}`,withComponentMass(row, true))));
  rows.push(...collectors.map(row=>genericEquipment("collector","collectors","Коллекторы",withAssemblyMass({...decode(row),name:row.code,items:collectorItems.filter(item=>item.collector_id===row.id).map(decode)},componentMasses))));
  rows.push(...insertions.map(row=>genericEquipment("insertion","insertions","Расчётные вставки",withAssemblyMass(decode(row),componentMasses))));
  rows.push(...stations.map(row => genericEquipment("station", "stations", "Насосные установки", row)));
  return {rows:rows.map(withEquipmentCadSources),warnings:[]};
}
// Short request-coalescing cache avoids rereading large catalogues for every file probe.
let cached: {until:number; pending:Promise<EquipmentCatalog>} | undefined;
export function readEquipmentCatalog(fresh = false) {
  if (fresh || !cached || cached.until < Date.now()) {
    const pending=readCatalog(); cached={until:Date.now()+15_000,pending};
    pending.catch(()=>{ if(cached?.pending===pending)cached=undefined; });
  }
  return cached.pending;
}
