import { db } from "../auth-server";
import { applyChlftCatalog, isChlftCatalogId } from "../chlft-catalog.mjs";
import { applyCdmCatalogScope } from "../cdm-catalog.mjs";
import { readManualPumps } from "../manual-pump-server";
import { catalogService } from "./catalog-binding-server";
import { catalogSnapshotId, PUMP_CATALOG_SOURCE, validateCatalogSnapshot, type CatalogItem, type CatalogSnapshot } from "./catalog-schema";
import { readCatalogChunks } from "./catalog-chunks";

export class CatalogError extends Error {
  constructor(message: string, readonly status = 503) { super(message); }
}
type Header = Omit<CatalogSnapshot, "items">;
type ManualHeader = { baseSnapshotId: string; manualCount: number; created: string };
type ArchiveStamp = { header: string; chunks: number };
const verifiedSnapshots = new WeakMap<CatalogSnapshot, { database: ReturnType<typeof db>; archives: Map<string, ArchiveStamp> }>();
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
  // A replacement CHLF(T) can be derived from several rows of a legacy pin.
  const snapshot = await pinnedSnapshot(snapshotId, variantIds.some(isChlftCatalogId) ? undefined : variantIds);
  for (const variantId of variantIds) {
    const pump = snapshot.items.find(item => item.variantId === variantId)?.pump;
    if (pump) pumps.set(variantId, pump);
  }
  for (const [variantId, pump] of pumps) cache.set(`${snapshotId}/${variantId}`, pump);
  while (cache.size > 8) cache.delete(cache.keys().next().value!);
  return pumps;
}

function archived(id: string) {
  return db().prepare("SELECT id FROM node_catalog_snapshots WHERE id=? AND source=?")
    .bind(id, PUMP_CATALOG_SOURCE).first<{ id: string }>();
}

async function storedHeader(id: string, checkChunks: boolean) {
  const statement = checkChunks
    ? db().prepare("SELECT header,(SELECT count(*) FROM node_catalog_chunks WHERE snapshot_id=?) AS chunks FROM node_catalog_snapshots WHERE id=? AND source=?").bind(id, id, PUMP_CATALOG_SOURCE)
    : db().prepare("SELECT header FROM node_catalog_snapshots WHERE id=? AND source=?").bind(id, PUMP_CATALOG_SOURCE);
  const row = await statement.first<{ header: string; chunks?: number }>();
  if (!row) return null;
  const header = JSON.parse(row.header);
  if (!header || typeof header !== "object" || Array.isArray(header)) throw new Error("Неверный заголовок снимка каталога");
  return { ...row, data: header as Header | ManualHeader };
}

async function storedItems(snapshotId: string, variantIds?: string[]) {
  // All variants still go through validateCatalogSnapshot, including their curves
  // and duplicate IDs. Only selected variants need their full engineering data.
  const database = db();
  const items: unknown[] = [];
  const query = variantIds
    ? database.prepare(`SELECT chunk.ordinal, CASE WHEN json_type(chunk.payload)='array' THEN (
        SELECT json_group_array(CASE WHEN json_extract(item.value,'$.variantId') IN (SELECT value FROM json_each(?))
          THEN json(item.value)
          ELSE json_extract(item.value,'$.modelId','$.variantId','$.issues','$.pump.id','$.pump.curve') END)
        FROM json_each(chunk.payload) item
      ) END AS payload FROM node_catalog_chunks chunk WHERE snapshot_id=? AND ordinal>? ORDER BY ordinal LIMIT ?`)
    : database.prepare("SELECT ordinal,payload FROM node_catalog_chunks WHERE snapshot_id=? AND ordinal>? ORDER BY ordinal LIMIT ?");
  const params = variantIds ? [JSON.stringify(variantIds), snapshotId] : [snapshotId];
  const chunks = readCatalogChunks((after, size) => query.bind(...params, after, size).all<{ ordinal: number; payload: string | null }>());
  let chunkCount = 0;
  for await (const chunk of chunks) {
    chunkCount++;
    const entries: unknown = chunk.payload && JSON.parse(chunk.payload);
    if (!Array.isArray(entries)) throw new Error("Неверный фрагмент снимка каталога");
    for (const item of entries) {
      if (variantIds && Array.isArray(item)) {
        const [modelId, variantId, issues, id, curve] = item;
        items.push({ modelId, variantId, issues, pump: { id, curve } });
      } else items.push(item);
    }
  }
  return { items, chunkCount };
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
      try {
        if (await archived(version.id)) return await pinManualPumps(version.id);
      } catch (error) {
        if (error instanceof CatalogError) throw error;
        throw new CatalogError("Не удалось получить актуальную версию каталога насосов", 503);
      }
      // The source may have advanced since /version; archive and pin the complete
      // snapshot actually received. Never relabel one revision as another.
      return (await catalogSnapshot()).id;
    })().finally(() => pendingVersions.delete(database));
    pendingVersions.set(database, pending);
  }
  return pending;
}

function combinedSnapshot(base: CatalogSnapshot, manualItems: unknown[], id: string, created: string) {
  const snapshot = { ...base, id, created, status: "ready", items: [...base.items, ...manualItems] };
  validateCatalogSnapshot(snapshot);
  return snapshot;
}

