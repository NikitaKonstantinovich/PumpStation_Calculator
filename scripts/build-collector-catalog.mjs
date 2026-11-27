import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { loadTs } from "../tests/load-ts.mjs";
const { makeCollectorCatalog } = await loadTs(new URL("../app/collector-catalog.ts", import.meta.url));
import { mergeBindingSupplement } from "./binding-supplements.mjs";
import { mergeSealingSupplement } from "./sealing-supplement.mjs";
import { mergeInstrumentValve } from "./instrument-valve-supplement.mjs";
import { mergeReducerDimensions } from "./reducer-dimensions-supplement.mjs";
import { mergeCollarDimensions } from "../app/component-collar-dimensions.ts";
const { mergeFlangeDimensions } = await loadTs(new URL("../app/flange-dimensions.ts", import.meta.url));
import { mergeSensorNipples } from "../app/component-sensor-nipples.ts";
import { mergePipePainting } from "./pipe-painting-supplement.mjs";
import { mergeCadDimensions } from "../app/component-cad-dimensions.ts";
import { mergeSupplierFlanges } from "./supplier-flanges.mjs";
import { mergeInsertAnalogs } from "../app/component-insert-analog-source.ts";
import { mergeSt20ConcentricReducers } from "./st20-concentric-reducers.mjs";
import { mergeThreadEnds } from "./thread-ends.mjs";
import { mergeStandardStainlessFlanges } from "./standard-stainless-flanges.mjs";
import { mergeIsoStainlessFlanges } from "./iso-stainless-flanges.mjs";

const { mergeVibrationDimensions } = await loadTs(new URL("../app/vibration-dimensions.ts", import.meta.url));

const sourceUrl = new URL("../public/binding-components.json", import.meta.url);
const original = await readFile(sourceUrl, "utf8");
const supplier = JSON.parse(await readFile(new URL("../data/lunda-plugs.json", import.meta.url), "utf8"));
const seals = JSON.parse(await readFile(new URL("../data/sealing-supplement.json", import.meta.url), "utf8"));
const valve = JSON.parse(await readFile(new URL("../data/instrument-valve.json", import.meta.url), "utf8"));
const standards = JSON.parse(await readFile(new URL("../data/component-insert-standards.json", import.meta.url), "utf8"));
const collars = JSON.parse(await readFile(new URL("../data/collar-dimensions.json", import.meta.url), "utf8"));
const flanges = JSON.parse(await readFile(new URL("../data/flange-dimensions.json", import.meta.url), "utf8"));
const sensorNipples = JSON.parse(await readFile(new URL("../data/sensor-nipple-reference.json", import.meta.url), "utf8"));
const painting = JSON.parse(await readFile(new URL("../data/pipe-painting-prices.json", import.meta.url), "utf8"));
const cad = JSON.parse(await readFile(new URL("../data/component-cad-dimensions.json", import.meta.url), "utf8"));
const supplierFlanges = JSON.parse(await readFile(new URL("../data/supplier-flanges.json", import.meta.url), "utf8"));
const newkeyFlanges = JSON.parse(await readFile(new URL("../data/newkey-flanges.json", import.meta.url), "utf8"));
const insertAnalogs = JSON.parse(await readFile(new URL("../data/insert-analog-dimensions.json", import.meta.url), "utf8"));
const st20Reducers = JSON.parse(await readFile(new URL("../data/st20-concentric-reducers.json", import.meta.url), "utf8"));
const vibrations = JSON.parse(await readFile(new URL("../data/vibration-dimensions.json", import.meta.url), "utf8"));
const standardStainlessFlanges = JSON.parse(await readFile(new URL("../data/standard-stainless-flanges.json", import.meta.url), "utf8"));
const isoStainlessFlanges = JSON.parse(await readFile(new URL("../data/iso-stainless-flanges.json", import.meta.url), "utf8"));
const st20ReadyBoreFlanges = JSON.parse(await readFile(new URL("../data/st20-ready-bore-flanges.json", import.meta.url), "utf8"));
const withSupplierFlanges = mergeSupplierFlanges(
  mergeSt20ConcentricReducers(mergeIsoStainlessFlanges(mergeStandardStainlessFlanges(mergeSupplierFlanges(mergeSupplierFlanges(JSON.parse(original), supplierFlanges), newkeyFlanges), standardStainlessFlanges), isoStainlessFlanges), st20Reducers, standards),
  st20ReadyBoreFlanges,
);
const data = mergeCadDimensions(mergePipePainting(mergeSensorNipples(mergeFlangeDimensions(mergeCollarDimensions(mergeReducerDimensions(mergeInstrumentValve(mergeSealingSupplement(mergeBindingSupplement(withSupplierFlanges, supplier), seals), valve), standards), collars), flanges), sensorNipples), painting), cad);
Object.assign(data, mergeInsertAnalogs(data, insertAnalogs));
Object.assign(data, mergeVibrationDimensions(data, vibrations));
Object.assign(data, mergeThreadEnds(data, JSON.parse(await readFile(new URL("../data/thread-ends.json", import.meta.url), "utf8"))));
const source = JSON.stringify(data, null, 2) + "\n";
if (source !== original) await writeFile(sourceUrl, source);
const catalog = makeCollectorCatalog(data);
catalog.sourceSha256 = data.source.sha256;
// Hash the entire imported snapshot: price edits invalidate calculations too.
catalog.version = createHash("sha256").update(catalog.version).update(source).digest("hex");
await writeFile(new URL("../public/collector-catalog.json", import.meta.url), JSON.stringify(catalog, null, 2) + "\n");
console.log(`Collector catalogue: ${catalog.components.length} components, ${catalog.bolts.length} bolt sizes`);
