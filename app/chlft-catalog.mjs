import catalogue from "../data/pump-catalog/chlft.json" with { type: "json" };
import { chlftGeometry } from "./chlft-geometry.mjs";

const oldFamily = "HM:CNP:CHLF:";
const family = "CNP:CHLFT:";
export const isChlftCatalogId = id => id.startsWith(oldFamily) || id.startsWith(family);

const threadDn = { G1: 25, "G1 1/4": 32, "G1 1/2": 40, G2: 50 };
function port(thread, maxPressure, source, threadGenderSource) {
  return {
    type: "threaded", connection_type: "threaded", thread_designation: thread, dn: threadDn[thread], source,
    threadGender: "female", threadGenderSource,
    pn_status: "not_applicable", max_working_pressure_bar: maxPressure,
  };
}

export function buildChlftPump(model, offer, source) {
  const { technical } = source;
  const singlePhase = offer.phase === 1;
  const voltage = singlePhase ? 220 : 380;
  const geometry = chlftGeometry(model, offer, technical);
  const threadGenderSource = `CNP · ${technical.file}, стр. 7 · разрез CHLF(T), вход 1 и выход 7.`;
  const maxTemperature = offer.temperature === "high" ? technical.temperatureC.highMax : technical.temperatureC.standardMax;
  const description = `Входная и выходная камеры — ${technical.inletOutletMaterial}. Проточная часть — ${technical.wettedPartsMaterial}.`;
  return {
    id: family + offer.article,
    manufacturer: "CNP", series: "CHLF(T)", model: model.model, group: model.group,
    article: offer.article, execution: offer.article, type: "horizontal_multistage",
    active: true, selectable: true, medium: "water",
    power: offer.powerKw, nominalFlow: model.nominalFlow, ratedHead: model.ratedHead ?? null,
    efficiency: model.efficiency ?? null, minFlow: model.minFlow, maxFlow: model.maxFlow,
    minHead: model.minHead, maxHead: model.maxHead, curve: model.curve,
    priceKind: "list", price: offer.priceUsd, priceCurrency: source.currency,
    priceSource: `${source.file} · ${source.sheet}!${offer.priceCell}`, source: model.source,
    voltage: String(voltage), frequencyHz: technical.frequencyHz, speedRpm: technical.speedRpm,
    electric: {
      powerKw: offer.powerKw, frequencyHz: technical.frequencyHz, phaseCount: offer.phase,
      voltageV: voltage, protectionClass: technical.protectionClass, insulationClass: technical.insulationClass,
      efficiencyClass: technical.efficiencyClass, speedRpm: technical.speedRpm,
    },
    description, materials: { scope: "exact_variant", description, components: [{ component: "casing", material: technical.inletOutletMaterial }] },
    fluid: {
      medium: "water", maxWorkingPressureBar: model.maxWorkingPressureBar,
      temperatureMinC: technical.temperatureC.min, temperatureMaxC: maxTemperature,
      operatingLimits: { ambient_max_c: technical.temperatureC.ambientMax },
    },
    weightKg: model.weightKg, weightSource: technical.file, drawing: null,
    inlet: port(model.inletConnection, model.maxWorkingPressureBar, geometry.spatialData.source, threadGenderSource),
    outlet: port(model.outletConnection, model.maxWorkingPressureBar, geometry.spatialData.source, threadGenderSource),
    connectionSourceValue: { inlet: model.inletConnection, outlet: model.outletConnection },
    ...geometry,
  };
}

