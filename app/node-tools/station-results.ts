import { stableBaseJson } from "../base-values";
import { THREAD_SIZES, type CollectorConfiguration } from "../collector-calculations";
import type { CollectorCardState, CollectorsEntity } from "../collector-project";
import { cabinetSizeLabel } from "../control-cabinet-dimensions";
import { collectorInstrumentPortIdentity } from "../hydraulic-port-ledger";
import { separationEnabled } from "../hydraulic-option-config";
import type { InputEntity, ModelEntity, SettingsEntity, SpecEntity, SpecItem } from "../project-config";
import { secondaryStationEnabled } from "../station-input-identity";
import type { ComponentMassData } from "./component-masses";
import type { DnResult } from "./dn-nodes";
import type { HydraulicChartData } from "./hydraulic-nodes";
import { stationResultDimensions } from "./result-dimensions";
import type { View } from "./schema";
import type { SpecificationData, SpecificationResult } from "./specification-nodes";

export function resultView(view: View | undefined, kind: View["kind"]): View | undefined {
  if (!view || view.visible === false) return;
  if (view.kind === kind) return view;
  for (const child of view.children ?? []) {
    const match = resultView(child, kind);
    if (match) return match;
  }
}

function stationOptions(settings: SettingsEntity, rows: SpecItem[], frame: SpecEntity["frameCalculation"]): string[] {
  return [
    settings.vibrationCompensators && "Виброкомпенсаторы",
    settings.dendorValves && "Арматура Дендор",
    settings.membraneTank && `Мембранный бак ${settings.membraneTankVolume} л`,
    settings.membraneTank && settings.hydraulicOptions?.hoseLengthMm && `Подводка к баку ${settings.hydraulicOptions.hoseLengthMm} мм`,
    settings.collectorPlugs && "Заглушки коллекторов",
    separationEnabled(settings) && "Разделительные затворы",
    settings.stationType === "fire" && settings.jockeyPump && "Жокей-насос",
    settings.stationType === "combined" && settings.combinedCircuitsSimultaneous && "Одновременная работа контуров",
    settings.cabinetSeparate && "Отдельно стоящий шкаф управления",
    settings.cabinetSeparate && settings.pumpCableLengthM && `Длина кабеля до насоса ${settings.pumpCableLengthM} м`,
    settings.cabinetSize && `Габариты шкафа управления ${cabinetSizeLabel(settings.cabinetSize)}`,
    settings.bentFrameThickness === "3" && frame?.variant?.thicknessMm === 3 && "Гнутая рама из листа 3 мм",
    ...rows.filter(r => r.quantity > 0 && (r.option === "projectOption" || r.section === "other" && r.assemblyRole?.startsWith("node-manual:"))).map(r => r.name),
  ].filter((label): label is string => typeof label === "string" && !!label);
}

function headerIdentity(card: CollectorCardState) {
  const c = card.configuration;
  if (!c) return null;
  const branch = (b: CollectorConfiguration["primary"]) => [b.dn, b.pn, b.connection, b.spacing];
  return [c.dn, c.pn, c.material, c.connection, c.eccentric, c.sectionBreaks ?? 0, branch(c.primary), c.secondary && branch(c.secondary),
    c.instrumentPorts && collectorInstrumentPortIdentity(c.instrumentPorts),
    card.calculation?.bom.filter(r => r.kind !== "painting" && r.kind !== "welding").map(r => [r.role, r.componentId, r.quantity, r.cutLengthMm])];
}

// Only explicit changes to the assembly distinguish otherwise identical manufactured stations.
// A price refresh or opening the 3D window can change geometry receipts and calculated bounds.
function layoutChanges(model?: ModelEntity) {
  const components = model?.editor?.assembly?.components ?? [];
  const rows = components.flatMap(c => {
    if (c.orphaned) return [];
    const baseline = c.autoPose;
    const moved = baseline && c.position.some((v, i) => Math.abs(v - baseline.position[i]) > 0.001 || Math.abs(c.rotation[i] - baseline.rotation[i]) > 0.001);
    const manual = c.sourceKey === "manual";
    const dimensions = manual || c.collector?.manualGeometry || c.line?.manualGeometry;
    const mount = c.collector?.template.mount;
    if (!manual && !moved && !dimensions && !c.valveControl?.manual && mount?.flangeSeatingSource !== "manual") return [];
    return [[manual ? c.equipmentId ?? c.name : c.id,
      manual || moved ? [...c.position, ...c.rotation].map(v => Math.round(v * 1000) / 1000) : null,
      dimensions ? c.parameters : null, c.collector?.manualGeometry || mount?.flangeSeatingSource === "manual" ? mount : null,
      c.valveControl?.manual ? [c.valveControl.position, c.valveControl.rotation] : null]];
  });
  return rows.map(row => stableBaseJson(row)).sort();
}

