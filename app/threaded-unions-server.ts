import { db } from "./auth-server";
import { shippedThreadedUnions, threadedUnionComponent, type ThreadedUnionCard } from "./threaded-unions";

export async function readThreadedUnions() {
  const database = db();
  // Workbook-only profiles may predate the SQL catalogue. An installed but empty catalogue is authoritative.
  const installed = await database.prepare("SELECT name FROM sqlite_master WHERE name IN ('threaded_union_families','threaded_union_variants','threaded_union_cards') LIMIT 1").first();
  if (!installed) return shippedThreadedUnions;
  const approved = await database.prepare("SELECT name FROM sqlite_master WHERE name='approved_threaded_union_cards'").first();
  const rows = await database.prepare(approved ? "SELECT * FROM approved_threaded_union_cards ORDER BY id"
    : "SELECT c.*, NULL AS manufacturer, NULL AS price_date, NULL AS document_sha256 FROM threaded_union_cards c ORDER BY id").all<ThreadedUnionCard>();
  if (!rows.success || !rows.results) throw new Error("Не удалось прочитать карточки американок.");
  return rows.results.map(threadedUnionComponent);
}
