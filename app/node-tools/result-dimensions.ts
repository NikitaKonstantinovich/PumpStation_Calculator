import type { CollectorsEntity } from "../collector-project";
import { activeCircuits, collectorLength, positive } from "../collector-calculations";
import { assemblyBounds, componentBounds, coreBuildAssembly, mergeAssembly, sourceFingerprint, worldPoint, type Assembly, type Component } from "../model-editor/model";
import type { ModelEntity, SpecEntity } from "../project-config";
import { stationLineGeometry } from "../station-line-geometry";
import type { SpecificationResult } from "./specification-nodes";

export type StationDimensions = {
  B: number | null; B1: number | null; L: number | null; L1: [number | null, number | null];
  H: number | null; Hp: number | null; H2: number | null; note: string;
};
const empty = (): StationDimensions => ({ B: null, B1: null, L: null, L1: [null, null], H: null, Hp: null, H2: null, note: "" });

/** X crosses the collector axes, Y follows the headers, and Z is vertical in the station model. */
export function measureStation(assembly: Assembly, supportHeight: number | undefined, cabinetRequired: boolean): StationDimensions {
  const result = empty();
  const parts = assembly.components.filter(c => {
    if (c.orphaned || c.id.startsWith("spec-") && !c.line && !c.frameMount && !c.tankMount && !c.instrumentMount && c.sourceKey !== "manual") return false;
    // The editor parks unplaced auxiliary line items above the branch. Loose flanges are seated on it.
    const line = c.line;
    return !line?.auxiliary || line.role.endsWith("-looseFlange") || c.frameMount || c.instrumentMount || c.tankMount || c.valveControl
      || c.position.some((v, i) => Math.abs(v - line.baseline.position[i]) > 0.001);
  });
  const body = parts.filter(c => c.frameMount?.role === "support");
  const cabinets = parts.filter(c => c.frameMount?.role === "cabinet" || c.id === "frame-cabinet");
  // An unmounted cabinet is initially parked outside the station in the 3D editor.
  const parked = cabinets.find(c => !c.frameMount && c.autoPose && c.position.every((v, i) => v === c.autoPose!.position[i]));
  const mounted = parts.filter(c => c !== parked);
  const pumps = mounted.filter(c => c.kind === "pump");
  const headers = ["collector-suction", "collector-discharge"].map(id => mounted.find(c => c.id === id));
  result.L1 = [headers[0]?.collector?.template.main?.lengthMm ?? null, headers[1]?.collector?.template.main?.lengthMm ?? null];
  const placedAxis = (c?: Component) => c?.collector?.template.main &&
    (c.collector.manualGeometry || c.sourceKey === "manual" || assembly.lineJoints?.some(j => j.b.componentId === c.id || j.a.componentId === c.id)) ? c.position : null;
  const suction = placedAxis(headers[0]), discharge = placedAxis(headers[1]);
  if (suction && discharge) {
    result.B1 = Math.abs(discharge[0] - suction[0]);
    result.H2 = Math.abs(discharge[2] - suction[2]);
  }
  // The CAD bounds can include the threaded studs at both ends of a vibration support.
  const seats = body.flatMap(c => {
    const height = parts.find(p => p.id === c.id + "-hardware")?.supportFittings?.bodyHeightMm ?? supportHeight;
    return height && height > 0 ? [worldPoint(c, [0, -height / 2, 0])[2]] : [];
  });
  const bottom = seats.length ? Math.min(...seats) : null;
  if (bottom !== null && suction) result.Hp = suction[2] - bottom;
  const completeEnvelope = pumps.length > 0 && pumps.every(c => c.bounds && c.pumpGeometry?.envelope !== "incomplete")
    && !!suction && !!discharge && (!cabinetRequired || cabinets.some(c => c !== parked));
  if (completeEnvelope) {
    const extent = assemblyBounds({ ...assembly, components: mounted });
    if (extent) { result.B = extent[3] - extent[0]; result.L = extent[4] - extent[1]; }
    if (bottom !== null) {
      const top = mounted.filter(c => c.kind === "pump" || c.kind === "collector" || cabinets.includes(c));
      result.H = Math.max(...top.map(c => componentBounds(assembly, c)[5])) - bottom;
    }
  }
  const missing = [(!pumps.length || pumps.some(c => !c.bounds || c.pumpGeometry?.envelope === "incomplete")) && "габариты насосов",
    (!suction || !discharge) && "положение обоих коллекторов", cabinetRequired && !cabinets.some(c => c !== parked) && "положение шкафа на раме",
    bottom === null && "положение и высота тела виброопоры"].filter(Boolean);
  if (missing.length) result.note = "Для остальных размеров нужны " + missing.join(", ") + ".";
  return result;
}

export function stationResultDimensions(result: SpecificationResult, model?: ModelEntity): StationDimensions {
  const project = model ? {...result.project, entities:{...result.project.entities, "station-model":model}} : result.project;
  const settings = project.entities["station-settings"];
  const spec = project.entities["station-spec"] as SpecEntity, cards = project.entities["station-collectors"] as CollectorsEntity;
  const saved = model?.editor?.assembly;
  const current = saved && saved.sourceFingerprint === sourceFingerprint(project);
  let dimensions = empty();
  if (current || (result.pumps.length && result.resources.components && [cards.suction, cards.discharge].some(c => c.status === "complete"))) {
    const fresh = current ? saved : coreBuildAssembly(project, result.pumps, { version: 1, profiles: {} }, stationLineGeometry(project, result.resources.components!));
    const assembly = saved && !current ? mergeAssembly(saved, fresh) : fresh;
    const cabinetRequired = settings.kind === "settings" && !settings.cabinetSeparate && spec.items.some(r => r.option === "controlCabinet" && r.quantity > 0);
    dimensions = measureStation(assembly, spec.frameCalculation?.vibrationSupports?.support.heightMm ?? undefined, cabinetRequired);
  }
  for (const [i, card] of [cards.suction, cards.discharge].entries()) {
    const config = card.configuration;
    if (dimensions.L1[i] !== null || !config) continue;
    if (card.status === "complete" && positive(card.calculation?.lengthMm)) dimensions.L1[i] = card.calculation.lengthMm;
    else if (activeCircuits(config).every(c => positive(c.working) && positive(c.spacing))) dimensions.L1[i] = collectorLength(config);
  }
  if (dimensions.B === null && !dimensions.note) dimensions.note = "Для габаритов рассчитайте коллекторы и компоновку установки.";
  return dimensions;
}
