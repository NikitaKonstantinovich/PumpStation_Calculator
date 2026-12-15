import { normalizeProjectManualOptions } from "./project-manual-options";
import { validRequestNumber, REQUEST_NUMBER_MESSAGE } from "./request-number";
import {parseWorkspaceData} from "./node-tools/data";
import type {WorkspaceData} from "./node-tools/schema";
import { normalizeHydraulicOptions } from "./hydraulic-option-config";
import { normalizeEditor, type EditorState } from "./model-editor/model";
import { editorWithoutSeparateCabinet } from "./model-editor/separate-cabinet";
import { createCollectors, normalizeCollectors, synchronizeCollectors, type CollectorsEntity } from "./collector-project";
import { migrateSpecificationItems } from "./specification-items";
import type { PumpPortOverride } from "./pump-ports";
import { pressureChecksEnabled } from "./pressure-check-policy";
import { defaultProjectSettings } from "./default-settings";
import { hasSecondCollectorCircuit, sharedCollectorOverrides } from "./dn-defaults";
import { parseCabinetSize, type CabinetSize } from "./control-cabinet-dimensions";
import { legacyBaseSnapshot, type AppliedBaseValues } from "./base-values";

export type PanelKind = "input" | "chart" | "sketch" | "input2" | "chart2" | "sketch2" | "settings" | "dn" | "spec" | "components" | "cabinet" | "collectors" | "model" | "issues" | "assistant";
export type WorkspaceMode = "free" | "mobile" | "grid";
export type WorkspaceGrid = { columns:number; rows:number; columnSizes:number[]; rowSizes:number[]; cells:Array<string|null> };

export type PanelState<Tool extends string = PanelKind> = {
  id: string;
  activeTool?: Tool;
  entityId: string;
  minimized?: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
};

export type InputEntity = {
  kind: "input";
  flowRate: number | null;
  head: number | null;
  staticHead: number | null;
  workingPumpCount: number | null;
  reservePumpCount: number | null;
  medium: "water" | "wastewater";
  selectedPumpId?: string;
  selectedPumpModel?: string;
  calculated: boolean;
};

