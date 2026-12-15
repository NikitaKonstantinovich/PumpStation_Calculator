import data from "../../data/prepared-pump-cad-models.json";
import chlft from "../../data/pump-catalog/chlft.json";
import horizontal from "../../data/horizontal-frame-mounts.json";
import mbl from "../../data/onis-mbl-dwg-mounts.json";
import mhFactory from "../../data/onis-mh-factory-models.json";
import mv from "../../data/onis-mv-cad-models.json";
import evr from "../../data/evr-cad-models.json";
import crvDrawings from "../../data/crv-drawing-models.json";
import { crvConnection } from "../crv-connections";
import inline from "../../data/inline-pump-assembly-reviewed.json";
import connections from "../../data/inline-pump-connections-reviewed.json";
import eppFlangePnPolicy from "../../data/epp-flange-pn-policy.json";
import inlineDrawingModels from "../../data/inline-pump-drawing-models.json";
import horizontalDrawingModels from "../../data/horizontal-pump-drawing-models.json";
import type { Pump } from "../pump-catalog";
import type { Port, PumpProfile } from "./model";
import { applyHorizontalPumpCadPorts } from "./horizontal-pump-cad";
import { applyEndSuctionCadPorts } from "./end-suction-ports";

const scopeNotes = {
  variant_step: "STEP привязан к исполнению насоса. Монтажную пригодность проверяют отдельно.",
  model_reference: "Компоновочный STEP модели насоса. Соответствие исполнения и монтажные размеры требуют проверки.",
  drawing_reference: "Компоновочный STEP по чертежу насоса. Используйте его для проверки компоновки. Монтажные размеры требуют проверки.",
};
type Scope = keyof typeof scopeNotes;
type Entry = {
  manufacturer: string;
  series: string;
  model: string;
  article: string | null;
  displayArticle?: string;
  execution: string | null;
  powerKw: number | null;
  frequencyHz: number | null;
  scope: Scope;
  profile: PumpProfile;
};
function chlftCadReferences(prepared: Record<string, Entry>) {
  const byHash = new Map(Object.values(prepared).filter(entry => entry.manufacturer === "CNP" && entry.scope === "model_reference")
    .map(entry => [entry.profile.sourceHash, entry]));
  const references: Record<string, Entry> = {};
  for (const model of chlft.models) {
    const template = byHash.get(model.referenceStepHash);
    if (!template || !template.profile.source.endsWith(`/${model.model}__INLET_ZERO_Z_UP.step`) ||
        template.frequencyHz !== chlft.source.technical.frequencyHz) continue;
    const { bounds, warnings } = template.profile;
    const dimensions = model.dimensions.threePhase;
    const differentEnvelope = Math.abs(bounds[3] - bounds[0] - dimensions.lengthMm) > 1 ||
      Math.abs(bounds[5] - bounds[2] - dimensions.heightMm) > 1;
    for (const offer of model.offers) {
      if (offer.phase !== 3 || offer.powerKw !== template.powerKw) continue;
      const id = `CNP:CHLFT:${offer.article}`;
      references[id] = { manufacturer: "CNP", series: "CHLF(T)", model: model.model, scope: "model_reference",
        execution: offer.article, article: offer.article, powerKw: offer.powerKw, frequencyHz: template.frequencyHz,
        profile: { ...template.profile, key: `pump:${id}`, pumpId: id,
          warnings: differentEnvelope ? [...warnings, "Габариты компоновочного STEP отличаются от каталожного чертежа."] : warnings } };
    }
  }
  return references;
}

const prepared = data.models as unknown as Record<string, Entry>;
const models = { ...horizontalDrawingModels.models, ...inlineDrawingModels.models, ...prepared, ...horizontal.models, ...mbl.models,
  ...mhFactory.models, ...mv.models, ...evr.models, ...crvDrawings.models, ...chlftCadReferences(prepared) } as unknown as Readonly<Record<string, Entry>>;
const legacyMhIds = new Map(Object.entries(mhFactory.legacyIds));
const legacyEvrIds = new Map(Object.entries(evr.legacyIds));
const legacyPumpIds = new Map([...legacyMhIds, ...Object.entries(mv.legacyIds), ...legacyEvrIds, ...Object.entries(crvDrawings.legacyIds)]);
const legacyMvPower = new Map(Object.entries(mv.legacyPowerKw));
const mvDesignation = (value?: string | null) => value?.replace(/\s+/g, "").toUpperCase();

export function isRegisteredEvr(id?: string) {
  return !!id && Object.hasOwn(evr.models, legacyEvrIds.get(id) ?? id);
}
const nonRoundVariantIds = new Set((data as unknown as { nonRoundVariantIds?: string[] }).nonRoundVariantIds ?? []);
type InlineReview = { variantId: string; manufacturer: string; series: string; designation: string; article: string | null;
  motor: {power_kw: number | null}; cad?: {sourceHash: string; frequencyHz: number; ports?: Port[]; layoutDimensions?: number[]} };
