import { DatabaseSync } from "node:sqlite";
import { readFile, writeFile } from "node:fs/promises";

// Ship the same normalized catalogue for the workbook-only and offline calculation paths.
const sql = await readFile(new URL("../drizzle/0021_threaded_unions.sql", import.meta.url), "utf8");
const db = new DatabaseSync(":memory:");
try {
  db.exec(sql);
  db.exec(await readFile(new URL("../drizzle/0022_approved_product_cards.sql", import.meta.url), "utf8"));
  const families = db.prepare(`
    SELECT f.*, d.manufacturer, d.price_date, d.document_sha256
    FROM threaded_union_families f LEFT JOIN threaded_union_family_details d ON d.family_code=f.code
    ORDER BY code`).all();
  const variants = db.prepare("SELECT * FROM threaded_union_variants ORDER BY id").all();
  await writeFile(new URL("../data/threaded-unions.json", import.meta.url), JSON.stringify({ families, variants }, null, 2) + "\n");
  const fasteners = db.prepare("SELECT * FROM fastener_cards ORDER BY id").all();
  await writeFile(new URL("../data/fastener-cards.json", import.meta.url), JSON.stringify(fasteners) + "\n");
} finally {
  db.close();
}