export type ChartEntity = { kind: "chart"; efficiency: number; power: number; npsh: number };
export type SketchEntity = { kind: "sketch" };
export type StationType = "utility" | "fire" | "combined" | "smart";
export type SettingsEntity = {
  manualOptions?: import("./project-manual-options").ProjectManualOption[];
  kind: "settings";
  baseValues?: AppliedBaseValues;
  inletHead?: number | null;
  pressureChecksEnabled?: boolean;
  geometryEnabled?: boolean;
  stationType: StationType;
  requestNumber?: string;
  combinedCircuitsSimultaneous: boolean;
  membraneTank: boolean;
  cabinetSeparate?: boolean;
  pumpCableLengthM?: number;
  cabinetSize?: CabinetSize;
  bentFrameThickness?: "3";
  membraneTankVolume: 8 | 50 | 80 | 100;
  vibrationCompensators: boolean;
  dendorValves?: boolean;
  collectorPlugs: boolean;
  isolatingValves: boolean;
  jockeyPump: boolean;
  hydraulicOptions?: import("./hydraulic-option-config").HydraulicOptionsConfig;
  usdRate: number;
  cnyRate: number;
  manufacturerDiscounts: { cnp: number; aquastrong: number; onis?: number; vandjord?: number; wellmix?: number; [manufacturer: string]: number | undefined };
};
export type SpecSection = "pump" | "control" | "suction" | "discharge" | "frame" | "electrical" | "labor" | "markup" | "other";
export type SpecOption = "primaryPump" | "controlCabinet" | "frame" | "cabinetStand" | "mountingKit" | "vibrationMounts" | "pressureTransducer" | "externalElectrical" | "suctionCollector" | "dischargeCollector" | "secondaryPump" | "membraneTank" | "vibrationCompensators" | "collectorPlugs" | "isolatingValves" | "primarySuctionValve" | "primaryDischargeValve" | "primaryCheckValve" | "secondarySuctionValve" | "secondaryDischargeValve" | "secondaryCheckValve" | "labor" | "markup" | "projectOption";
export type SpecTechnicalStatus = "ready" | "incomplete" | "unverified" | "stale" | "error";
export type SpecItem = {
  elevationInsertion?: {
    version: 1; circuit: 1 | 2; side: import("./collector-calculations").CollectorType; pumpIds: string[]; stubTrimMm: number;
    route: import("./elevation-route").ElevationRoute; fittings: import("./elevation-insertion-bom").ElevationInsertionFittings;
    parts: import("./elevation-insertion-bom").ElevationBomPart[];
  };
  elevationCollectorAdjustment?: { originalPrice: number | null; removedRub: number; bom: import("./collector-calculations").CollectorBomItem[]; outwardMm: number; directPumpIds: string[] };
  cabinetDimensions?: import("./control-cabinet-dimensions").CabinetDimensions;
  cabinetPlacementNote?: string;
  frameAssembly?: {version:1;parts:Array<{name:string;quantity:number;unit:string;lengthMm?:number;unitPriceRub:number|null;source:string}>};
  selectedPn?: number;
  inletPressureCheck?: { checks: import("./dn-defaults").InletPressureCheck[]; baseStatus: "selected" | "clarify" | "confirmation" };
  dischargePressureCheck?: SpecItem["inletPressureCheck"];
  generatedBy?: "suction-line" | "discharge-line" | "station" | "hydraulic-options";
  hydraulicAssembly?: import("./hydraulic-option-assembly").HydraulicAssembly;
  hydraulicPart?: { location: string; role: string; option: SpecOption };
  technicalStatus?: SpecTechnicalStatus;
  technicalNotes?: string[];
  insertionRequirement?: import("./station-insertion-selection").InsertionRequirement;
  insertionAssembly?: { snapshot: import("./calculated-insertion").CalculatedInsertion; reversed: boolean; accounting: "assembly"; externalFlanges?: { from?: string; to?: string }; sensorConnection?: "fire-pressure-switch"; pumpFlangeExecution?: "dn65-pn16-four-hole" };
  assemblyRole?: string;
  pumpPlacement?: "last" | "except-last";
  pumpFlangeThicknessMm?: number;
  /** Mounting length per stud when the material quantity is measured in metres. */
  studCutLengthMm?: number;
  sourceFingerprint?: string;
  position: string;
  name: string;
  details: string;
  quantity: number;
  unit?: string;
  price?: number | null;
  equipmentId?: string;
  listPrice?: number | null;
  priceCurrency?: "USD" | "CNY" | "RUB" | null;
  manufacturer?: string;
  description?: string;
  section?: SpecSection;
  option?: SpecOption;
  status: "selected" | "clarify" | "confirmation";
};
export type SpecEntity = { kind: "spec"; markupCalculation?: import("./station-markup").StationMarkupResult; laborCalculation?: import("./station-labor").StationLaborResult; frameCalculation?: import("./frame-calculation/project").FrameResult; hydraulicPorts?: ReturnType<typeof import("./station-hydraulic-ports").stationHydraulicPortLedger>; items: SpecItem[]; autoHydraulics?: boolean; identityVersion?: 1; synchronization?: { fingerprint: string; reasons: string[] } };
export type ModelEntity = { kind: "model"; view: { rotation: number; zoom: number }; mode?: "preview" | "editor"; editor?: EditorState };
export type ComponentsEntity = { kind:"components" };
export type CabinetEntity = { kind:"cabinet" };
export type IssuesEntity = { kind:"issues" };
export type AssistantEntity = { kind:"assistant" };
export type CollectorMaterial = "st20" | "aisi304";
export type ValveConnection = "threaded" | "flanged";
export type ValvePn = 10 | 16 | 25;
export type ShutoffValveType = "butterfly" | "ball";
export type DnEntity = {
  kind:"dn";
  insertionDesigns?: Record<string, import("./station-insertion-selection").InsertionDesign>;
  pumpSuctionPort?: PumpPortOverride | null;
  secondaryPumpSuctionPort?: PumpPortOverride | null;
  pumpDischargePort?: PumpPortOverride | null;
  secondaryPumpDischargePort?: PumpPortOverride | null;
  suctionCollectorDn:number|null;
  dischargeCollectorDn:number|null;
  suctionValveDn:number|null;
  dischargeValveDn:number|null;
  collectorMaterial:CollectorMaterial|null;
  connectionType:ValveConnection|null;
  pn:ValvePn|null;
  suctionValveType:ShutoffValveType|null;
  dischargeValveType:ShutoffValveType|null;
  secondarySuctionValveDn:number|null;
  secondaryDischargeValveDn:number|null;
  secondaryConnectionType:ValveConnection|null;
  secondaryPn:ValvePn|null;
  secondarySuctionValveType:ShutoffValveType|null;
  secondaryDischargeValveType:ShutoffValveType|null;
};
export type ProjectEntity = InputEntity | ChartEntity | SketchEntity | SettingsEntity | DnEntity | SpecEntity | ComponentsEntity | CabinetEntity | ModelEntity | CollectorsEntity | IssuesEntity | AssistantEntity;

