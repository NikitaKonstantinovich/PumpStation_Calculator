import { db } from "./auth-server";
import { fastenerComponent, shippedFasteners, type FastenerCard } from "./fastener-cards";

export async function readFasteners() {
  const database = db();
  const installed = await database.prepare("SELECT name FROM sqlite_master WHERE name IN ('fastener_families','fastener_variants','fastener_cards') LIMIT 1").first();
  if (!installed) return shippedFasteners;
  const rows = await database.prepare("SELECT * FROM fastener_cards ORDER BY id").all<FastenerCard>();
  if (!rows.success || !rows.results) throw new Error("Не удалось прочитать карточки метизов.");
  return rows.results.map(fastenerComponent);
}
