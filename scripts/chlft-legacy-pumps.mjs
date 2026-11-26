import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { buildChlftPump } from "../app/chlft-catalog.mjs";

const { models, source } = JSON.parse(await readFile(new URL("../data/pump-catalog/chlft.json", import.meta.url), "utf8"));
const pumps = models.map(model => {
  const standard = model.offers.filter(offer => offer.phase === 3 && offer.temperature === "standard");
  if (standard.length !== 1) throw Error(`Expected one standard three-phase offer for ${model.model}`);
  return { ...buildChlftPump(model, standard[0], source), id: String(model.id) };
});

// Old catalogues contain significant source formatting, including decimal
// literals such as 15.0. Replace complete top-level records by ID in place.
function updateRows(text) {
  const replacements = new Map(pumps.map(p => [p.id, p]));
  const parts = [];
  let depth = 0, start = 0, copied = 0;
  for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}]/g)) {
    if (token[0] === "{") {
      if (depth === 0) start = token.index;
      depth++;
    } else if (token[0] === "}" && --depth === 0) {
      const end = token.index + 1;
      const original = JSON.parse(text.slice(start, end));
      const pump = replacements.get(original.id);
      if (!pump) continue;
      if (original.manufacturer !== "CNP" || (original.model !== pump.model && original.model !== pump.model.replace("CHLF(T)", "CHLF"))) {
        throw Error(`Unexpected model for legacy ID ${pump.id}: ${original.model}`);
      }
      parts.push(text.slice(copied, start), JSON.stringify(pump));
      copied = end;
      replacements.delete(pump.id);
    }
  }
  if (replacements.size) throw Error(`Missing legacy pump IDs: ${[...replacements.keys()].join(", ")}`);
  return parts.join("") + text.slice(copied);
}

if (process.argv.length === 2) {
  process.stdout.write(JSON.stringify(pumps));
} else if (process.argv.length === 3 && process.argv[2] === "--update") {
  const target = new URL("../public/pumps.json", import.meta.url);
  const original = await readFile(target, "utf8");
  const updated = updateRows(original);
  if (updated !== original) {
    const temporary = new URL(`pumps-${randomUUID()}.tmp`, target);
    try {
      await writeFile(temporary, updated, { flag: "wx" });
      await rename(temporary, target);
    } finally {
      await rm(temporary, { force: true });
    }
  }
  console.log(`Verified ${pumps.length} legacy CHLF(T) pumps, ${updated === original ? "already current" : "updated"}.`);
} else {
  throw Error("Usage: node scripts/chlft-legacy-pumps.mjs [--update]");
}
