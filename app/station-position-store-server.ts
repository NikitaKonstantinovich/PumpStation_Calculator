import { db } from "./auth-server";
import { ToolError } from "./node-tools/errors";
import type { StationPosition, StationResults } from "./node-tools/station-results";

const schema = `CREATE TABLE IF NOT EXISTS station_positions (
  id TEXT PRIMARY KEY, configuration_key TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  parameters_json TEXT NOT NULL, price_kopecks INTEGER NOT NULL CHECK(price_kopecks >= 0),
  revision INTEGER NOT NULL DEFAULT 1, price_updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`;
const initialized = new WeakMap<ReturnType<typeof db>, Promise<unknown>>();
async function database() {
  const database = db();
  let ready = initialized.get(database);
  if (!ready) {
    ready = database.prepare(schema).run().catch(error => { initialized.delete(database); throw error; });
    initialized.set(database, ready);
  }
  await ready;
  return database;
}
const positionColumns = "id, name, price_kopecks / 100.0 AS price, revision";
export async function findStationPosition(key: string) {
  return (await database()).prepare(`SELECT ${positionColumns} FROM station_positions WHERE configuration_key=?`).bind(key).first<StationPosition>();
}
export async function stationPositionCatalog() {
  const records = await (await database()).prepare(`SELECT ${positionColumns}, parameters_json, price_updated_at FROM station_positions ORDER BY name,id`).all<StationPosition & { parameters_json: string; price_updated_at: string }>();
  return (records.results ?? []).map(row => ({ ...JSON.parse(row.parameters_json), id: row.id, name: row.name, price: row.price, priceCurrency: "RUB", priceUpdatedAt: row.price_updated_at }));
}
export async function writeStationPosition(action: "create" | "refresh", key: string, name: string, results: StationResults, revision?: number) {
  if (results.price === null || !Number.isSafeInteger(Math.round(results.price * 100)) || results.price < 0) throw new ToolError("Для записи в базу нужна полная стоимость установки.", 422);
  const connection = await database(), price = Math.round(results.price * 100);
  if (action === "create") {
    const parameters = {
      dimensions: results.dimensions, options: results.options, weightKg: results.dryKg, estimatedMass: results.estimatedMass,
      suctionDn: results.suctionDn, dischargeDn: results.dischargeDn,
      circuits: results.circuits.map(c => ({ requested: { flow: c.flow, head: c.head }, actual: c.chart?.point ?? null,
        pump: c.chart?.model.selectedPump?.execution ?? c.chart?.model.selectedPump?.model, suctionDn: c.suctionDn, dischargeDn: c.dischargeDn })),
      items: results.specification.items.map(r => ({name: r.name, equipmentId: r.equipmentId, quantity: r.quantity, unit: r.unit, section: r.section})),
    };
    const insert = await connection.prepare("INSERT INTO station_positions(id,configuration_key,name,parameters_json,price_kopecks) VALUES(?,?,?,?,?) ON CONFLICT(configuration_key) DO NOTHING")
      .bind(crypto.randomUUID(), key, name, JSON.stringify(parameters), price).run();
    if (insert.meta?.changes !== 1) throw new ToolError("Такая установка уже есть в базе.", 409);
  } else {
    const updated = await connection.prepare("UPDATE station_positions SET price_kopecks=?, price_updated_at=CURRENT_TIMESTAMP, revision=revision+1 WHERE configuration_key=? AND revision=?")
      .bind(price, key, revision).run();
    if (updated.meta?.changes !== 1) throw new ToolError("Позиция изменилась. Проверьте актуальную цену в базе.", 409);
  }
  return findStationPosition(key);
}