// Exclude catalogue receipts, commercial lines, prices and project-local manual row IDs.
function physicalItems(rows: SpecItem[]) {
  return rows.filter(r => !["labor", "markup"].includes(r.section ?? "") && r.quantity > 0).map(r => {
    const manual = r.option === "projectOption" || r.assemblyRole?.startsWith("node-manual:");
    const header = r.option === "suctionCollector" || r.option === "dischargeCollector";
    return [r.section, r.option, manual ? null : r.assemblyRole, header ? r.option : r.equipmentId ?? r.name, r.quantity, r.unit,
      manual ? r.details : null, r.selectedPn, r.cabinetDimensions && [r.cabinetDimensions.heightMm, r.cabinetDimensions.widthMm, r.cabinetDimensions.depthMm],
      r.frameAssembly?.parts.map(p => [p.name, p.quantity, p.unit, p.lengthMm]),
      r.hydraulicAssembly?.parts.map(p => [p.assemblyRole, p.equipmentId, p.quantity]),
      r.insertionAssembly && [r.insertionAssembly.snapshot.id, r.insertionAssembly.reversed],
      r.elevationInsertion && [r.elevationInsertion.route.horizontalMm, r.elevationInsertion.route.deltaZMm, r.elevationInsertion.stubTrimMm]];
  }).sort((a, b) => {
    const x = JSON.stringify(a), y = JSON.stringify(b);
    return x < y ? -1 : x > y ? 1 : 0;
  });
}

function connectionSize(port?: Pick<CollectorConfiguration, "dn" | "connection"> | null) {
  if (!port?.dn) return null;
  return port.connection === "threaded" ? THREAD_SIZES[port.dn]?.replace('"', "″") ?? null : "DN " + port.dn;
}

function circuitResult(input: InputEntity, chart: HydraulicChartData | undefined, dn: DnResult | undefined, secondary: boolean) {
  const request = chart?.model.request;
  const matches = chart?.model.selectedPump?.id === input.selectedPumpId && request &&
    request.flowRate === input.flowRate && request.head === input.head && request.staticHead === input.staticHead &&
    request.workingPumpCount === input.workingPumpCount && request.medium === input.medium && (request.contour ?? "main") === (secondary ? "secondary" : "main");
  const circuit = secondary ? dn?.secondary : dn?.primary;
  return { flow: input.flowRate, head: input.head, chart: matches ? chart : undefined,
    message: chart?.model.message || (matches ? "Недостаточно данных для построения графика." : input.selectedPumpId ? "Подключите актуальную гидравлическую кривую контура." : "Выберите и подтвердите насос контура."),
    suctionDn: circuit?.suction.dn ?? null, dischargeDn: circuit?.discharge.dn ?? null,
    suctionValveSize: connectionSize(circuit?.suction), dischargeValveSize: connectionSize(circuit?.discharge) };
}

export type StationResults = {
  projectName: string; circuits: ReturnType<typeof circuitResult>[]; options: string[]; dimensions: ReturnType<typeof stationResultDimensions>;
  suctionDn: string | null; dischargeDn: string | null; dryKg: number | null; estimatedMass: boolean; price: number | null;
  knownPrice: number; identity: string; specification: Pick<SpecificationData, "items" | "noticePolicy"> & {readiness: NonNullable<SpecificationData["readiness"]>};
};
export type StationPosition = { id: string; name: string; price: number; revision: number };
export function calculateStationResults(result: SpecificationResult, specification: SpecificationData, massData: ComponentMassData | undefined,
  dn: DnResult | undefined, primary: View | undefined, secondary: View | undefined, model?: ModelEntity, projectName?: string): StationResults {
  const project = result.project, settings = project.entities["station-settings"] as SettingsEntity;
  const cards = project.entities["station-collectors"] as CollectorsEntity;
  const inputs = [project.entities["system-input"] as InputEntity];
  if (secondaryStationEnabled(settings)) inputs.push(project.entities["system-input-2"] as InputEntity);
  const circuits = inputs.map((input, i) => circuitResult(input, resultView(i ? secondary : primary, "hydraulic-chart")?.chart, dn, i === 1));
  const frame = (project.entities["station-spec"] as SpecEntity).frameCalculation;
  const options = stationOptions(settings, specification.items, frame), mass = massData?.mass;
  const sizes = stationResultDimensions(result, model), readiness = specification.readiness!;
  const identity = stableBaseJson({ version: 1, stationType: settings.stationType,
    circuits: inputs.map((input, i) => [input.selectedPumpId, input.workingPumpCount, input.reservePumpCount, circuits[i].suctionDn, circuits[i].dischargeDn]),
    headers: [headerIdentity(cards.suction), headerIdentity(cards.discharge)],
    options: [...options].sort(), items: physicalItems(specification.items), layout: layoutChanges(model),
  });
  return { projectName: projectName ?? project.project.name, circuits, options, dimensions: sizes,
    suctionDn: connectionSize(cards.suction.configuration), dischargeDn: connectionSize(cards.discharge.configuration),
    dryKg: mass?.dryKg ?? mass?.estimatedDryKg ?? null, estimatedMass: mass?.dryKg == null && mass?.estimatedDryKg != null,
    price: readiness.costComplete ? readiness.knownTotal : null, knownPrice: readiness.knownTotal, identity,
    specification: { items: specification.items, readiness, noticePolicy: specification.noticePolicy } };
}
export async function stationPositionKey(identity: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}