async function pinnedSnapshot(id: string, variantIds?: string[], previous?: CatalogSnapshot): Promise<CatalogSnapshot> {
  try {
    const database = db();
    const proof = !variantIds && previous?.id === id ? verifiedSnapshots.get(previous) : undefined;
    const check = proof?.database === database;
    const entry = await storedHeader(id, check);
    if (!entry) throw new CatalogError("Закреплённый снимок каталога не найден. Обновление источника выполняется явно.", 404);
    const manual = "baseSnapshotId" in entry.data ? entry.data : null;
    const baseId = manual ? manual.baseSnapshotId : id;
    const baseEntry = manual ? await storedHeader(baseId, check) : entry;
    if (!baseEntry || !("id" in baseEntry.data) || baseEntry.data.id !== baseId) throw new Error("Несовпадение версии снимка");
    // Migration 0018 makes existing headers and chunks immutable. Check appends
    // against both archives before reusing a project generation with manual pumps.
    if (check && previous) {
      const matches = (key: string, current: typeof entry) => {
        const stamp = proof.archives.get(key);
        return stamp?.header === current.header && stamp.chunks === current.chunks;
      };
      if (matches(id, entry) && (!manual || matches(baseId, baseEntry))) return previous;
    }
    const baseRows = await storedItems(baseId, variantIds);
    const base = { ...baseEntry.data, items: baseRows.items };
    validateCatalogSnapshot(base);
    let result: CatalogSnapshot = base;
    const archives = new Map([[baseId, { header: baseEntry.header, chunks: baseRows.chunkCount }]]);
    if (manual) {
      const {items, chunkCount} = await storedItems(id, variantIds);
      if (!items.length || items.length !== manual.manualCount) throw new Error("Неполный снимок ручных насосов");
      result = combinedSnapshot(base, items, id, manual.created);
      archives.set(id, {header:entry.header, chunks:chunkCount});
    }
    const scoped = applyCdmCatalogScope(result);
    if (variantIds) return scoped;
    const effective = applyChlftCatalog(scoped);
    if (effective !== result) validateCatalogSnapshot(effective);
    verifiedSnapshots.set(effective, {database, archives});
    return effective;
  } catch (error) {
    if (error instanceof CatalogError) throw error;
    throw new CatalogError("Закреплённый снимок каталога повреждён или его хранилище недоступно", 503);
  }
}

/** A pinned ID is always read from immutable storage, never from the changing source. */
export async function catalogSnapshot(id?: string | null, previous?: CatalogSnapshot): Promise<CatalogSnapshot> {
  if (id) {
    if (!catalogSnapshotId(id)) throw new CatalogError("Некорректная версия каталога", 400);
    return pinnedSnapshot(id, undefined, previous);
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

async function archiveItems(id: string, header: Header | ManualHeader, items: CatalogItem[]) {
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
  const written = await db().batch([
    db().prepare("INSERT OR IGNORE INTO node_catalog_snapshots(id,source,header) VALUES(?,?,?)").bind(id, PUMP_CATALOG_SOURCE, JSON.stringify(header)),
    ...groups.map((items, ordinal) => db().prepare("INSERT OR IGNORE INTO node_catalog_chunks(snapshot_id,ordinal,payload) VALUES(?,?,?)").bind(id, ordinal, JSON.stringify(items)))
  ]);
  if (written.some(row => row.success === false)) throw new CatalogError("Не удалось сохранить снимок каталога насосов");
}

/** Archive only the manual rows. Every version shares its immutable imported catalogue. */
async function pinManualPumps(baseId: string, source?: CatalogSnapshot): Promise<string> {
  const records = await readManualPumps();
  if (!records.length) return baseId;
  const items: CatalogItem[] = records.map(({ pump, revision }) => ({
    modelId: pump.id, variantId: pump.id, curveSetId: pump.curve.length >= 2 ? pump.id + ":qh" : null,
    frequencyHz: pump.frequencyHz ?? null, pump, issues: pump.dataWarnings ?? [],
    provenance: { source: "manual_pumps", revision },
  })).sort((a, b) => a.variantId.localeCompare(b.variantId));
  const bytes = new TextEncoder().encode(JSON.stringify([baseId, items]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const id = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  if (await archived(id)) return id;
  const base = source ?? await pinnedSnapshot(baseId, []);
  const importedIds = new Set(base.items.map(item => item.variantId));
  const additions = items.filter(item => !importedIds.has(item.variantId));
  if (!additions.length) return baseId;
  const created = new Date().toISOString();
  combinedSnapshot(base, additions, id, created);
  await archiveItems(id, { baseSnapshotId: baseId, manualCount: additions.length, created }, additions);
  return id;
}

async function captureLatestSnapshot(): Promise<CatalogSnapshot> {
  const snapshot = await readSource("snapshot", value => { validateCatalogSnapshot(value); return value; });
  try {
    if (!await archived(snapshot.id)) {
      const { items, ...header } = snapshot;
      await archiveItems(snapshot.id, header, items);
    }
    return await pinnedSnapshot(await pinManualPumps(snapshot.id, snapshot));
  } catch (error) {
    if (error instanceof CatalogError) throw error;
    throw new CatalogError("Не удалось подготовить актуальный снимок каталога насосов");
  }
}
