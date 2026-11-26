import catalogue from "../../data/pump-catalog/chlft.json";
import mounts from "../../data/horizontal-frame-mounts.json";
import { pumpThreadDn } from "../pump-thread-size";
import type { Pump, PumpSpatialData } from "../pump-catalog";
import type { Component, Port, PumpProfile } from "./model";

type Model = typeof catalogue.models[number];
type Execution = { model: Model; offer: Model["offers"][number] };
const executions = new Map<string, Execution>();
for (const model of catalogue.models) {
  for (const offer of model.offers) executions.set("CNP:CHLFT:" + offer.article, { model, offer });
  const standard = model.offers.find(offer => offer.phase === 3 && offer.temperature === "standard");
  if (standard) executions.set(model.id, { model, offer: standard });
}
export const chlftExecution = (id?: string) => id ? executions.get(id) : undefined;
export const chlftMeshUrl = (hash: string) => `/model-assets/model-${hash}-v1.stl`;
export function matchedChlftExecution(pump: Pump) {
  const entry = chlftExecution(pump.id);
  return entry && pump.manufacturer === "CNP" && pump.series === "CHLF(T)" && pump.model === entry.model.model &&
    pump.article === entry.offer.article && pump.execution === entry.offer.article && pump.electric?.phaseCount === entry.offer.phase &&
    pump.power === entry.offer.powerKw && pump.frequencyHz === catalogue.source.technical.frequencyHz ? entry : undefined;
}
export const isChlftComponent = (component: Component) => !!chlftExecution(component.equipmentId) &&
  (component.kind === "pump" || component.sourceKey?.startsWith("pump:") === true);
export function hasChlftDrawing(component: Component) {
  return !!chlftExecution(component.equipmentId) &&
    component.ports.filter(port => port.id.startsWith("frame-foot-") && port.boreMm && port.boreMm > 0).length === 4;
}

type MeasuredMount = { holes: { diameterMm: number }[]; cad?: { sourceHash: string; pointsMm: number[][] } };
const measuredMounts = new Map<string, MeasuredMount>();
for (const row of mounts.rows) {
  if (row.manufacturer === "CNP" && row.series === "CHLF" && row.mounting.cad) measuredMounts.set(row.mounting.cad.sourceHash, row.mounting);
}
// These archived profiles omit the outlet axis. In each normalized mesh the outlet
// annulus has 56 planar triangles facing +Z at the recorded nozzle centre.
const upwardOutletMeshes = new Set([
  "0a4686ebaa93781b15606e5c844fa7e4999f8ca861d014a216c7a9cc43d992dc",
  "69aa619d04a7ba448fcf25bc37481ec021cb7c2335462442d7c061fac9443c4f",
  "44a142e63886e9517ce80c24e6eba262e13b4a3e55cf20e058e2aa2386d97211",
  "6139c52872fdac6e46c5038cb5e3202ea4302b41243e8af16dbcaae4973bcd52",
  "8c83ba26384d6f784839ca5e595fddd4558776c4728ad8260ac7908a3e380b0a",
  "c868faba00c81f5080b548f7725bfd193050bde532dbf99ec77fc7849729ca54",
]);
export function hasDirectChlftStep(id?: string) {
  const entry = chlftExecution(id);
  return entry?.offer.phase === 3 && upwardOutletMeshes.has(entry.model.referenceStepHash);
}

export function chlftLayout(pump: Pump, drawing: PumpSpatialData | undefined, profile?: PumpProfile) {
  const execution = matchedChlftExecution(pump);
  if (!drawing || !execution) return;
  const { model, offer } = execution;
  const d = model.dimensions, motor = offer.phase === 3 ? d.threePhase : d.singlePhase;
  if (!motor || drawing.boundsMm[0] !== 0 || drawing.boundsMm[3] !== motor.lengthMm ||
    drawing.boundsMm[2] !== -d.inletAxisHeightMm || drawing.boundsMm[5] !== motor.heightMm - d.inletAxisHeightMm) return;
  const mounting = pump.mounting?.frameV1 as { verified?: boolean; datumFromInletMm?: number; holes?: { x: number; y: number; diameterMm: number }[] } | undefined;
  const floor = drawing.boundsMm[2], datum = mounting?.datumFromInletMm;
  if (!mounting?.verified || datum !== d.firstRowFromInletMm + d.holePitchLengthMm / 2 || typeof floor !== "number" ||
    mounting.holes?.length !== 4 || !mounting.holes.every(hole => hole && [hole.x, hole.y, hole.diameterMm].every(Number.isFinite) && hole.diameterMm > 0)) return;
  const feet: Port[] = mounting.holes.map((hole, index) => ({
    id: "frame-foot-" + index, point: [datum + hole.y, hole.x, floor], axis: [0, 0, -1], boreMm: hole.diameterMm, source: drawing.source,
  }));
  const ports = drawing.ports.map(port => {
    const thread = port.id === "inlet" ? model.inletConnection : model.outletConnection;
    const connection = pump[port.id], female = connection?.threadGender === "female";
    return { ...port, connection: "threaded" as const, plane: "thread-reference" as const, thread, dn: pumpThreadDn(thread) ?? undefined,
      ...(female ? { gender: "female" as const, source: [port.source, connection.threadGenderSource].filter(Boolean).join(". ") } : {}) };
  });
  const close = (a: number, b: number) => Math.abs(a - b) <= 1;
  const samePoint = (a: number[], b: number[], tolerance: number) => a.length === 3 && b.length === 3 && a.every((v, i) => Math.abs(v - b[i]) <= tolerance);
  const reference = measuredMounts.get(model.referenceStepHash);
  const compatible = hasDirectChlftStep(pump.id) && profile?.sourceHash === model.referenceStepHash && profile.meshUrl === chlftMeshUrl(model.referenceStepHash) &&
    drawing.boundsMm.every((value, index) => value === null || close(value, profile.bounds[index])) &&
    ports.every(port => profile.ports.some(p => p.id === port.id && samePoint(p.point, port.point, 1) &&
      (p.axis ? samePoint(p.axis, port.axis, 1e-6) : p.id === "outlet" && upwardOutletMeshes.has(profile.sourceHash) && samePoint(port.axis, [0,0,1], 1e-6)))) &&
    reference?.cad?.pointsMm.length === 4 && feet.every(foot => reference.cad!.pointsMm.some((point, index) =>
      samePoint(point, foot.point, .01) && Math.abs(reference.holes[index].diameterMm - foot.boreMm!) < .1));
  return { ports: [...ports, ...feet], compatible: Boolean(compatible), sourceHash: model.referenceStepHash };
}

export const CHLFT_LAYOUT_REVISION = "chlft-catalogue-ports-and-foot-grid-v1";
export const CHLFT_STEP_REVISION = "chlft-size-specific-step-v1";