declare const __PSC_CALC_METHOD__:string;
export const calculationMethod=typeof __PSC_CALC_METHOD__==="string"?__PSC_CALC_METHOD__:"development";
export type ProjectConfig = {
  workspace2?:WorkspaceData;
  schemaVersion: 1;
  project: { id: string; name: string; autoName?: boolean; copyOf?: {id:string;ownerId:string;revision:number}; createdAt: string; updatedAt: string; modelLibraryVersion?: string; recalculatedAt?: string; calculationMethod?: string; graphVersion?: string };
  station: { selectedPumpId?: string; selectedPumpModel?: string; workingPumpCount?: number; reservePumpCount?: number; totalPumpCount?: number; secondaryPumpId?: string; secondaryPumpModel?: string; secondaryWorkingPumpCount?: number; secondaryReservePumpCount?: number; secondaryTotalPumpCount?: number };
  workspace: { zoom: number; mode:WorkspaceMode; gridHeightScreens:number; grid:WorkspaceGrid; windows: PanelState[] };
  entities: Record<string, ProjectEntity>;
};

export const DEFAULT_PANELS: PanelState[] = [
  { id: "input", activeTool: "input", entityId: "system-input", x: 18, y: 18, w: 550, h: 545, z: 1 },
  { id: "chart", activeTool: "chart", entityId: "working-point", x: 586, y: 18, w: 510, h: 390, z: 2 },
  { id: "spec", activeTool: "spec", entityId: "station-spec", x: 586, y: 426, w: 510, h: 270, z: 3 },
  { id: "model", activeTool: "model", entityId: "station-model", x: 1114, y: 18, w: 290, h: 390, z: 4 },
  { id: "settings", activeTool: "settings", entityId: "station-settings", x: 1114, y: 426, w: 390, h: 390, z: 5 },
];