const inlineRows = new Map((inline.rows as unknown as InlineReview[]).map(row => [row.variantId, row]));
type InlineDrilling = {boltCircleMm:number;boltHoles:number;boltHoleMm:number;phaseDeg:number};
type InlineConnectionReview = {variantId:string;designation:string;manufacturer:string;series:string;article:string|null;
  powerKw:number|null;dn:number;sourceHash?:string;inletFace?:string;drilling?:Record<string,InlineDrilling>;flangePn?:number};
const inlineConnections = new Map((connections.rows as InlineConnectionReview[]).map(row => [row.variantId,row]));
export const requiresInlineConnectionReview = (pump:Pump) => pump.catalogSource==="pump_catalog_v2"&&pump.type==="inline" &&
  (pump.manufacturer==="CNP"&&pump.series==="TD"||pump.manufacturer==="Aquastrong"&&pump.series==="EPP");

function applyInlineReview(id: string, entry: Entry): Entry {
  const row = inlineRows.get(id), review = row?.cad;
  if (!row || !review || review.sourceHash !== entry.profile.sourceHash || row.article !== entry.article ||
    row.series !== entry.series || row.manufacturer !== entry.manufacturer || row.designation !== entry.execution ||
    row.motor.power_kw !== entry.powerKw || entry.frequencyHz !== null && entry.frequencyHz !== review.frequencyHz) return entry;
  const ports = review.ports?.map(port => ({ ...port,
    source: `Присоединительная плоскость измерена по STEP ${review.sourceHash}. Направление потока требует заводского подтверждения.`,
  }));
  const profile = ports ? { ...entry.profile, ports, mapping: "inline_measured_faces", inlineLayoutDimensions: review.layoutDimensions,
    warnings: [...entry.profile.warnings] } : entry.profile;
  return { ...entry, profile, frequencyHz: review.frequencyHz };
}

export function preparedPumpCadIsNonRoundVariant(id?: string) { return !!id && nonRoundVariantIds.has(id); }

function modelFor(id?: string): Entry | undefined {
  if (id) id = legacyPumpIds.get(id) ?? id;
  if (!id || preparedPumpCadIsNonRoundVariant(id) || !Object.hasOwn(models, id)) return;
  const model = models[id], profile = model.profile;
  if (!Object.hasOwn(scopeNotes, model.scope) || !profile || !/^[a-f0-9]{64}$/.test(profile.sourceHash) ||
    !/^Equipment\/[^\\]+\.(?:stp|step)$/i.test(profile.source) || profile.source.split("/").includes("..") ||
    profile.meshUrl !== `/model-assets/model-${profile.sourceHash}-v1.stl`) return;
  const restored = applyEndSuctionCadPorts({ id, type: "end_suction", ...model, power: model.powerKw }, applyHorizontalPumpCadPorts(profile));
  return applyInlineReview(id, restored === profile ? model : { ...model, profile: restored });
}