function catalogItem(model, offer) {
  const { source } = catalogue;
  const pump = buildChlftPump(model, offer, source);
  const modelId = family + model.id;
  const motorKey = JSON.stringify([offer.powerKw, pump.frequencyHz, offer.phase, pump.speedRpm, pump.electric.efficiencyClass, pump.electric.protectionClass, pump.electric.voltageV]);
  const spacingEvidence = {
    modelId, motorKey, links: [], issues: [],
    reference: {
      ...model.spacingReference, variantId: pump.id, modelId, motorKey, orientation: "transverse_to_flow",
      basis: "Габариты трёхфазной модели CHLF(T) по заводскому STEP", version: model.referenceStepHash,
    },
  };
  return {
    modelId, variantId: pump.id, curveSetId: modelId + ":qh", frequencyHz: pump.frequencyHz,
    pump: { ...pump, catalogSource: "pump_catalog_v2", spacingEvidence }, issues: [],
    provenance: {
      priceSnapshot: {
        exact_designation: offer.article, list_amount_decimal: String(offer.priceUsd), currency: source.currency,
        source_date: source.date, includes_vat: source.vatIncluded, source_id: pump.priceSource,
      },
      curveSource: model.source, dimensions: { document: source.technical.file, page: model.page },
      priceFileSha256: source.sha256,
    },
  };
}

// The horizontal station catalogue is restricted to three-phase 380 V motors.
const replacements = new Map(catalogue.models.map(model => [
  model.model.replace("CHLF(T)", "CHLF"),
  model.offers.filter(offer => offer.phase === 3).map(offer => catalogItem(model, offer)),
]));
const currentVariants = new Map([...replacements.values()].flat().map(item => [item.variantId, item.pump]));
// A historical card may pin a single-phase offer outside the current station list.
for (const model of catalogue.models) {
  for (const offer of model.offers.filter(offer => offer.phase === 1)) {
    const pump = buildChlftPump(model, offer, catalogue.source);
    currentVariants.set(pump.id, pump);
  }
}

// Fill only absent technical fields in a pinned variant. The archive remains
// authoritative for its offer, curve and any engineering data it already has.
function fillMissing(stored, reference) {
  if (!reference) return stored;
  let result = stored;
  for (const [key, value] of Object.entries(reference)) {
    if (value == null || stored?.[key] != null) continue;
    if (result === stored) result = { ...stored };
    result[key] = value;
  }
  return result;
}

function withChlftGeometry(item) {
  const reference = currentVariants.get(item.variantId);
  if (!reference) return item;
  const pump = item.pump;
  const mounting = fillMissing(pump.mounting, reference.mounting && {
    frameV1: reference.mounting.frameV1, holePattern: reference.mounting.holePattern,
    frameChannelV1: reference.mounting.frameChannelV1, fastenersV1: reference.mounting.fastenersV1,
  });
  const spatialData = pump.spatialData ?? reference.spatialData;
  const dimensions = fillMissing(pump.dimensions, reference.dimensions);
  const inlet = fillMissing(pump.inlet, reference.inlet);
  const outlet = fillMissing(pump.outlet, reference.outlet);
  if (mounting === pump.mounting && spatialData === pump.spatialData &&
      dimensions === pump.dimensions && inlet === pump.inlet && outlet === pump.outlet) return item;
  return { ...item, pump: { ...pump, ...(mounting && { mounting }), ...(spatialData && { spatialData }),
    ...(dimensions && { dimensions }), ...(inlet && { inlet }), ...(outlet && { outlet }) } };
}

export function applyChlftCatalog(snapshot) {
  if (!snapshot.items.some(item => isChlftCatalogId(item.variantId))) return snapshot;
  let ids;
  let changed = false;
  const items = snapshot.items.flatMap(item => {
    if (!item.variantId.startsWith(oldFamily)) {
      const next = withChlftGeometry(item);
      if (item !== next) changed = true;
      return [next];
    }
    changed = true;
    ids ??= new Set(snapshot.items.map(entry => entry.variantId));
    const added = [];
    for (const variant of replacements.get(item.pump.model) ?? []) {
      if (!ids.has(variant.variantId)) {
        ids.add(variant.variantId);
        added.push(variant);
      }
    }
    return added;
  });
  return changed ? { ...snapshot, items, status: items.length ? "ready" : "empty" } : snapshot;
}