const now = () => new Date().toISOString();
const projectId = () => `PS-${new Date().getFullYear()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

export const DEFAULT_SPEC_ITEMS: SpecItem[] = [
  { position: "03", name: "Шкаф управления", details: "Не выбран", quantity: 0, unit: "шт.", price: null, description: "Выберите насосы для подбора управления", section: "control", option: "controlCabinet", generatedBy: "station", status: "clarify", technicalStatus: "incomplete" },
  { position: "03.01", name: "Коллектор подводящий", details: "Нержавеющая сталь", quantity: 1, unit: "шт.", price: null, description: "Общий всасывающий коллектор", section: "suction", option: "suctionCollector", status: "clarify" },
  { position: "03.02", name: "Затвор дисковый", details: "Межфланцевый", quantity: 0, unit: "шт.", price: null, description: "На подводящей линии каждого насоса", section: "suction", option: "primarySuctionValve", technicalStatus: "incomplete", status: "clarify" },
  { position: "03.03", name: "Манометр", details: "С комплектом подключения", quantity: 1, unit: "шт.", price: null, description: "Контроль давления на входе", section: "suction", status: "clarify" },
  { position: "03.04", name: "Реле давления", details: "Защита от сухого хода", quantity: 1, unit: "шт.", price: null, description: "Автоматика подводящей линии", section: "suction", status: "clarify" },
  { position: "04.11", name: "Клапан обратный", details: "Межфланцевый", quantity: 0, unit: "шт.", price: null, description: "На напорной линии каждого насоса", section: "discharge", option: "primaryCheckValve", technicalStatus: "incomplete", status: "clarify" },
  { position: "04.10", name: "Затвор дисковый", details: "Межфланцевый", quantity: 0, unit: "шт.", price: null, description: "На напорной линии каждого насоса", section: "discharge", option: "primaryDischargeValve", technicalStatus: "incomplete", status: "clarify" },
  { position: "04.02", name: "Коллектор напорный", details: "Нержавеющая сталь", quantity: 1, unit: "шт.", price: null, description: "Общий напорный коллектор", section: "discharge", option: "dischargeCollector", status: "clarify" },
  { position: "04.04", name: "Бак мембранный", details: "Объём уточняется настройками", quantity: 0, unit: "шт.", price: null, description: "Стабилизация давления", section: "discharge", option: "membraneTank", technicalStatus: "incomplete", status: "clarify" },
  { position: "04.05", name: "Преобразователь давления", details: "Выход 4–20 мА", quantity: 0, unit: "шт.", price: null, description: "Обратная связь для шкафа управления", section: "discharge", option: "pressureTransducer", technicalStatus: "incomplete", status: "clarify" },
  { position: "04.06", name: "Заглушка коллектора", details: "Комплект для подводящего и напорного коллекторов", quantity: 0, unit: "шт.", price: null, description: "Закрытие резервных патрубков", section: "discharge", option: "collectorPlugs", technicalStatus: "incomplete", status: "clarify" },
  { position: "04.07", name: "Затвор разделительный", details: "На коллекторах пожаротушения", quantity: 0, unit: "шт.", price: null, description: "Разделение секций коллекторов", section: "discharge", option: "isolatingValves", technicalStatus: "incomplete", status: "clarify" },
  { position: "05.01", name: "Рама насосной установки", details: "Сталь с защитным покрытием", quantity: 0, unit: "шт.", price: null, description: "Общая несущая рама", section: "frame", option: "frame", technicalStatus: "incomplete", status: "clarify" },
  { position: "05.02", name: "Стойка шкафа управления", details: "Левая и правая", quantity: 0, unit: "шт.", price: null, description: "Крепление шкафа к раме", section: "frame", option: "cabinetStand", technicalStatus: "incomplete", status: "clarify" },
  { position: "05.03", name: "Комплект крепежа", details: "Болты, шайбы и заклёпочные гайки", quantity: 0, unit: "компл.", price: null, description: "Монтаж оборудования", section: "frame", option: "mountingKit", technicalStatus: "incomplete", status: "clarify" },
  { position: "05.04", name: "Виброопора", details: "Типоразмер уточняется", quantity: 0, unit: "шт.", price: null, description: "Установка рамы на основание", section: "frame", option: "vibrationMounts", technicalStatus: "incomplete", status: "clarify" },
];

export function createProject(name = "Новая насосная станция", seed?: { id?: string; timestamp?: string; baseValues?: AppliedBaseValues }): ProjectConfig {
  const timestamp = seed?.timestamp ?? now();
  return synchronizeCollectors({
    schemaVersion: 1,
    project: { calculationMethod, id: seed?.id ?? projectId(), name, createdAt: timestamp, updatedAt: timestamp },
    station: {},
    workspace: { zoom: 100, mode:"free", grid:{columns:2,rows:2,columnSizes:[1,1],rowSizes:[1,1],cells:["input","chart","spec","model"]}, gridHeightScreens:1, windows: DEFAULT_PANELS.map(window => ({ ...window })) },
    entities: {
      "system-input": { kind: "input", flowRate: null, head: null, staticHead: null, workingPumpCount: null, reservePumpCount: null, medium: "water", calculated: false },
      "system-input-2": { kind: "input", flowRate: null, head: null, staticHead: null, workingPumpCount: null, reservePumpCount: null, medium: "water", calculated: false },
      "working-point": { kind: "chart", efficiency: 78, power: 22, npsh: 3.2 },
      "working-point-2": { kind: "chart", efficiency: 78, power: 22, npsh: 3.2 },
      "pump-sketch": { kind: "sketch" },
      "pump-sketch-2": { kind: "sketch" },
      "station-settings": defaultProjectSettings(seed?.baseValues),
      "station-dn": { kind: "dn", suctionCollectorDn: null, dischargeCollectorDn: null, suctionValveDn: null, dischargeValveDn: null, collectorMaterial: null, connectionType:null, pn:null, suctionValveType:null, dischargeValveType:null, secondarySuctionValveDn:null, secondaryDischargeValveDn:null, secondaryConnectionType:null, secondaryPn:null, secondarySuctionValveType:null, secondaryDischargeValveType:null },
      "station-spec": { kind: "spec", identityVersion: 1, items: migrateSpecificationItems(DEFAULT_SPEC_ITEMS) },
      "station-components": { kind: "components" },
      "station-control-cabinet": { kind: "cabinet" },
      "station-issues": { kind: "issues" },
      "station-assistant": { kind: "assistant" },
      "station-collectors": createCollectors(),
      "station-model": { kind: "model", view: { rotation: 0, zoom: 1 } },
    },
  });
}

function finite(value: unknown, fallback: number) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function normalizeGridHeightScreens(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 1;
  return Math.max(0.1, Number(value.toFixed(1)));
}

export function parseProjectConfig(raw: unknown, preserveCalculation = false): ProjectConfig {
  if (!raw || typeof raw !== "object") throw new Error("Файл не содержит объект проекта");
  const candidate = raw as Partial<ProjectConfig>;
  if (candidate.schemaVersion !== 1) throw new Error("Неподдерживаемая версия файла проекта");
  if (!candidate.project || typeof candidate.project.name !== "string" || typeof candidate.project.id !== "string") throw new Error("В файле отсутствуют данные проекта");
  if (!candidate.workspace || !Array.isArray(candidate.workspace.windows) || !candidate.entities || typeof candidate.entities !== "object") throw new Error("В файле отсутствует рабочее пространство");
  const allowed = new Set<PanelKind>(["input", "chart", "sketch", "input2", "chart2", "sketch2", "settings", "dn", "spec", "components", "cabinet", "collectors", "model", "issues", "assistant"]);
  const windows = candidate.workspace.windows.map((window, index) => {
    if (!window || typeof window.id !== "string" || typeof window.entityId !== "string" || !candidate.entities?.[window.entityId]) throw new Error(`Некорректное окно № ${index + 1}`);
    const legacyTool = allowed.has(window.id as PanelKind) ? window.id as PanelKind : undefined;
    const activeTool = allowed.has(window.activeTool as PanelKind) ? window.activeTool : legacyTool;
    const savedHeight = finite(window.h, 260);
    return { ...window, activeTool, minimized: Boolean(window.minimized), x: Math.max(0, finite(window.x, 0)), y: Math.max(0, finite(window.y, 0)), w: Math.max(280, finite(window.w, 320)), h: Math.max(220, activeTool === "input" && savedHeight === 650 ? 545 : savedHeight), z: finite(window.z, index + 1) };
  });
  const needsSettingsPanel = !candidate.entities["station-settings"] && !windows.some(window => window.activeTool === "settings");
  const defaults = createProject(candidate.project.name, { id: candidate.project.id, timestamp: candidate.project.createdAt || now() });
  const entities = { ...defaults.entities, ...candidate.entities } as Record<string, ProjectEntity>;
  entities["station-assistant"] = { kind: "assistant" };
  const rawSettings = entities["station-settings"] as Partial<SettingsEntity>;
  const rawModel = entities["station-model"] as Partial<ModelEntity> | null;
  const savedSpecRows = (entities["station-spec"] as SpecEntity)?.items;
  const modelRows = Array.isArray(savedSpecRows) ? savedSpecRows : [];
  const editor = rawModel?.editor && editorWithoutSeparateCabinet(
    normalizeEditor(rawModel.editor, false, modelRows, rawSettings.stationType ?? "utility"), rawSettings.cabinetSeparate === true, modelRows
  );
  entities["station-model"] = { kind: "model", view: { rotation: finite(rawModel?.view?.rotation, 0), zoom: finite(rawModel?.view?.zoom, 1) }, mode: rawModel?.mode === "editor" ? "editor" : "preview", ...(editor ? { editor } : {}) };

  const input = entities["system-input"] as InputEntity & { pumpCount?: number } | undefined;
  if (input?.kind === "input") entities["system-input"] = { ...input, staticHead: input.staticHead ?? 0, workingPumpCount: input.workingPumpCount == null ? null : Math.max(1, finite(input.workingPumpCount, Math.max(1, finite(input.pumpCount, 2) - 1))), reservePumpCount: input.reservePumpCount == null ? null : Math.max(0, finite(input.reservePumpCount, 1)), calculated: input.calculated ?? (input.flowRate != null && input.head != null) };
  const input2 = entities["system-input-2"] as InputEntity | undefined;
  if (input2?.kind === "input") entities["system-input-2"] = { ...input2, staticHead: input2.staticHead ?? 0, workingPumpCount: input2.workingPumpCount == null ? null : Math.max(1, finite(input2.workingPumpCount, 1)), reservePumpCount: input2.reservePumpCount == null ? null : Math.max(0, finite(input2.reservePumpCount, 0)), calculated: input2.calculated ?? false };
  if (rawSettings.requestNumber !== undefined && !validRequestNumber(rawSettings.requestNumber)) throw Error(REQUEST_NUMBER_MESSAGE);
  const stationType = rawSettings.stationType ?? "utility";
  entities["station-settings"] = { kind: "settings", ...(rawSettings.manualOptions !== undefined ? { manualOptions: normalizeProjectManualOptions(rawSettings.manualOptions) } : {}), ...(rawSettings.requestNumber !== undefined ? {requestNumber:rawSettings.requestNumber} : {}), pressureChecksEnabled: pressureChecksEnabled(rawSettings), inletHead: typeof rawSettings.inletHead === "number" && Number.isFinite(rawSettings.inletHead) ? rawSettings.inletHead : null, stationType, combinedCircuitsSimultaneous: stationType === "combined" && rawSettings.combinedCircuitsSimultaneous === true, membraneTank: rawSettings.membraneTank ?? false, ...(typeof rawSettings.cabinetSeparate === "boolean" ? {cabinetSeparate:rawSettings.cabinetSeparate} : {}), membraneTankVolume: [8, 50, 80, 100].includes(rawSettings.membraneTankVolume ?? 0) ? rawSettings.membraneTankVolume! : 8, vibrationCompensators: rawSettings.vibrationCompensators ?? false, dendorValves: rawSettings.dendorValves === true, collectorPlugs: rawSettings.collectorPlugs ?? false, isolatingValves: rawSettings.isolatingValves ?? false, jockeyPump: rawSettings.jockeyPump ?? false, ...(rawSettings.hydraulicOptions ? { hydraulicOptions: normalizeHydraulicOptions(rawSettings.hydraulicOptions) } : {}), usdRate: finite(rawSettings.usdRate, 85), cnyRate: finite(rawSettings.cnyRate, 13), manufacturerDiscounts: { cnp: finite(rawSettings.manufacturerDiscounts?.cnp, 45), aquastrong: finite(rawSettings.manufacturerDiscounts?.aquastrong, 55), onis: finite(rawSettings.manufacturerDiscounts?.onis, 0), vandjord: finite(rawSettings.manufacturerDiscounts?.vandjord, 25), wellmix: finite(rawSettings.manufacturerDiscounts?.wellmix, 35) } };
  const rawDn = entities["station-dn"] as Partial<DnEntity>;
  const savedDn = (value:unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
  const connection = (value:unknown):ValveConnection|null => value==="threaded"||value==="flanged"?value:null;
  const pn = (value:unknown):ValvePn|null => value===10||value===16||value===25?value:null;
  const valveType = (value:unknown):ShutoffValveType|null => value==="butterfly"||value==="ball"?value:null;
  const parsedSettings = entities["station-settings"] as SettingsEntity;
  const sharedDn = sharedCollectorOverrides(rawDn, hasSecondCollectorCircuit(parsedSettings));
  entities["station-dn"] = { kind:"dn", suctionCollectorDn:savedDn(sharedDn.suctionCollectorDn), dischargeCollectorDn:savedDn(sharedDn.dischargeCollectorDn), suctionValveDn:savedDn(rawDn.suctionValveDn), dischargeValveDn:savedDn(rawDn.dischargeValveDn), collectorMaterial:rawDn.collectorMaterial==="st20"||rawDn.collectorMaterial==="aisi304"?rawDn.collectorMaterial:null, connectionType:connection(rawDn.connectionType), pn:pn(rawDn.pn), suctionValveType:valveType(rawDn.suctionValveType), dischargeValveType:valveType(rawDn.dischargeValveType), secondarySuctionValveDn:savedDn(rawDn.secondarySuctionValveDn), secondaryDischargeValveDn:savedDn(rawDn.secondaryDischargeValveDn), secondaryConnectionType:connection(rawDn.secondaryConnectionType), secondaryPn:pn(rawDn.secondaryPn), secondarySuctionValveType:valveType(rawDn.secondarySuctionValveType), secondaryDischargeValveType:valveType(rawDn.secondaryDischargeValveType) };
  const cabinetSize = parseCabinetSize(rawSettings.cabinetSize);
  if (typeof rawSettings.pumpCableLengthM === "number" && Number.isFinite(rawSettings.pumpCableLengthM) && rawSettings.pumpCableLengthM > 0) parsedSettings.pumpCableLengthM = rawSettings.pumpCableLengthM;
  if (cabinetSize) parsedSettings.cabinetSize = cabinetSize;
  if (rawSettings.bentFrameThickness === "3") parsedSettings.bentFrameThickness = "3";
  parsedSettings.geometryEnabled = rawSettings.geometryEnabled === true;
  parsedSettings.baseValues = rawSettings.baseValues ?? legacyBaseSnapshot();
  if (!parsedSettings.baseValues?.versions || !parsedSettings.baseValues.values?.financial) throw new Error("Некорректная версия базовых значений");
  parsedSettings.manufacturerDiscounts = { ...parsedSettings.baseValues.values.financial.discounts, ...parsedSettings.manufacturerDiscounts, ...Object.fromEntries(Object.entries(rawSettings.manufacturerDiscounts ?? {}).filter(([,v]) => typeof v === "number" && Number.isFinite(v))) };
  entities["station-collectors"] = normalizeCollectors(entities["station-collectors"]);
  const normalizedDn = entities["station-dn"] as DnEntity;
  if (rawDn.insertionDesigns && typeof rawDn.insertionDesigns === "object" && !Array.isArray(rawDn.insertionDesigns)) {
    normalizedDn.insertionDesigns = Object.fromEntries(Object.entries(rawDn.insertionDesigns).filter(([key, design]) =>
      /^(suction|discharge):(primary|secondary)-[a-z-]+$/.test(key) && design && savedDn(design.totalLengthMm) !== null &&
      design.configuration?.version === 1 && design.configuration.left && design.configuration.right && design.configuration.sensor));
  }
  for (const key of ["pumpSuctionPort", "secondaryPumpSuctionPort", "pumpDischargePort", "secondaryPumpDischargePort"] as const) {
    const port = rawDn[key];
    if (port && typeof port.pumpId === "string") normalizedDn[key] = { pumpId: port.pumpId, dn: savedDn(port.dn), connection: connection(port.connection), source: typeof port.source === "string" ? port.source : "Указано пользователем", maxPressure: typeof port.maxPressure === "number" && port.maxPressure > 0 ? port.maxPressure : null, maxInletPressure: savedDn(port.maxInletPressure) };
  }
  const spec = entities["station-spec"] as SpecEntity | undefined;
  if (spec?.kind === "spec") {
    const items = Array.isArray(spec.items) ? spec.items : [];
    entities["station-spec"] = { ...spec, identityVersion: 1,
      items: spec.identityVersion === 1 ? items : migrateSpecificationItems(items) };
  }
  const rawWorkspace=candidate.workspace as Partial<ProjectConfig["workspace"]>,mode:WorkspaceMode=rawWorkspace.mode==="mobile"||rawWorkspace.mode==="grid"?rawWorkspace.mode:"free",rawGrid=rawWorkspace.grid;
  const columns=Math.min(6,Math.max(1,Math.round(finite(rawGrid?.columns,2)))),rows=Math.min(6,Math.max(1,Math.round(finite(rawGrid?.rows,2)))),cellCount=columns*rows;
  const normalizeSizes=(sizes:unknown,count:number)=>Array.isArray(sizes)&&sizes.length===count?sizes.map(value=>Math.max(.1,finite(value,1))):Array.from({length:count},()=>1);
  const hasSavedCells=Array.isArray(rawGrid?.cells),savedCells=hasSavedCells?rawGrid!.cells.slice(0,cellCount).map(id=>typeof id==="string"&&windows.some(panel=>panel.id===id)?id:null):[];
  const fallbackCells=windows.filter(panel=>!panel.minimized).slice(0,cellCount).map(panel=>panel.id);
  const cells=Array.from({length:cellCount},(_,index)=>hasSavedCells?savedCells[index]??null:fallbackCells[index]??null);
  const config:ProjectConfig={
    ...(candidate.workspace2?{workspace2:parseWorkspaceData(candidate.workspace2)}:{}),
    schemaVersion: 1,
    project: { ...candidate.project, name: candidate.project.name.trim() || "Без названия", createdAt: candidate.project.createdAt || now(), updatedAt: candidate.project.updatedAt || now() },
    station: candidate.station ?? {},
    workspace: { zoom: Math.min(150, Math.max(50, finite(candidate.workspace.zoom, 100))), mode, gridHeightScreens:normalizeGridHeightScreens(rawWorkspace.gridHeightScreens), grid:{columns,rows,columnSizes:normalizeSizes(rawGrid?.columnSizes,columns),rowSizes:normalizeSizes(rawGrid?.rowSizes,rows),cells}, windows: needsSettingsPanel ? [...windows, { ...DEFAULT_PANELS.find(window => window.activeTool === "settings")! }] : windows },
    entities,
  };
  const normalized=synchronizeCollectors(config);
  if(!preserveCalculation)return normalized;
  const collectors=normalized.entities["station-collectors"] as CollectorsEntity;
  const saved=candidate.entities["station-collectors"] as Partial<CollectorsEntity>|undefined;
  for(const side of ["suction","discharge"] as const){
    const original=saved?.[side];
    if(original?.configuration && original.recommended){
      const checked=collectors[side];
      collectors[side]={...checked,configuration:original.configuration,recommended:original.recommended,
        code:original.code,status:original.status,database:original.database,databaseStatus:original.databaseStatus,
        currentCatalogVersion:original.currentCatalogVersion,sourceFingerprint:original.sourceFingerprint,
        calculation:(entities["station-collectors"] as CollectorsEntity)[side].calculation};
    }
  }
  // Opening a snapshot must not substitute today's collector pricing in its BOM.
  return {...normalized,entities:{...normalized.entities,"station-collectors":collectors,"station-spec":entities["station-spec"]}};
}

export function withUpdatedTimestamp(config: ProjectConfig): ProjectConfig {
  return { ...config, project: { ...config.project, updatedAt: now() } };
}

export function projectFilename(config: ProjectConfig) {
  const safe = [...config.project.name.trim()].map(character => character.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(character) ? "-" : character).join("").replace(/\s+/g, " ") || "project";
  return `${safe}.pumpstation.json`;
}
