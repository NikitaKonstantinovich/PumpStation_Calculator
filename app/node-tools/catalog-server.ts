import { db } from "../auth-server";
import { applyChlftCatalog, isChlftCatalogId } from "../chlft-catalog.mjs";
import { catalogService } from "./catalog-binding-server";
import { catalogSnapshotId, PUMP_CATALOG_SOURCE, validateCatalogSnapshot, type CatalogItem, type CatalogSnapshot } from "./catalog-schema";
import { readCatalogChunks } from "./catalog-chunks";

export class CatalogError extends Error {
  constructor(message: string, readonly status = 503) { super(message); }
}
type Header = Omit<CatalogSnapshot, "items">;
const pendingLatest = new WeakMap<ReturnType<typeof db>, Promise<CatalogSnapshot>>();
const pendingVersions = new WeakMap<ReturnType<typeof db>, Promise<string>>();
const selectedPumps = new WeakMap<ReturnType<typeof db>, Map<string, CatalogItem["pump"]>>();

/** Retain only selected variants from fully validated immutable snapshots. */
export async function pinnedCatalogPumps(snapshotId: string, variantIds: string[]) {
  if (!catalogSnapshotId(snapshotId)) throw new CatalogError("Некорректная версия каталога", 400);
  const database = db();
  let cache = selectedPumps.get(database);
  if (!cache) { cache = new Map(); selectedPumps.set(database, cache); }
  const pumps = new Map<string, CatalogItem["pump"]>();
  for (const variantId of variantIds) {
    const pump = cache.get(`${snapshotId}/${variantId}`);
    if (pump) pumps.set(variantId, pump);
  }
  if (variantIds.length && variantIds.every(id => pumps.has(id))) return pumps;
  try {
    // A replacement CHLF(T) can be derived from several rows of a legacy pin.
    const snapshot = variantIds.some(isChlftCatalogId)
      ? await catalogSnapshot(snapshotId)
      : await selectedVariantSnapshot(database, snapshotId, variantIds);
    for (const variantId of variantIds) {
      const pump = snapshot.items.find(item => item.variantId === variantId)?.pump;
      if (pump) pumps.set(variantId, pump);
    }
    for (const [variantId, pump] of pumps) cache.set(`${snapshotId}/${variantId}`, pump);
  } catch (error) {
    if (error instanceof CatalogError) throw error;
    throw new CatalogError("Закреплённый снимок каталога повреждён или его хранилище недоступно", 503);
  }
  while (cache.size > 8) cache.delete(cache.keys().next().value!);
  return pumps;
}

async function selectedVariantSnapshot(database: ReturnType<typeof db>, snapshotId: string, variantIds: string[]) {
  const header = await database.prepare("SELECT header FROM node_catalog_snapshots WHERE id=? AND source=?")
    .bind(snapshotId, PUMP_CATALOG_SOURCE).first<{ header: string }>();
  if (!header) throw new CatalogError("Закреплённый снимок каталога не найден. Обновление источника выполняется явно.", 404);
  // All variants still go through validateCatalogSnapshot, including their curves
  // and duplicate IDs. Only selected variants need their full engineering data.
  const items: unknown[] = [];
  const chunks = readCatalogChunks((after, size) => database.prepare(`SELECT chunk.ordinal, CASE WHEN json_type(chunk.payload)='array' THEN (
    SELECT json_group_array(CASE WHEN json_extract(item.value,'$.variantId') IN (SELECT value FROM json_each(?))
      THEN json(item.value)
      ELSE json_extract(item.value,'$.modelId','$.variantId','$.issues','$.pump.id','$.pump.curve') END)
    FROM json_each(chunk.payload) item
  ) END AS entries FROM node_catalog_chunks chunk WHERE snapshot_id=? AND ordinal>? ORDER BY ordinal LIMIT ?`)
    .bind(JSON.stringify(variantIds), snapshotId, after, size).all<{ ordinal: number; entries: string | null }>());
  for await (const chunk of chunks) {
    if (chunk.entries === null) throw new Error("Неверный фрагмент снимка каталога");
    for (const item of JSON.parse(chunk.entries)) {
      if (Array.isArray(item)) {
        const [modelId, variantId, issues, id, curve] = item;
        items.push({ modelId, variantId, issues, pump: { id, curve } });
      } else items.push(item);
    }
  }
  const snapshot = { ...JSON.parse(header.header), items };
  validateCatalogSnapshot(snapshot);
  if (snapshot.id !== snapshotId) throw new Error("Несовпадение версии снимка");
  return snapshot;
}

/** Resolve a new project's pin without transferring or decoding a stored catalogue.
 * Only a previously unseen source revision needs to be archived in full.
 */
export function catalogVersion(): Promise<string> {
  const database = db();
  let pending = pendingVersions.get(database);
  if (!pending) {
    pending = (async () => {
      const version = await readSource("version", (value: unknown): { id: string } => {
        const entry = value as { sourceId?: unknown; id?: unknown } | null;
        if (entry?.sourceId !== PUMP_CATALOG_SOURCE || !catalogSnapshotId(entry?.id)) throw Error("Неверная версия каталога");
        return { id: entry.id };
      });
      let stored;
      try {
        stored = await database.prepare("SELECT id FROM node_catalog_snapshots WHERE id=? AND source=?")
          .bind(version.id, PUMP_CATALOG_SOURCE).first<{ id: string }>();
      } catch { throw new CatalogError("Хранилище версий каталога недоступно", 503); }
      if (stored) return version.id;
      // The source may have advanced since /version; archive and pin the complete
      // snapshot actually received. Never relabel one revision as another.
      return (await catalogSnapshot()).id;
    })().finally(() => pendingVersions.delete(database));
    pendingVersions.set(database, pending);
  }
  return pending;
}

