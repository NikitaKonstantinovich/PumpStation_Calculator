// Publish the calculated successors of existing PN16 inserts using the normal
// catalogue, tariffs and BOM writer. Without --apply the database is read-only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { loadTs } from "../tests/load-ts.mjs";

const [databasePath, mode] = process.argv.slice(2);
if (!databasePath || mode && mode !== "--apply" || process.argv.length > 4) throw Error("Usage: node scripts/publish-galvanized-insertions.mjs <local D1.sqlite> [--apply]");
const apply = mode === "--apply", db = new DatabaseSync(databasePath, { readOnly: !apply });
const app = name => new URL(`../app/${name}.ts`, import.meta.url);
function statement(sql, values = []) {
  const query = db.prepare(sql);
  return {
    bind: (...args) => statement(sql, args),
    all: () => ({ success: true, results: query.all(...values) }),
    first: () => query.get(...values),
  };
}
// All batches made by saveInsertion are inside one SQLite transaction here.
globalThis.insertionPublicationDb = { prepare: statement, batch: statements => statements.map(s => s.all()) };
globalThis.insertionCatalogueHash = value => createHash("sha256").update(value).digest("base64url");
const dependencies = {
  [app("auth-server").href]: "export const db=()=>globalThis.insertionPublicationDb; export const sha256=globalThis.insertionCatalogueHash;",
  [app("base-values-server").href]: "export function currentBasePublication(){throw Error('Explicit base publication required');}",
};
try {
  const { currentInsertSource, currentInsertCatalog } = await loadTs(app("component-insert-catalog-server"), dependencies);
  const { matchInsertionRows, readSavedInsertions, saveInsertion, insertionFlangeSuccessors } = await loadTs(app("component-insert-store-server"), dependencies);
  const { generateInsertCalculations } = await loadTs(app("component-insert-calculations"));
  const { baseSnapshot } = await loadTs(app("base-values"));
  const { insertionFlangeSeries } = await loadTs(app("galvanized-insert-flanges"));
  const { insertVariantSlot } = await loadTs(app("component-insert-variants"));
  const { insertionBomIssues } = await loadTs(app("calculated-insertion"));
  db.exec("PRAGMA busy_timeout=5000");
  db.exec(apply ? "BEGIN IMMEDIATE" : "BEGIN");
  const saved = await readSavedInsertions(true), replacements = insertionFlangeSuccessors(saved);
  const legacy = saved.filter(record => insertionFlangeSeries(JSON.parse(record.calculation_json)) === "previous");
  const pending = legacy.filter(record => !replacements.has(record.id));
  const parsed = pending.map(record => JSON.parse(record.calculation_json));
  const active = db.prepare("SELECT v.id,v.values_json FROM base_value_versions v JOIN base_value_state s ON s.active_id=v.id WHERE s.id=1").get();
  const source = await currentInsertSource();
  const catalog = await currentInsertCatalog(source, baseSnapshot(active.id, JSON.parse(active.values_json)));
  const requests = new Map(), additions = new Map();
  for (const row of parsed) {
    const input = { dnFrom: row.dnLarge, dnTo: row.dnLarge, materials: ["aisi304"], withSensorNipple: row.withSensorNipple,
      includeEccentric: true, seating: row.configuration.seating };
    const key = JSON.stringify(input);
    if (!requests.has(key)) requests.set(key, generateInsertCalculations(input, catalog));
    const next = requests.get(key).find(candidate => insertVariantSlot(candidate) === insertVariantSlot(row));
    assert.ok(next?.complete && next.price > 0 && insertionFlangeSeries(next) === "galvanized",
      `No complete galvanized successor for ${row.name}: ${next?.warnings.join(". ") || "check catalogue slot and flange IDs"}`);
    assert.deepEqual(insertionBomIssues(next), []);
    additions.set(next.identityKey, next);
  }
  const rows = matchInsertionRows([...additions.values()], saved, source.items);
  for (const row of rows) {
    assert.ok(row.exportable && row.isNew && !row.existingId, `${row.name}: ${row.conflict ?? "unexpected existing identity"}`);
    if (apply) assert.equal(await saveInsertion(row, null, source.databaseRevision), "created");
  }
  if (apply) {
    const after = await readSavedInsertions(true), successors = insertionFlangeSuccessors(after);
    assert.equal(after.length, saved.length + rows.length);
    assert.ok(legacy.every(record => successors.has(record.id)));
  }
  db.exec("COMMIT");
  console.log(JSON.stringify({previous: legacy.length, alreadyReplaced: replacements.size, [apply ? "published" : "toPublish"]: rows.length, catalogVersion:catalog.version}));
} catch (error) {
  if (db.isTransaction) db.exec("ROLLBACK");
  throw error;
} finally { db.close(); }