export function preparedPumpCadModel(pump: Pump): Entry | undefined {
  const legacyId = legacyPumpIds.get(pump.id);
  const model = modelFor(pump.id);
  if (model?.series==="CRV" && !crvConnection(pump.id,pump)) return;
  const mvModel = model?.manufacturer === "ONIS" && model.series === "MV";
  const frequency = pump.frequencyHz ?? (legacyId || mvModel ? model?.frequencyHz : null);
  const execution = pump.execution ?? (legacyId || mvModel ? pump.model : null);
  if (mvModel && pump.type !== "vertical_multistage") return;
  if (model?.manufacturer === "ONIS" && (model.series === "MH" || mvModel) &&
      ((pump.voltage != null || legacyId) && pump.voltage !== "380" ||
       pump.electric?.voltageV != null && pump.electric.voltageV !== 380 ||
       pump.electric?.phaseCount != null && pump.electric.phaseCount !== 3 ||
       pump.electric?.frequencyHz != null && pump.electric.frequencyHz !== 50)) return;
  if (model?.series === "EVR" && (pump.type !== "vertical_multistage" ||
      pump.voltage != null && !/^(?:3\s*[xх×]\s*)?380(?:\s*[вv])?$/i.test(pump.voltage) ||
      pump.electric?.voltageV != null && pump.electric.voltageV !== 380 ||
      pump.electric?.phaseCount != null && pump.electric.phaseCount !== 3 ||
      pump.electric?.frequencyHz != null && pump.electric.frequencyHz !== 50)) return;
  if (model && model.manufacturer === pump.manufacturer && model.series === pump.series &&
      (mvModel ? mvDesignation(model.model) === mvDesignation(pump.model) && mvDesignation(model.execution) === mvDesignation(execution)
               : model.model === pump.model && model.execution === execution) &&
      model.article === (pump.article ?? null) &&
      (model.powerKw === (pump.power ?? null) || legacyMvPower.has(pump.id) && legacyMvPower.get(pump.id) === pump.power) &&
      (model.frequencyHz === frequency || models[legacyId ?? pump.id].frequencyHz === frequency)) {
    if (legacyId) return { ...model, profile: { ...model.profile, pumpId: pump.id, key: `pump:${pump.id}` } };
    const { inlineLayoutDimensions } = model.profile;
    const layoutMatches=inlineLayoutDimensions?.every((value, index) => value === pump.dimensions?.[
      ["flange_face_to_face", "flange_center_height", "overall_height"][index]
    ]);
    if (model.profile.mapping==="inline_drawing_reference") return layoutMatches?model:undefined;
    if (!layoutMatches) return model;
    const profile={...model.profile,mapping:"inline_drawing_matched_faces"};
    const review=inlineConnections.get(pump.id);
    if(!review?.inletFace||review.sourceHash!==profile.sourceHash||review.designation!==model.execution||
      review.article!==model.article||review.powerKw!==model.powerKw||review.manufacturer!==model.manufacturer||
      review.series!==model.series||review.dn!==pump.inletDn||review.dn!==pump.outletDn)return {...model,profile};
    const flowSource=review.series==="TD"?"Стрелки на размерном чертеже CNP TD и совпадение формы всасывающего колена":
      "Руководство Aquastrong EPP, стр. 14–15, и совпадение формы всасывающего колена";
    const ports=profile.ports.map(port=>{
      const id=port.id===review.inletFace?"inlet":"outlet", raw=pump[id], drilling=review.drilling?.[port.id];
      // The measured clocking uses a vertical datum with the adjacent holes
      // half a pitch to either side. The standard flange renderer uses this datum.
      const staggered=drilling&&Math.abs(drilling.phaseDeg-180/drilling.boltHoles)<.01;
      const nominal=raw?.pn_nominal_bar;
      const accepted=review.series==="EPP"&&raw?.pn_status===eppFlangePnPolicy.status&&
        nominal===pump.fluid?.maxWorkingPressureBar;
      const pn=typeof nominal==="number"&&nominal>0&&
        (accepted||raw?.pn_status==="confirmed_series_flange"&&nominal===review.flangePn)?nominal:undefined;
      return {...port,id,...(drilling?{boltCircleMm:drilling.boltCircleMm,boltHoles:drilling.boltHoles,boltHoleMm:drilling.boltHoleMm}:{}),
        ...(pn?{pn}:{}),provisional:!pn||!staggered||raw?.flange_drilling_conflict===true,
        source:`${flowSource}. STEP ${review.sourceHash}.${pn&&accepted?" PN принят по решению пользователя.":""}`};
    });
    return {...model,profile:{...profile,ports}};
  }
}

// Four earlier EVR150 releases use a STEP whose origin is the first flange.
// Keep a project's pinned STEP and express the same installation ports in its datum.
export function pinnedEvrProfile(id: string, pinned: PumpProfile, current: PumpProfile): PumpProfile | undefined {
  const previous = prepared[legacyEvrIds.get(id) ?? id]?.profile;
  if (previous?.sourceHash !== pinned.sourceHash || previous.source !== pinned.source) return;
  const a = previous.ports.find(p => p.id === "port-a"), b = previous.ports.find(p => p.id === "port-b");
  const inlet = current.ports.find(p => p.id === "inlet"), outlet = current.ports.find(p => p.id === "outlet");
  if (!a || !b || !inlet || !outlet) return;
  return { ...pinned, ports: [{ ...inlet, point: a.point, axis: a.axis }, { ...outlet, point: b.point, axis: b.axis }],
    warnings: current.warnings };
}

export function preparedPumpCadRevision(id?: string) {
  const model = modelFor(id);
  if (model) return [model.scope, model.frequencyHz, model.profile.sourceHash, model.profile.bounds, model.profile.ports,
    model.profile.warnings, model.profile.inlineLayoutDimensions, inlineConnections.get(id!),
    ...(model.series==="EPP"&&model.manufacturer==="Aquastrong"?[eppFlangePnPolicy.version]:[])];
}

export function preparedPumpCadNote(scope: Scope) { return scopeNotes[scope]; }

export function cdmReferenceProfile(id?: string) {
  const entry = modelFor(id);
  return entry?.manufacturer === "CNP" && entry.series === "CDM" && entry.scope === "model_reference" ? entry.profile : undefined;
}

export function* preparedPumpCadEntries() {
  for (const id of Object.keys(models)) {
    const model = modelFor(id);
    if (model) yield model;
  }
}

export function preparedPumpCadExportNote(id: string | undefined, hash: string, manual = false) {
  const model = modelFor(id);
  if (model?.profile.sourceHash === hash) return scopeNotes[model.scope];
  const prior = id && isRegisteredEvr(id) ? prepared[legacyEvrIds.get(id) ?? id] : undefined;
  if (prior?.profile.sourceHash === hash) return scopeNotes[prior.scope];
  if (manual) for (const entry of preparedPumpCadEntries()) {
    if (entry.profile.sourceHash === hash) return scopeNotes[entry.scope];
  }
}