// Migration 0018 prohibits edits/deletes of snapshot headers and chunks. An
// unexpected append changes the count. Only a previous accepted pass supplies a hint.
const verifiedSnapshots=new WeakMap<CatalogSnapshot,{database:ReturnType<typeof db>;header:string;chunks:number}>();
async function storedSnapshot(id: string, previous?:CatalogSnapshot): Promise<CatalogSnapshot | null> {
  try {
    const database = db();
    const proof=previous?.id===id ? verifiedSnapshots.get(previous) : undefined;
    const check=proof?.database===database;
    const statement=check ? database.prepare("SELECT header,(SELECT count(*) FROM node_catalog_chunks WHERE snapshot_id=?) AS chunks FROM node_catalog_snapshots WHERE id=? AND source=?").bind(id,id,PUMP_CATALOG_SOURCE) :
      database.prepare("SELECT header FROM node_catalog_snapshots WHERE id=? AND source=?").bind(id,PUMP_CATALOG_SOURCE);
    const row=await statement.first<{header:string;chunks?:number}>();
    if (!row) return null;
    if (check && previous && proof.header===row.header && proof.chunks===row.chunks) return previous;
    let count=0;
    const items: CatalogItem[] = [];
    const chunks = readCatalogChunks((after, size) => database.prepare("SELECT ordinal,payload FROM node_catalog_chunks WHERE snapshot_id=? AND ordinal>? ORDER BY ordinal LIMIT ?")
      .bind(id, after, size).all<{ ordinal: number; payload: string }>());
    for await (const chunk of chunks) {
      count++;
      const entries = JSON.parse(chunk.payload);
      if (!Array.isArray(entries)) throw new Error("Неверный фрагмент снимка каталога");
      items.push(...entries);
    }
    const result = { ...JSON.parse(row.header) as Header, items };
    validateCatalogSnapshot(result);
    if (result.id !== id) throw new Error("Несовпадение версии снимка");
    const effective = applyChlftCatalog(result);
    if (effective !== result) validateCatalogSnapshot(effective);
    verifiedSnapshots.set(effective,{database,header:row.header,chunks:count});
    return effective;
  } catch {
    throw new CatalogError("Закреплённый снимок каталога повреждён или его хранилище недоступно", 503);
  }
}

/** A pinned ID is always read from immutable storage, never from the changing source. */
export async function catalogSnapshot(id?: string | null, previous?:CatalogSnapshot): Promise<CatalogSnapshot> {
  if (id) {
    if (!catalogSnapshotId(id)) throw new CatalogError("Некорректная версия каталога", 400);
    const stored = await storedSnapshot(id,previous);
    if (!stored) throw new CatalogError("Закреплённый снимок каталога не найден. Обновление источника выполняется явно.", 404);
    return stored;
  }
  const database = db();
  let pending = pendingLatest.get(database);
  if (!pending) {
    pending = captureLatestSnapshot().finally(() => pendingLatest.delete(database));
    pendingLatest.set(database, pending);
  }
  return pending;
}

async function readSource<T>(endpoint: "snapshot" | "version", validate: (value: unknown) => T): Promise<T> {
  const service = catalogService();
  if (!service) throw new CatalogError("Зарегистрированный источник нового каталога не подключён к серверу");
  for (let attempt = 0; attempt < 2; attempt++) {
    let stage = "fetch";
    try {
      const response = await service.fetch("http://node-catalog.internal/" + endpoint + "?source=" + PUMP_CATALOG_SOURCE);
      if (!response.ok) {
        // An explicit HTTP failure is final even if its error body is unreadable.
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new CatalogError(body?.error || "Источник нового каталога недоступен", response.status === 400 ? 400 : 503);
      }
      stage = "decode";
      const body = await response.json();
      stage = "validate";
      return validate(body);
    } catch (e) {
      if (e instanceof CatalogError) throw e;
      console.error("Node catalog snapshot failed", { stage, attempt: attempt + 1, name: e instanceof Error ? e.name : "Error", message: e instanceof Error ? e.message : String(e) });
      if (stage === "validate" || attempt === 1) throw new CatalogError("Не удалось прочитать согласованный снимок нового каталога");
    }
  }
  throw new CatalogError("Не удалось прочитать согласованный снимок нового каталога");
}

async function captureLatestSnapshot(): Promise<CatalogSnapshot> {
  const snapshot = await readSource("snapshot", value => { validateCatalogSnapshot(value); return value; });
  const previous = await storedSnapshot(snapshot.id);
  if (previous) return previous;
  const { items, ...header } = snapshot;
  const groups: CatalogItem[][] = [];
  let group: CatalogItem[] = [], size = 0;
  for (const item of items) {
    const length = JSON.stringify(item).length;
    if (length > 250000) throw new CatalogError("Запись каталога превышает допустимый размер снимка");
    if (group.length && size + length > 120000) { groups.push(group); group = []; size = 0; }
    group.push(item); size += length;
  }
  if (group.length) groups.push(group);
  // Each row is bounded; the complete snapshot may exceed a D1 row's string limit.
  await db().batch([
    db().prepare("INSERT OR IGNORE INTO node_catalog_snapshots(id,source,header) VALUES(?,?,?)").bind(snapshot.id, PUMP_CATALOG_SOURCE, JSON.stringify(header)),
    ...groups.map((items, ordinal) => db().prepare("INSERT OR IGNORE INTO node_catalog_chunks(snapshot_id,ordinal,payload) VALUES(?,?,?)").bind(snapshot.id, ordinal, JSON.stringify(items)))
  ]);
  const result = await storedSnapshot(snapshot.id);
  if (!result) throw new CatalogError("Не удалось сохранить снимок нового каталога");
  return result;
}
