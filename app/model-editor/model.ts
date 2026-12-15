import { engineeringOperation, registerOperation } from "../engineering/runtime";
import { addFrameSupports, parseSupportFittings, type SupportFittings } from "./frame-supports";
import { FRAME_SUPPORT_REVISION } from "../frame-calculation/supports";
import { applyChannelFrame, parseChannelGeometry, addChannelCabinet } from "./channel-frame";
import type { ChannelGeometry } from "../frame-calculation/channel-types";
import { parseChannelFrameAssembly,type ChannelFrameAssembly } from "./channel-frame-assembly";
import { MAX_TOTAL_PUMPS } from "../pump-counts";
import { LEGACY_FLANGE_FACE_TO_PIPE_END_MM, baseFlangeFaceToPipeEndMm } from "../base-values";
import { pumpSpacingGap } from "../pump-spacing";
import { isReonButterfly } from "../reon-valves";
import { FIRE_PUMP_INSTRUMENTS_REVISION } from "../fire-pump-instruments";
import { TANK_LAYOUT_REVISION } from "../tank-connection";
import { addFrameStands, followFrameMounts, parseFrameMount, retainedFrameMount, legacyFrameStand, pumpFrameFastenerPreview, FRAME_STAND_REVISION, type FrameMount } from "./frame-assemblies";
import { parseFrameDrilling, type FrameDrilling } from "./frame-drilling";
import { smartStandByHash } from "./smart-stand-geometry";
import { readPumpMountingCad } from "../frame-calculation/types";
import { cabinetBodyForWidth } from "../frame-calculation/cabinet-mountings";
import { pumpFrameOrientation } from "../frame-calculation/channel-mountings";
import { verticalFramePump } from "../frame-calculation/vertical-channel";
import { readCabinetDimensions } from "../control-cabinet-dimensions";
import { parseFrameHardware, parseFrameProfile, type FrameHardware, type FrameProfile } from "./frame-hardware";
import { addTankConnections, followTankConnections, parseTankMount, retainedTankMount, type TankMount } from "./tank-assemblies";
import type { ProjectConfig, InputEntity, SettingsEntity, DnEntity, SpecEntity, ModelEntity } from "../project-config";
import { pumpHasNonRoundFlange, type Pump } from "../pump-catalog";
import type { CollectorsEntity } from "../collector-project";
import { catalogPumpPort, resolvePumpPortData } from "../pump-ports";
import { defaultSnaps, normalizeSnaps, type SnapSettings } from "./snap-settings";
import { specificationModels } from "./specification-models";
import { hadSeparateCabinet, removeSeparateCabinet } from "./separate-cabinet";
import { parseInsertionTemplate, parseConnectionPoint, type InsertionTemplate, type InsertionShape, type ConnectionPoint } from "./insertion-types";
import {
  addLineAssemblies, mountingRotation, swapValveMountingPorts, REON_VALVE_TURN_REVISION,
  INLINE_DISCHARGE_UPRIGHT_REVISION, INLINE_DISCHARGE_UPRIGHT_NOTE, DISCHARGE_QUARTER_TURN_NOTE,
} from "./line-assembly";
import { parseLineBinding, parseLineJoints, parseLineShape, pipeThreadConflict, type LineBinding, type LineCatalog, type LineJoint } from "./line-types";
import { COLLECTOR_INSTRUMENT_RULES_REVISION, defaultCollectorMount, parseCollectorBinding, resolveCollectorMount, type CollectorBinding } from "./collector-types";
import { applyCollectorTemplate, buildCollectorTemplate, collectorTankX, finishCollectorTemplate } from "./collector-template";
import { resolvedCollectorMetal } from "./collector-mesh";
import { PUMP_LINE_RULES_REVISION } from "../line-insertion";
import { VIBRATION_DIMENSIONS_REVISION } from "../vibration-dimensions";
import { FRAME_RULE_REVISION, projectFrameSelection } from "../frame-selection";
import { addValveControls, composeValvePose, followValveControls, parseValveControl, relativePose, removeNonFireReonControls, VALVE_CONTROL_REVISION, type ValveControl } from "./valve-controls";
import { hasLegacyDrillingBlock, isHardwareRow, rebuildFasteners } from "./flange-fasteners";
import { upgradeStampedFlanges } from "./stamped-flanges";
import { FASTENER_REVISION, parseFastenerBinding, parseFastenerCatalog, type FastenerBinding, type FastenerCatalog } from "./fastener-types";
import { crvMounting, crvMountingNotes, crvPorts, crvPumpMounting, isCrv, isCrvInlet, type CrvFlowConfirmations, type CrvInlet } from "./crv-mounting";
import { crvConnection } from "../crv-connections";
import { resolvePumpLayout, resolveStationPumpLayout, parsePumpGeometry, type PumpGeometryInfo } from "./pump-spatial";
import { END_SUCTION_PORTS_REVISION } from "./end-suction-ports";
import { horizontalPumpDrawing } from "./horizontal-pump-drawings";
import { onisMvCadSource } from "./onis-mv-cad";
import { CDM15_6_ARTICLE_ID } from "./cdm15-6-cad";
import { isRegisteredEvr, preparedPumpCadIsNonRoundVariant, preparedPumpCadNote, preparedPumpCadRevision, requiresInlineConnectionReview } from "./prepared-pump-cad";
import { chlftExecution, chlftMeshUrl, hasChlftDrawing, hasDirectChlftStep, isChlftComponent, CHLFT_LAYOUT_REVISION, CHLFT_STEP_REVISION } from "./chlft-layout";
import { pumpCadProfile } from "./pump-cad-profile";
import { confirmedCdmFlangePort } from "./cdm-cad-ports";
import { addInstrumentAssemblies, followInstrumentAssemblies, parseInstrumentMount, retainedInstrumentMount, removeLegacyFireRelayModels, RETIRED_FIRE_INSERTION, INSTRUMENT_MOUNT_REVISION, type InstrumentMount } from "./instrument-assemblies";

/** All positions, source CAD coordinates and dimensions use mm; Euler angles use degrees, XYZ. */
export type Vec3 = [number, number, number];
export type Bounds = [number, number, number, number, number, number];
export type Port = { id: string; point: Vec3; axis?: Vec3; provisional?: boolean } & Partial<Omit<ConnectionPoint, "id" | "point" | "axis" | "provisional">>;
export type PortRef = { componentId: string; portId: string };
export type PumpProfile = {
  pumpId?: string; key?: string; bounds: Bounds; ports: Port[]; source: string; sourceHash: string;
  meshUrl?: string; mapping: string; warnings: string[];
  inlineLayoutDimensions?: readonly number[];
  flowReview?: { status: string; previousNormalizedHash: string; flowNormalized?: Vec3 };
};
export type ProfileCatalog = { version: 1; profiles: Record<string, PumpProfile>; equipment?: Record<string, PumpProfile> };
export type Component = {
  id: string; name: string; kind: "pump" | "collector" | "pipe" | "frame" | "equipment";
  equipmentId?: string; sourceKey?: string; sourceNote: string;
  cadSource?: { path: string; hash: string };
  /** Display-only mesh derived from the archived STEP for this CHLF(T) size. */
  chlftReferenceHash?: string;
  inlineConnectionStatus?: "reviewed" | "pending";
  frameColor?: "blue" | "red";
  position: Vec3; rotation: Vec3; hidden: boolean; opacity: number; locked: boolean;
  parameters: { length: number; width: number; height: number; diameter: number; routeOffset: number; wallThickness?: number };
  bounds?: Bounds; meshUrl?: string; ports: Port[];
  pumpGeometry?: PumpGeometryInfo;
  insertion?: { template: InsertionTemplate; hiddenPieceIds: string[] };
  collector?: CollectorBinding;
  line?: LineBinding; shape?: InsertionShape;
  valveControl?: ValveControl;
  instrumentMount?: InstrumentMount;
  tankMount?: TankMount;
  frameMount?: FrameMount;
  frameDrilling?: FrameDrilling;
  frameHardware?: FrameHardware;
  supportFittings?: SupportFittings;
  frameProfile?: FrameProfile;
  channelFrame?: ChannelGeometry;
  channelFrameAssembly?: ChannelFrameAssembly;
  fastener?: FastenerBinding;
  autoPose?: { position: Vec3; rotation: Vec3; parametersKey?: string };
  routing?: { from: PortRef; to: PortRef; automatic: boolean; points: Vec3[] };
  orphaned?: boolean;
};
export type Assembly = { version: 1; sourceFingerprint: string; components: Component[]; lineJoints?: LineJoint[]; lineDataRevision?: string; fastenerCatalog?: FastenerCatalog; crvFlow?: CrvFlowConfirmations; separateCabinetEquipmentId?: string | null };
export type CameraView = { position: Vec3; target: Vec3 };
export type EditorState = {
  version: 1; assembly: Assembly | null; selectedId: string | null;
  selectedPieceId?: string;
  grid: boolean; snap: boolean; snapStep: number; camera?: CameraView;
  showFasteners?: boolean;
  objectSnaps: SnapSettings;
  referencePoints: Array<{ id: string; componentId: string; point: Vec3; approximate?: boolean }>;
};
export const emptyEditor = (): EditorState => ({ version: 1, assembly: null, selectedId: null, grid: true, snap: true, snapStep: 25, objectSnaps: defaultSnaps(), referencePoints: [] });
export const add = (a: Vec3, b: Vec3): Vec3 => a.map((v, i) => v + b[i]) as Vec3;
export const subtract = (a: Vec3, b: Vec3): Vec3 => a.map((v, i) => v - b[i]) as Vec3;
export const distance = (a: Vec3, b: Vec3) => Math.hypot(...subtract(a, b));
export const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const positive = (v: unknown, fallback: number) => finite(v) && v > 0 && v <= 1e6 ? v : fallback;
const object = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const vec = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(n => finite(n) && Math.abs(n) <= 1e7);
const safeId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 240;
const safeMesh = (v: unknown): v is string => typeof v === "string" && (/^\/model-assets\/[a-zA-Z0-9_-]+\.stl$/.test(v) || /^\/api\/model-preparation\/assets\/model-[a-f0-9]{64}-v1\.stl$/.test(v));

const INVALID_INSERTION = "Повреждён или не поддерживается сохранённый шаблон вставки. Загрузите позицию из базы заново.";
export function parseCameraView(raw: unknown): CameraView | undefined {
  const { position, target } = object(raw);
  if (vec(position) && vec(target) && distance(position, target) > .01) {
    return { position: [...position], target: [...target] };
  }
}

export function normalizeEditor(raw: unknown, rebuildGeometry = true, spec: SpecEntity["items"] = [], stationType?: SettingsEntity["stationType"]): EditorState {
  const value = object(raw), result = emptyEditor();
  if (value.version !== 1) return result;
  result.objectSnaps = normalizeSnaps(value.objectSnaps);
  if (Array.isArray(value.referencePoints)) result.referencePoints = value.referencePoints.slice(0, 500).flatMap(raw => {
    const p = object(raw);
    return safeId(p.id) && safeId(p.componentId) && vec(p.point) ? [{ id: p.id, componentId: p.componentId, point: [...p.point] as Vec3, ...(p.approximate === true ? { approximate: true } : {}) }] : [];
  });
  result.grid = value.grid !== false; result.snap = value.snap !== false;
  result.showFasteners = value.showFasteners !== false;
  result.snapStep = Math.min(1000, Math.max(1, positive(value.snapStep, 25)));
  result.selectedId = safeId(value.selectedId) ? value.selectedId : null;
  if (safeId(value.selectedPieceId)) result.selectedPieceId = value.selectedPieceId;
  const camera = parseCameraView(value.camera);
  if (camera) result.camera = camera;
  const assembly = object(value.assembly);
  // Expanded branches contain many instances; the old 500-part limit remains for legacy scenes.
  if (assembly.version !== 1 || !Array.isArray(assembly.components) || assembly.components.length > (Array.isArray(assembly.lineJoints) ? 3000 : 500)) return result;
  const components: Component[] = [], ids = new Set<string>();
  for (const raw of assembly.components) {
    const c = object(raw), p = object(c.parameters);
    if (!safeId(c.id) || ids.has(c.id) || !["pump", "collector", "pipe", "frame", "equipment"].includes(String(c.kind)) || !vec(c.position) || !vec(c.rotation)) continue;
    ids.add(c.id);
    const ports: Port[] = Array.isArray(c.ports) ? c.ports.slice(0, 100).flatMap(raw => {
      const port = object(raw);
      const full = parseConnectionPoint(raw);
      if (full) return [full];
      const threadDepth = port.connection === "threaded" && port.plane === "thread-reference" && finite(port.threadDepthMm) && port.threadDepthMm > 0 && port.threadDepthMm <= 1e6
        ? { threadDepthMm: port.threadDepthMm } : {};
      return safeId(port.id) && vec(port.point) ? [{ id: port.id, point: [...port.point] as Vec3, ...(vec(port.axis) ? { axis: [...port.axis] as Vec3 } : {}), provisional: port.provisional === true,
        ...(["flanged", "threaded", "weld", "collar"].includes(String(port.connection)) ? { connection: port.connection as Port["connection"] } : {}),
        ...(finite(port.dn) && port.dn > 0 ? { dn: port.dn } : {}), ...(finite(port.pn) && port.pn > 0 ? { pn: port.pn } : {}),
        ...Object.fromEntries(["boreMm", "boltCircleMm", "boltHoles", "boltHoleMm"].filter(k => finite(port[k]) && Number(port[k]) > 0).map(k => [k, port[k]])),
        ...(typeof port.thread === "string" ? { thread: port.thread.slice(0, 24) } : {}), ...(typeof port.material === "string" ? { material: port.material.slice(0, 2000) } : {}),
        ...(["male", "female"].includes(String(port.gender)) ? { gender: port.gender as Port["gender"] } : {}),
        ...(["mating-face", "weld-end", "thread-reference"].includes(String(port.plane)) ? { plane: port.plane as Port["plane"] } : {}),
        ...(typeof port.source === "string" ? { source: port.source.slice(0, 12000) } : {}), ...(vec(port.up) ? { up: [...port.up] as Vec3 } : {}), ...threadDepth }] : [];
    }) : [];
    const component: Component = {
      id: c.id, name: typeof c.name === "string" ? c.name.slice(0, 300) : c.id, kind: c.kind as Component["kind"],
      equipmentId: safeId(c.equipmentId) ? c.equipmentId : undefined, sourceKey: safeId(c.sourceKey) ? c.sourceKey : undefined,
      sourceNote: typeof c.sourceNote === "string" ? c.sourceNote.slice(0, 2000) : "Источник не указан",
      position: [...c.position], rotation: [...c.rotation], hidden: c.hidden === true, locked: c.locked === true,
      opacity: finite(c.opacity) ? Math.min(1, Math.max(.1, c.opacity)) : 1,
      parameters: { length: positive(p.length, 500), width: positive(p.width, 200), height: positive(p.height, 200), diameter: positive(p.diameter, 50), routeOffset: finite(p.routeOffset) ? p.routeOffset : 0 },
      ports, meshUrl: safeMesh(c.meshUrl) ? c.meshUrl : undefined, orphaned: c.orphaned === true,
    };
    if(c.frameColor === "blue" || c.frameColor === "red") component.frameColor = c.frameColor;
    if(c.kind==="pump"&&(c.inlineConnectionStatus==="reviewed"||c.inlineConnectionStatus==="pending"))component.inlineConnectionStatus=c.inlineConnectionStatus;
    const cadSource = object(c.cadSource);
    if (component.kind === "pump") component.pumpGeometry = parsePumpGeometry(c.pumpGeometry);
    const line = parseLineBinding(c.line), shape = parseLineShape(c.shape);
    if (line) component.line = line;
    if (shape) component.shape = shape;
    const valveControl = parseValveControl(c.valveControl);
    if (valveControl && valveControl.parentId !== component.id) component.valveControl = valveControl;
    const instrumentMount = parseInstrumentMount(c.instrumentMount);
    if (instrumentMount && instrumentMount.parentId !== component.id) component.instrumentMount = instrumentMount;
    const frameMount = parseFrameMount(c.frameMount);
    if (frameMount && frameMount.parentId !== component.id) component.frameMount = frameMount;
    const frameDrilling = parseFrameDrilling(c.frameDrilling);
    if (frameDrilling) {
      const upright = frameDrilling.normal === "-x" && component.kind === "equipment" &&
        (frameMount?.role === "stand-left" || frameMount?.role === "stand-right") &&
        !!component.meshUrl && smartStandByHash(cadSource.hash)?.meshUrl === component.meshUrl;
      if (upright || component.kind === "frame" && !frameDrilling.normal) component.frameDrilling = frameDrilling;
    }
    component.frameHardware = parseFrameHardware(c.frameHardware);
    component.supportFittings = parseSupportFittings(c.supportFittings);
    component.frameProfile = parseFrameProfile(c.frameProfile);
    if(component.kind==="frame")component.channelFrame=parseChannelGeometry(c.channelFrame);
    component.channelFrameAssembly=parseChannelFrameAssembly(c.channelFrameAssembly,component.channelFrame);
    const tankMount = parseTankMount(c.tankMount);
    if (tankMount && tankMount.parentId !== component.id) component.tankMount = tankMount;
    const fastener = parseFastenerBinding(c.fastener);
    if (fastener) { component.fastener = fastener; component.locked = true; }
    else if (c.fastener !== undefined) continue;
    if (c.collector !== undefined && component.kind === "collector") {
      const collector = parseCollectorBinding(c.collector);
      if (collector) {
        if (rebuildGeometry) collector.template = finishCollectorTemplate(collector.template);
        component.collector = collector; component.ports = collector.template.ports; component.bounds = collector.template.bounds;
      }
      else { component.sourceNote = "Повреждён шаблон коллектора. Обновите состав."; component.ports = []; component.orphaned = true; }
    }
    const autoPose = object(c.autoPose);
    if (vec(autoPose.position) && vec(autoPose.rotation)) component.autoPose = { position: [...autoPose.position], rotation: [...autoPose.rotation], ...(typeof autoPose.parametersKey === "string" ? { parametersKey: autoPose.parametersKey.slice(0, 1000) } : {}) };
    if (finite(p.wallThickness) && p.wallThickness > 0 && p.wallThickness * 2 < component.parameters.diameter) component.parameters.wallThickness = p.wallThickness;
    const insertion = object(c.insertion), template = parseInsertionTemplate(insertion.template);
    if (template && component.kind === "equipment") {
      component.insertion = { template, hiddenPieceIds: Array.isArray(insertion.hiddenPieceIds) ? insertion.hiddenPieceIds.filter((id): id is string => typeof id === "string" && template.geometry.pieces.some(p => p.id === id)) : [] };
      component.ports = template.geometry.ports;
      component.bounds = template.geometry.bounds;
      component.meshUrl = undefined;
      component.equipmentId = template.source.recordId ? `calculated-insertion:${template.source.recordId}` : component.line?.equipmentId;
    } else if (c.insertion !== undefined) {
      component.sourceNote = INVALID_INSERTION;
      component.ports = []; component.meshUrl = undefined; component.orphaned = true;
    }
    if (typeof cadSource.path === "string" && typeof cadSource.hash === "string" && /^[a-f0-9]{64}$/.test(cadSource.hash)) component.cadSource = { path: cadSource.path.slice(0, 1000), hash: cadSource.hash };
    if (isChlftComponent(component)) {
      const hash = chlftExecution(component.equipmentId)!.model.referenceStepHash;
      if (component.meshUrl !== chlftMeshUrl(hash) || c.chlftReferenceHash !== undefined && c.chlftReferenceHash !== hash) {
        component.meshUrl = undefined; component.cadSource = undefined;
      } else if (c.chlftReferenceHash === hash) {
        component.chlftReferenceHash = hash; component.cadSource = undefined;
      } else if (component.cadSource?.hash !== hash || !hasDirectChlftStep(component.equipmentId)) {
        component.meshUrl = undefined; component.cadSource = undefined;
      }
    }
    const bounds = c.bounds;
    if (!template && !component.collector && Array.isArray(bounds) && bounds.length === 6 && bounds.every(finite) && [0, 1, 2].every(i => bounds[i + 3] > bounds[i])) component.bounds = [...bounds] as Bounds;
    const routing = object(c.routing), from = object(routing.from), to = object(routing.to);
    if (c.kind === "pipe" && safeId(from.componentId) && safeId(from.portId) && safeId(to.componentId) && safeId(to.portId) && Array.isArray(routing.points) && routing.points.length >= 2 && routing.points.length <= 20 && routing.points.every(vec)) {
      component.routing = { from: { componentId: from.componentId, portId: from.portId }, to: { componentId: to.componentId, portId: to.portId }, automatic: routing.automatic !== false, points: routing.points.map(p => [...p]) as Vec3[] };
    }
    components.push(component);
  }
  result.assembly = { version: 1, sourceFingerprint: typeof assembly.sourceFingerprint === "string" ? assembly.sourceFingerprint.slice(0, 200000) : "", components };
  if (assembly.separateCabinetEquipmentId === null || safeId(assembly.separateCabinetEquipmentId)) result.assembly.separateCabinetEquipmentId = assembly.separateCabinetEquipmentId;
  if (Array.isArray(assembly.lineJoints)) result.assembly.lineJoints = parseLineJoints(assembly.lineJoints);
  if (typeof assembly.lineDataRevision === "string") result.assembly.lineDataRevision = assembly.lineDataRevision.slice(0, 1000);
  result.assembly.fastenerCatalog = parseFastenerCatalog(assembly.fastenerCatalog);
  const savedFlow = object(assembly.crvFlow);
  const crvFlow: CrvFlowConfirmations = {};
  for (const component of components) {
    if (component.kind !== "pump" || !component.cadSource) continue;
    const choice = object(savedFlow[component.id]);
    if (isCrvInlet(choice.inlet) && choice.sourceHash === component.cadSource.hash) {
      crvFlow[component.id] = { sourceHash: component.cadSource.hash, inlet: choice.inlet };
    }
  }
  if (Object.keys(crvFlow).length) result.assembly.crvFlow = crvFlow;
  const upgraded=upgradeStampedFlanges(removeNonFireReonControls(removeLegacyFireRelayModels(result.assembly, spec), stationType, spec));
  if (rebuildGeometry) result.assembly = rebuildFasteners(followFrameMounts(followTankConnections(followInstrumentAssemblies(upgraded))));
  else if(upgraded!==result.assembly || upgraded.components.some(hasLegacyDrillingBlock)) result.assembly=rebuildFasteners(upgraded);
  if (!result.assembly.components.some(c => c.id === result.selectedId)) result.selectedId = null;
  return result;
}

/** Matches Three.js Euler XYZ: the rightmost Z rotation is applied first. */
export function rotate(point: Vec3, rotation: Vec3): Vec3 {
  const [x, y, z] = rotation.map(v => v * Math.PI / 180), [a, b, c] = point;
  const u = a * Math.cos(z) - b * Math.sin(z), v = a * Math.sin(z) + b * Math.cos(z);
  const w = -u * Math.sin(y) + c * Math.cos(y), t = u * Math.cos(y) + c * Math.sin(y);
  return [t, v * Math.cos(x) - w * Math.sin(x), v * Math.sin(x) + w * Math.cos(x)];
}
export const worldPoint = (c: Component, p: Vec3) => add(c.position, rotate(p, c.rotation));
export function portPoint(assembly: Assembly, ref: PortRef): Vec3 | null {
  const c = assembly.components.find(c => c.id === ref.componentId), port = c?.ports.find(p => p.id === ref.portId);
  return c && port ? worldPoint(c, port.point) : null;
}
export function portAxis(assembly: Assembly, ref: PortRef): Vec3 | null {
  const c = assembly.components.find(c => c.id === ref.componentId), port = c?.ports.find(p => p.id === ref.portId);
  return c && port?.axis ? rotate(port.axis, c.rotation) : null;
}
export function pipePoints(assembly: Assembly, c: Component): Vec3[] {
  if (c.line?.ports && c.kind === "pipe") return c.line.ports.map(id => worldPoint(c, c.ports.find(p => p.id === id)?.point ?? [0, 0, 0]));
  if (c.routing) {
    const a = portPoint(assembly, c.routing.from), b = portPoint(assembly, c.routing.to);
    if (c.routing.automatic && !c.locked && a && b) {
      const lead = Math.min(100, distance(a, b) / 4), axisA = portAxis(assembly, c.routing.from), axisB = portAxis(assembly, c.routing.to);
      const aLead = axisA ? add(a, axisA.map(v => v * lead) as Vec3) : a;
      const bLead = axisB ? add(b, axisB.map(v => v * lead) as Vec3) : b;
      const x = (aLead[0] + bLead[0]) / 2 + c.parameters.routeOffset;
      const points: Vec3[] = [a, aLead, [x, aLead[1], aLead[2]], [x, bLead[1], aLead[2]], [x, bLead[1], bLead[2]], bLead, b];
      return points.filter((p, i) => i === 0 || distance(p, points[i - 1]) > .001);
    }
    return c.routing.points.map(p => worldPoint(c, p));
  }
  return [worldPoint(c, [-c.parameters.length / 2, 0, 0]), worldPoint(c, [c.parameters.length / 2, 0, 0])];
}
export function componentBounds(assembly: Assembly, c: Component): Bounds {
  if (c.kind === "pipe") {
    const points = pipePoints(assembly, c), r = c.parameters.diameter / 2, boxes: Bounds[] = [];
    for (let j = 1; j < points.length; j++) {
      const a = points[j - 1], b = points[j], length = distance(a, b);
      const radial = [0, 1, 2].map(i => r * Math.sqrt(Math.max(0, 1 - ((b[i] - a[i]) / (length || 1)) ** 2)));
      boxes.push([...[0, 1, 2].map(i => Math.min(a[i], b[i]) - radial[i]), ...[0, 1, 2].map(i => Math.max(a[i], b[i]) + radial[i])] as Bounds);
    }
    for (const p of points.slice(1, -1)) boxes.push([p[0] - r, p[1] - r, p[2] - r, p[0] + r, p[1] + r, p[2] + r]);
    if (!boxes.length) return [...points[0], ...points[0]] as Bounds;
    return [...[0, 1, 2].map(i => Math.min(...boxes.map(b => b[i]))), ...[3, 4, 5].map(i => Math.max(...boxes.map(b => b[i])))] as Bounds;
  }
  const p = c.parameters, bounds: Bounds = c.bounds ?? (c.kind === "collector" ? [-p.length / 2, -p.diameter / 2, -p.diameter / 2, p.length / 2, p.diameter / 2, p.diameter / 2] : [-p.length / 2, -p.width / 2, -p.height / 2, p.length / 2, p.width / 2, p.height / 2]);
  const points: Vec3[] = [];
  for (const x of [bounds[0], bounds[3]]) for (const y of [bounds[1], bounds[4]]) for (const z of [bounds[2], bounds[5]]) points.push(worldPoint(c, [x, y, z]));
  return [...[0, 1, 2].map(i => Math.min(...points.map(p => p[i]))), ...[0, 1, 2].map(i => Math.max(...points.map(p => p[i])))] as Bounds;
}
export function assemblyBounds(assembly: Assembly, visibleOnly = false): Bounds | null {
  const bounds = assembly.components.filter(c => !isHardwareRow(c) && c.fastener?.status !== "blocked" && (!visibleOnly || !c.hidden)).map(c => componentBounds(assembly, c));
  return bounds.length ? [...[0, 1, 2].map(i => Math.min(...bounds.map(b => b[i]))), ...[3, 4, 5].map(i => Math.max(...bounds.map(b => b[i])))] as Bounds : null;
}
export const dimensions = (b: Bounds): Vec3 => [b[3] - b[0], b[4] - b[1], b[5] - b[2]];
export const routeLength = (assembly: Assembly, c: Component) => pipePoints(assembly, c).reduce((length, p, i, points) => length + (i ? distance(p, points[i - 1]) : 0), 0);

export type Edit = { id: string; patch: Partial<Pick<Component, "position" | "rotation" | "hidden" | "locked" | "opacity" | "parameters">> };
/** One command is one immutable transaction; locked geometry cannot be changed by any input path. */
export function editComponent(assembly: Assembly, edit: Edit): Assembly {
  const nextAssembly = { ...assembly, components: assembly.components.map(c => {
    if (c.id !== edit.id) return c;
    const { hidden, opacity, locked } = edit.patch;
    let next: Component = { ...c, ...(typeof hidden === "boolean" ? { hidden } : {}), ...(finite(opacity) ? { opacity: Math.min(1, Math.max(.1, opacity)) } : {}) };
    if (!c.locked && !c.fastener) {
      const automatic = c.routing?.automatic;
      if (vec(edit.patch.position) && !automatic) next.position = [...edit.patch.position];
      if (vec(edit.patch.rotation) && !automatic) next.rotation = [...edit.patch.rotation];
      if (edit.patch.parameters && c.kind !== "pump" && c.kind !== "equipment") {
        const params = { ...c.parameters };
        for (const key of [...Object.keys(params), "wallThickness"] as Array<keyof Component["parameters"]>) {
          const value = edit.patch.parameters[key];
          if (finite(value) && Math.abs(value) <= 1e6 && (key === "routeOffset" || value >= (key === "wallThickness" ? .1 : 1))) params[key] = value;
        }
        if (params.wallThickness !== undefined && params.wallThickness * 2 >= params.diameter) return next;
        // Parametric collector branch ports stay attached to the outside of its wall.
        if (c.kind === "collector" && !c.collector) next.ports = c.ports.map(port => ({ ...port, point: [port.point[0], Math.sign(port.point[1]) * params.diameter / 2, port.point[2]] }));
        next.parameters = params;
        if (c.collector?.template.main) {
          const template = structuredClone(c.collector.template), main = template.main!;
          const deltaLength = params.length - main.lengthMm, deltaRadius = (params.diameter - main.outerMm) / 2;
          main.lengthMm = params.length; main.outerMm = params.diameter; main.innerMm = params.diameter - 2 * (params.wallThickness ?? c.parameters.wallThickness!);
          for (const b of template.branches) if (b.role === "instrument" || template.mount.branchLengthReference === "surface-to-pipe-end") b.endMm += deltaRadius;
          for (const port of template.ports) {
            if (port.id.startsWith("network-")) port.point[0] += Math.sign(port.point[0]) * deltaLength / 2;
            else if (port.id.startsWith("instrument")) port.point[2] += deltaRadius;
            else if (template.mount.branchLengthReference === "surface-to-pipe-end") port.point = add(port.point, (port.axis ?? [0,0,0]).map(v => v * deltaRadius) as Vec3);
          }
          for (const p of template.pieces) {
            if (p.id.startsWith("end-")) { p.position[0] += (p.id.startsWith("end-left") ? -1 : 1) * deltaLength / 2; if (deltaRadius) { p.shape = { kind: "marker" }; p.fidelity = "missing"; } }
            else if (p.id.startsWith("branch-") && template.mount.branchLengthReference === "surface-to-pipe-end") {
              const port = template.ports.find(port => p.id === `branch-${port.id}` || p.id.startsWith(`branch-${port.id}-`));
              if (port?.axis) p.position = add(p.position, port.axis.map(v => v * deltaRadius) as Vec3);
            }
            else if (p.id.startsWith("instrument")) p.position[2] += deltaRadius;
          }
          template.issues.push("Размеры коллектора изменены вручную; проверьте соответствие расчёту и концевым деталям.");
          next = applyCollectorTemplate(next, finishCollectorTemplate(template)); next.collector!.manualGeometry = true;
        }
        if (c.collector && JSON.stringify(params) !== JSON.stringify(c.parameters)) next.collector = { ...next.collector!, manualGeometry: true };
        if (c.kind === "pipe" && c.line && c.shape?.kind === "tube" && params.wallThickness) {
          next.shape = { ...c.shape, lengthMm: params.length, outerMm: params.diameter, innerMm: params.diameter - 2 * params.wallThickness };
          next.ports = c.ports.map(p => ({ ...p, point: p.id === "right" ? [params.length, 0, 0] : p.point, boreMm: next.shape!.innerMm }));
          const r = params.diameter / 2;
          next.bounds = [0, -r, -r, params.length, r, r];
          next.line = { ...c.line, manualGeometry: true, length: params.length, issues: [...c.line.issues.filter(i => !i.startsWith("Размеры трубы изменены")), "Размеры трубы изменены вручную; проверьте соответствие спецификации"] };
        }
      }
    }
    if (typeof locked === "boolean") {
      if (locked && !c.locked && c.routing) next = { ...next, position: [0, 0, 0], rotation: [0, 0, 0], routing: { ...c.routing, points: pipePoints(assembly, c) } };
      next.locked = c.fastener ? true : locked;
    }
    return next;
  }) };
  const previous = assembly.components.find(c => c.id === edit.id);
  const editedId = !previous?.locked && (edit.patch.position || edit.patch.rotation) ? edit.id : undefined;
  return rebuildFasteners(followFrameMounts(followTankConnections(followInstrumentAssemblies(followValveControls(nextAssembly, editedId), editedId), editedId), editedId));
}
export function setAutomaticRoute(assembly: Assembly, id: string, automatic: boolean): Assembly {
  return { ...assembly, components: assembly.components.map(c => c.id === id && c.routing && !c.locked ? { ...c, position: [0, 0, 0], rotation: [0, 0, 0], routing: { ...c.routing, automatic, points: pipePoints(assembly, c) } } : c) };
}
export function connectionIssues(assembly: Assembly): Array<{ id: string; message: string }> {
  const issues: Array<{ id: string; message: string }> = [];
  const frame = assembly.components.find(c=>c.id==="frame");
  for (const c of assembly.components) {
    if (c.pumpGeometry) for (const message of c.pumpGeometry.issues) issues.push({ id: c.id, message: `${c.name}: ${message}` });
    const feet = c.kind === "pump" ? c.ports.filter(p=>p.id.startsWith("frame-foot-")) : [];
    if (frame && feet.length) {
      const [, circuit] = c.id.split("-"), index = c.id.split("-").at(-1);
      const owner = `pump-${circuit}-${index}`;
      const normal = rotate([0,1,0],frame.rotation);
      const down = rotate([0,0,-1],c.rotation);
      const group = assembly.components.find(p=>p.id===`frame-hardware-${owner}`)?.frameHardware;
      const lift = group?.supportLift??group?.head??0;
      const holes = feet.map((_,i)=>frame.ports.find(p=>p.id===`${owner}/hole-${i}`||frame.channelFrame&&p.id===`${owner}-hole-${i}`));
      const gap = Math.max(...holes.map((hole,i)=>hole
        ? distance(worldPoint(c,feet[i].point),add(worldPoint(frame,hole.point),normal.map(n=>n*lift) as Vec3)) : 0));
      if (holes.some(hole=>!hole) || gap > .1 || distance(normal,down.map(n=>-n) as Vec3) > .002) {
        issues.push({id:c.id,message:`${c.name}: крепления насоса и рамы не совмещены${gap>.1?` (отклонение ${gap.toFixed(2)} мм)`:""}.`});
      }
    }
    if (c.fastener) for (const message of c.fastener.issues) issues.push({ id: c.id, message: `${c.name}: ${message}` });
    if (c.line) for (const message of c.line.issues) {
      // Hardware rows remain specification data; their old placeholder-rendering
      // warnings are superseded by the actual joint group, not catalogue issues.
      if (isHardwareRow(c) && /^(Нет геометрии выбранной позиции|Положение вспомогательной детали\/крепежа|Количество на ветвь:)/.test(message)) continue;
      issues.push({ id: c.id, message: `${c.name}: ${message}` });
    }
    if (c.orphaned) issues.push({ id: c.id, message: `${c.name}: отсутствует в текущем составе. Сохранена ручная компоновка.` });
    if (c.routing) {
      const a = portPoint(assembly, c.routing.from), b = portPoint(assembly, c.routing.to), points = pipePoints(assembly, c);
      if (!a || !b) issues.push({ id: c.id, message: `${c.name}: точка подключения не найдена.` });
      else if (distance(a, points[0]) > 1 || distance(b, points[points.length - 1]) > 1) issues.push({ id: c.id, message: `${c.name}: соединение нарушено. Зазор ${Math.max(distance(a, points[0]), distance(b, points[points.length - 1])).toFixed(1)} мм.` });
    }
    if (c.kind === "collector") {
      if (c.ports.some(p => !p.id.startsWith("network-") && Math.abs(p.point[0]) > c.parameters.length / 2)) issues.push({ id: c.id, message: `${c.name}: длина не вмещает все отводы.` });
      if (c.collector) for (const message of [...c.collector.template.assumptions, ...c.collector.template.issues, ...resolvedCollectorMetal(c.collector.template).issues]) issues.push({ id: c.id, message: `${c.name}: ${message}` });
      else if (assembly.lineJoints) issues.push({ id: c.id, message: `${c.name}: ${c.sourceNote}` });
    }
  }
  for (const j of assembly.lineJoints ?? []) {
    const a = portPoint(assembly, j.a), b = portPoint(assembly, j.b), axisA = portAxis(assembly, j.a), axisB = portAxis(assembly, j.b);
    const owner = assembly.components.find(c => c.id === j.a.componentId);
    if (!a || !b) issues.push({ id: j.a.componentId, message: `${owner?.name ?? j.id}: точка подключения стыка не найдена.` });
    else {
      const gap = distance(a, b);
      const error = j.axialThreadFit && axisA ? distance(b, subtract(a, axisA.map(n => n * j.overlap) as Vec3)) : Math.abs(gap - j.overlap);
      if (error > .1) issues.push({ id: j.a.componentId, message: `${owner?.name ?? j.id}: соединение нарушено, ${j.axialThreadFit ? `отклонение от осевой посадки ${error.toFixed(2)} мм` : `расстояние между плоскостями ${gap.toFixed(2)} мм`}. Автокомпоновка доступна отдельной командой.` });
      if (axisA && axisB && axisA.reduce((s, n, i) => s + n * axisB[i], 0) > -.999) issues.push({ id: j.a.componentId, message: `${owner?.name ?? j.id}: оси стыка не соосны или направлены неверно.` });
      if (j.provisional) issues.push({ id: j.a.componentId, message: `${owner?.name ?? j.id}: монтажные данные стыка предварительные.` });
      const pa = owner?.ports.find(p => p.id === j.a.portId), pb = assembly.components.find(c => c.id === j.b.componentId)?.ports.find(p => p.id === j.b.portId);
      if (pa?.dn && pb?.dn && pa.dn !== pb.dn) issues.push({ id: j.a.componentId, message: `${owner?.name ?? j.id}: несовместимые DN стыка ${pa.dn}/${pb.dn}.` });
      // A collar's sealing face mates with a flange/gasket; its weld end
      // remains a different connection and must not be treated as a flange.
      const ca = pa?.connection === "collar" && pa.plane === "mating-face" ? "flanged" : pa?.connection;
      const cb = pb?.connection === "collar" && pb.plane === "mating-face" ? "flanged" : pb?.connection;
      if (ca && cb && ca !== cb && ![ca, cb].every(v => v === "weld" || v === "collar")) issues.push({ id: j.a.componentId, message: `${owner?.name ?? j.id}: типы соединения стыка не совпадают (${pa!.connection}/${pb!.connection}).` });
      if (pa?.connection === "threaded" && pb?.connection === "threaded" && (pa.gender && pb.gender && pa.gender === pb.gender || pa.thread && pb.thread && pipeThreadConflict(pa.thread, pb.thread))) issues.push({ id: j.a.componentId, message: `${owner?.name ?? j.id}: резьбы стыка несовместимы.` });
    }
  }
  return issues;
}

function automaticParametersMatch(component:Component):boolean {
  try {
    const baseline=JSON.parse(component.autoPose?.parametersKey??"null") as Record<string,unknown>|null;
    const parameters=component.parameters;
    return !!baseline&&typeof baseline==="object"&&!Array.isArray(baseline)&&Object.keys(baseline).length===Object.keys(parameters).length
      &&Object.entries(parameters).every(([key,value])=>baseline[key]===value);
  }catch{return false;}
}
function base(id: string, name: string, kind: Component["kind"]): Component {
  return { id, name, kind, position: [0, 0, 0], rotation: [0, 0, 0], hidden: false, opacity: 1, locked: false, ports: [], sourceNote: "Параметрическая компоновочная геометрия; монтажные размеры требуют проверки", parameters: { length: 500, width: 300, height: 80, diameter: 60.3, routeOffset: 0 } };
}
const outsideDiameter = (dn: number) => ({ 15: 21.3, 20: 26.9, 25: 33.7, 32: 42.4, 40: 48.3, 50: 60.3, 65: 76.1, 80: 88.9, 100: 114.3, 125: 139.7, 150: 168.3, 200: 219.1, 250: 273, 300: 323.9 }[dn] ?? dn * 1.1);
export function sourceFingerprint(project: ProjectConfig): string {
  const entities = project.entities;
  const frameCalculation = (entities["station-spec"] as SpecEntity)?.frameCalculation;
  const cabinetLayoutRevision = frameCalculation?.layout?.stands?.length ? "bent-cabinet-orientation-v1" : undefined;
  const selected = [(entities["system-input"] as InputEntity | undefined)?.selectedPumpId ?? project.station.selectedPumpId,
    (entities["system-input-2"] as InputEntity | undefined)?.selectedPumpId ?? project.station.secondaryPumpId];
  const pumpIds = new Set([...selected, ...specificationModels(project).filter(item => item.key.startsWith("pump:")).map(item => item.equipmentId)]);
  const prepared = [...pumpIds].flatMap(id => {
    const revision = preparedPumpCadRevision(id ?? undefined);
    const drawing = horizontalPumpDrawing(id ?? undefined);
    return [revision, drawing, pumpFrameFastenerPreview(id ?? undefined), ...(chlftExecution(id ?? undefined) ? [CHLFT_LAYOUT_REVISION, CHLFT_STEP_REVISION] : [])].filter(value => value !== undefined);
  });
  const baseOffsetMm = baseFlangeFaceToPipeEndMm((entities["station-settings"] as SettingsEntity | undefined)?.baseValues?.values);
  const collectorRevision = baseOffsetMm === LEGACY_FLANGE_FACE_TO_PIPE_END_MM
    ? "collector-assembly-v13-tank-midpoint-flange-seating-5mm-insert-sgon60-v4"
    : `collector-assembly-v14-flange-face-to-pipe-end:${baseOffsetMm}`;
  const reonRevision = (entities["station-spec"] as SpecEntity)?.items.some(item =>
    /^(primary|secondary)(SuctionValve|DischargeValve)$/.test(item.option ?? "") &&
    isReonButterfly({ id: item.equipmentId ?? "" })) ? [REON_VALVE_TURN_REVISION] : [];
  return JSON.stringify([frameCalculation, ...(frameCalculation?.estimate ? ["bent-frame-blank-preview-v1"] : []), FRAME_STAND_REVISION, ...(cabinetLayoutRevision ? [cabinetLayoutRevision] : []), FRAME_SUPPORT_REVISION, TANK_LAYOUT_REVISION, FIRE_PUMP_INSTRUMENTS_REVISION, FASTENER_REVISION, INSTRUMENT_MOUNT_REVISION, collectorRevision, "pump-spatial-onis-v3-mbl2026-workbook", "frame-pump-placement-v3-crv-step", END_SUCTION_PORTS_REVISION, VALVE_CONTROL_REVISION, ...reonRevision, COLLECTOR_INSTRUMENT_RULES_REVISION, "check-valve-flow-v1", "discharge-butterfly-roll90-v1", PUMP_LINE_RULES_REVISION, VIBRATION_DIMENSIONS_REVISION, FRAME_RULE_REVISION, project.station, entities["system-input"], entities["system-input-2"], entities["station-dn"], entities["station-settings"], ...["suction", "discharge"].map(side => { const c = (entities["station-collectors"] as CollectorsEntity)?.[side as "suction" | "discharge"]; return [c?.configuration, c?.calculation && [c.calculation.fingerprint, c.calculation.lengthMm, c.calculation.branchLengthsMm, c.calculation.bom.map(r => [r.role, r.componentId, r.quantity])], c?.status]; }), (entities["station-spec"] as SpecEntity)?.items.map(i => [i.equipmentId, i.option, i.quantity, i.name, i.position, i.assemblyRole, i.details, i.description, i.status, i.hydraulicAssembly?.parts.map(p => [p.assemblyRole, p.equipmentId, p.quantity]), ...(i.elevationInsertion ? [i.elevationInsertion.pumpIds, i.elevationInsertion.stubTrimMm, i.elevationInsertion.route, i.elevationInsertion.fittings] : [])]), ...(selected.includes(CDM15_6_ARTICLE_ID) ? ["cdm15-6-reviewed-mounting-v1"] : []), ...prepared]);
}
export function coreBuildAssembly(project: ProjectConfig, pumps: Pump[], profiles: ProfileCatalog, lines?: LineCatalog): Assembly {
  return assembleWithInputs(project,pumps,profiles,lines,projectFrameSelection(project,pumps));
}
type PortValue = ReturnType<typeof resolvePumpPortData>;
type PortInputs = { primaryId?:string; secondaryId?:string; primaryIn:PortValue; primaryOut:PortValue; secondaryIn:PortValue; secondaryOut:PortValue };
export function coreAssembleWithInputs(project:ProjectConfig,pumps:Pump[],profiles:ProfileCatalog,lines:LineCatalog|undefined,frameSelection:ReturnType<typeof projectFrameSelection>,ports?:PortInputs):Assembly {
  return buildStationLayout(placeStationPumps(project,pumps,profiles,lines,frameSelection,ports));
}
export function corePlaceStationPumps(project:ProjectConfig,pumps:Pump[],profiles:ProfileCatalog,lines:LineCatalog|undefined,frameSelection:ReturnType<typeof projectFrameSelection>,ports?:PortInputs){
  const settings = project.entities["station-settings"] as SettingsEntity, dn = project.entities["station-dn"] as DnEntity, collectors = project.entities["station-collectors"] as CollectorsEntity;
  const pumpComponents: Component[] = [];
  const crvFlow: CrvFlowConfirmations = {};
  const confirmedFlow = (project.entities["station-model"] as ModelEntity | undefined)?.editor?.assembly?.crvFlow;
  // Unknown mass retains only the explicitly labelled legacy layout placeholder.
  const savedFrameCalculation = (project.entities["station-spec"] as SpecEntity)?.frameCalculation;
  const frameCalculation = savedFrameCalculation?.issues.some(i=>i.code==="manual-frame") ? undefined : savedFrameCalculation;
  const frameHeight = frameCalculation?.channel?.geometry?.heightMm ?? (frameCalculation?.variant ? 50 : frameSelection.construction?.heightMm ?? 80);
  let y = 0;
  for (const circuit of [1, 2]) {
    if (circuit === 2 && !(settings.stationType === "combined" || settings.stationType === "fire" && settings.jockeyPump)) continue;
    const input = project.entities[circuit === 1 ? "system-input" : "system-input-2"] as InputEntity;
    const pumpId = input.selectedPumpId ?? (circuit === 1 ? project.station.selectedPumpId : project.station.secondaryPumpId);
    const pump = pumps.find(p => p.id === pumpId);
    if (!pump || pumpHasNonRoundFlange(pump) || preparedPumpCadIsNonRoundVariant(pump.id)) continue;
    const count = Math.min(MAX_TOTAL_PUMPS, Math.max(1, Math.floor((input.workingPumpCount ?? 1) + (input.reservePumpCount ?? 0))));
    const placements = frameCalculation?.layout?.pumps ?? [];
    const firstPlacement = placements.find(p=>p.id===`pump-${circuit}-0`&&p.equipmentId===pump.id);
    const { profile, scope } = pumpCadProfile(pump, profiles.profiles[pump.id], readPumpMountingCad(firstPlacement?.cad)?.sourceHash);
    const crv = crvPumpMounting(pump);
    const stationLayout = lines || isCrv(pump) || onisMvCadSource(pump.id) || pump.manufacturer === "CNP" && pump.series === "CDM" && scope === "model_reference";
    const resolveLayout = (inlet?: CrvInlet) => stationLayout ? resolveStationPumpLayout(pump, profile, inlet) : resolvePumpLayout(pump, profile, !scope, inlet);
    const layout = resolveLayout();
    const inlineReview=requiresInlineConnectionReview(pump);
    const bounds = layout.bounds, p = pump.dimensions;
    const collectorPitch = positive(collectors.suction.configuration?.[circuit === 1 ? "primary" : "secondary"]?.spacing, 500);
    const pitch = lines ? collectorPitch : Math.max(collectorPitch, bounds[4] - bounds[1] + pumpSpacingGap(pump.type));
    for (let index = 0; index < count; index++) {
      const c = base(`pump-${circuit}-${pump.id}-${index}`, `${pump.manufacturer} ${pump.model} · ${circuit}.${index + 1}`, "pump");
      const choice = confirmedFlow?.[c.id];
      const confirmed = choice && crv && profile?.meshUrl && choice.sourceHash === crv.hash && choice.sourceHash === profile.sourceHash && isCrvInlet(choice.inlet) ? choice : undefined;
      if (confirmed) crvFlow[c.id] = confirmed;
      const spatial = confirmed ? resolveLayout(confirmed.inlet) : layout;
      c.equipmentId = pump.id; c.sourceKey = pump.id; c.bounds = bounds; c.meshUrl = spatial.info.envelope === "cad" ? profile?.meshUrl : undefined;
      if (profile && spatial.info.envelope === "cad") c.cadSource = { path: profile.source, hash: profile.sourceHash };
      if (spatial.chlftReferenceHash) { c.chlftReferenceHash = spatial.chlftReferenceHash; c.meshUrl = chlftMeshUrl(c.chlftReferenceHash); }
      const mounting = placements.find(p=>p.id===`pump-${circuit}-${index}`&&(!p.equipmentId||p.equipmentId===pump.id));
      const fastening=frameCalculation?.channel?.hardwareGroups?.find(g=>g.owner===`pump-${circuit}-${index}`)?.hardware??frameCalculation?.parts.find(p=>p.id===`frame/pump-${circuit}-bolts`)?.fastening;
      const supportLift=fastening?.supportLift??fastening?.head??0;
      const cadMount = mounting?.equipmentId === pump.id ? readPumpMountingCad(mounting.cad) : undefined;
      const mountMatches = cadMount && c.cadSource?.hash === cadMount.sourceHash;
      const plate=mounting?.equipmentId===pump.id?mounting?.foundationPlate:undefined;
      const plateLift=plate&&(plate.type==="A"||plate.type==="B")&&plate.heightMm===35?plate.heightMm:0;
      // Face midpoint is geometric; PORT_A/B need no guessed flow direction.
      const inlet=spatial.ports.find(p=>p.id==="inlet"||p.id==="port-a"),outlet=spatial.ports.find(p=>p.id==="outlet"||p.id==="port-b");
      const flowDatum=inlet&&outlet?(inlet.point[0]+outlet.point[0])/2:(bounds[0]+bounds[3])/2;
      const inlineFaceDatum = c.cadSource && (profile?.mapping === "inline_drawing_matched_faces"||profile?.mapping==="inline_drawing_reference") && inlet && outlet
        ? (inlet.point[1]+outlet.point[1])/2 : undefined;
      c.position = mounting && mountMatches
        ? [mounting.y - cadMount.anchorMm[0], mounting.x - cadMount.anchorMm[1], frameHeight + supportLift - cadMount.anchorMm[2]]
        : mounting && mounting.datumFromInletMm !== undefined && inlet
        ? [mounting.y - mounting.datumFromInletMm - inlet.point[0], mounting.x - inlet.point[1], frameHeight + supportLift - bounds[2]]
        : mounting && inlineFaceDatum !== undefined
        ? [(mounting.y ?? 0) - flowDatum, mounting.x - inlineFaceDatum, frameHeight + supportLift - bounds[2]]
        // A catalog outline has its own datum, even when the frame was drilled
        // from CAD. Missing flow review must not send that outline to row zero.
        // Legacy saved rows may only contain x; retain their centered flow pose.
        : mounting && (!mounting.cad || !c.cadSource || onisMvCadSource(pump.id)) ? [(pump.type==="vertical_multistage"||frameCalculation?.channel?.geometry?.arrangement==="vertical")&&Number.isFinite(mounting.y) ? mounting.y-flowDatum : frameCalculation?.channel ? mounting.y??0 : (mounting.y??0)-(bounds[0]+bounds[3])/2, mounting.x, frameHeight + supportLift - bounds[2]]
        : [0, y, frameHeight - bounds[2]];
      if (!mounting && c.cadSource && inlet && (isRegisteredEvr(pump.id) || onisMvCadSource(pump.id))) {
        c.position[0] -= inlet.point[0];
        c.position[1] -= inlet.point[1];
      }
      if (crv && inlet && outlet) {
        const anchorY = inlet.point[1];
        if (!mountMatches && !mounting) c.position[1] -= anchorY;
        if (confirmed?.inlet === "port-b") {
          c.position[0] += 2 * flowDatum;
          c.position[1] += 2 * anchorY;
          c.rotation = [0, 0, 180];
        }
      }
      c.position[2]+=plateLift;
      const reviewedFaces=inlineReview&&profile?.mapping==="inline_drawing_matched_faces"&&inlineFaceDatum!==undefined&&inlet?.id==="inlet"&&outlet?.id==="outlet";
      // Normalize the station direction while keeping the face midpoint fixed.
      // A direct audited foot grid keeps its original CAD pose.
      if(reviewedFaces&&inlet.axis?.[0]===1&&!mountMatches){
        c.position[0]+=2*flowDatum;
        c.position[1]+=2*inlineFaceDatum;
        c.rotation=[0,0,180];
      } else if(pump.manufacturer==="ONIS"&&pump.series==="INL"&&inlet?.id==="inlet"&&
        inlet.axis&&inlet.axis[0]>.99999&&!mountMatches){
        if(mounting&&frameCalculation?.channel?.geometry?.arrangement==="vertical"){
          c.position[0]+=2*flowDatum;
          c.position[1]+=2*(inlineFaceDatum??inlet.point[1]);
        }else{
          c.position[0]=inlet.point[0];
          c.position[1]=y+inlet.point[1];
        }
        c.rotation=[0,0,180];
      }
      c.parameters = { ...c.parameters, length: bounds[3] - bounds[0], width: bounds[4] - bounds[1], height: bounds[5] - bounds[2] };
      c.pumpGeometry = structuredClone(spatial.info);
      c.ports = structuredClone(spatial.ports);
      const catalogueChlft = hasChlftDrawing(c);
      if (mountMatches && !c.ports.some(port => port.id === "frame-foot-0")) c.ports.push(...(confirmed?.inlet === "port-b" ? [...cadMount.pointsMm].reverse() : cadMount.pointsMm).map((point, i) => ({
        id: `frame-foot-${i}`, point, axis: [0, 0, -1] as Vec3
      })));
      const measuredCdmPorts: string[] = [];
      const referenceCdm = scope === "model_reference" || profile?.mapping === "reviewed_mounting_reference" || profile?.mapping === "execution_review";
      if (lines || pump.series === "CDM") c.ports = c.ports.map(port => {
        if (port.id !== "inlet" && port.id !== "outlet") return port;
        const channel=circuit===2?"secondary":"primary";
        const metadata = ports && ports[channel==="primary"?"primaryId":"secondaryId"]===pump.id ? ports[(channel+(port.id==="inlet"?"In":"Out")) as "primaryIn"|"primaryOut"|"secondaryIn"|"secondaryOut"] : resolvePumpPortData(dn, { ...input, selectedPumpId: pump.id }, circuit === 2, port.id, pump);
        if (crv) {
          const dnLabel = pump.mounting?.[port.id === "inlet" ? "Размер всасывающего патрубка" : "Размер напорного патрубка"];
          const record=crvConnection(pump.id,pump);
          const markedDn=Array.from(String(dnLabel ?? "").matchAll(/DN\s*(\d+)/gi),m=>Number(m[1]));
          const allowedDn=markedDn.length?markedDn:record?.options??(record?[record.dn]:[]);
          const ratedPn = Number(pump[port.id==="inlet"?"inlet":"outlet"]?.pn_nominal_bar ?? String(pump.mounting?.["Допустимое давление фланцев"] ?? "").match(/PN\s*(\d+)/i)?.[1] ?? record?.pn);
          const branchPn = circuit === 2 ? dn.secondaryPn : dn.pn;
          if (ratedPn > 0 && branchPn && branchPn > ratedPn) {
            c.pumpGeometry!.issues.push(`Давление обвязки PN ${branchPn} превышает допустимое для фланцев насоса PN ${ratedPn}.`);
            return { ...port, pn: ratedPn, provisional: true };
          }
          if (metadata?.dn && port.dn && metadata.dn !== port.dn && !allowedDn.includes(metadata.dn)) {
            c.pumpGeometry!.issues.push(`DN патрубка по заводскому BIM ${port.dn}, по проекту ${metadata.dn}. Проверьте выбор присоединения.`);
            return { ...port, provisional: true };
          }
          if (metadata?.connection && metadata.connection !== "flanged") {
            c.pumpGeometry!.issues.push("Заводская модель CRV имеет фланцевое присоединение. Проверьте выбранный тип соединения.");
            return { ...port, provisional: true };
          }
          return { ...port, dn: metadata?.dn ?? port.dn };
        }
        if (catalogueChlft) {
          if (metadata?.dn != null && metadata.dn !== port.dn || metadata?.connection && metadata.connection !== port.connection) {
            c.pumpGeometry!.issues.push(`Параметры обвязки расходятся с резьбой ${port.thread} на ${port.id === "inlet" ? "входе" : "выходе"} насоса по чертежу CNP. Проверьте переход.`);
          }
          return port;
        }
        if (!metadata) return port;
        if(inlineReview&&reviewedFaces&&
          (metadata.dn!=null&&metadata.dn!==port.dn||metadata.connection!=null&&metadata.connection!==port.connection))
          return {...port,provisional:true,source:`${port.source} Настройки DN или типа подключения расходятся с обмером STEP.`};
        const resolved = { ...port, dn: metadata.dn ?? port.dn, connection: metadata.connection ?? port.connection,
          ...(metadata.connection === "threaded" && metadata.thread ? { thread: metadata.thread } : {}),
          source: [metadata.source, port.source].filter(Boolean).join("; ") };
        if (port.threadDepthMm !== undefined && (metadata.connection !== port.connection || metadata.dn !== port.dn)) {
          delete resolved.threadDepthMm;
          delete resolved.gender;
          delete resolved.plane;
          if (metadata.connection !== "threaded" || !metadata.thread) delete resolved.thread;
        }
        if (confirmedCdmFlangePort(pump, profile, scope, resolved, circuit === 2 ? dn.secondaryPn : dn.pn)) {
          resolved.provisional = false;
          resolved.source += referenceCdm
            ? " Привалочная плоскость и крепёжная сетка компоновочного STEP сверены с монтажными размерами артикула."
            : " Привалочная плоскость, ось сверловки и задние опоры этого патрубка измерены по STEP исполнения.";
          measuredCdmPorts.push(port.id === "inlet" ? "всасывание" : "напор");
        }
        return resolved;
      });
      if (measuredCdmPorts.length === 2) {
        const detail = spatial.note.replace(/Монтажная пригодность модели не подтверждена\.?\s*/u, "");
        c.sourceNote = `${referenceCdm ? "Компоновочный STEP модели " + pump.model : "STEP привязан к исполнению " + (pump.execution ?? pump.model)}. ${detail}`;
      } else {
        c.sourceNote = scope && spatial.info.envelope === "cad" ? `${preparedPumpCadNote(scope)} ${spatial.note}` : spatial.note;
      }
      if (measuredCdmPorts.length) c.sourceNote += referenceCdm ? ` Посадка патрубков сверена по STEP и чертежу: ${measuredCdmPorts.join(", ")}.` : ` По STEP исполнения подтверждены монтажные базы патрубков: ${measuredCdmPorts.join(", ")}.`;
      if(inlineReview){
        const confirmed=reviewedFaces&&c.ports.filter(p=>p.id==="inlet"||p.id==="outlet").every(p=>p.provisional===false);
        c.inlineConnectionStatus=confirmed&&(!mountMatches||inlet.axis?.[0]===-1)?"reviewed":"pending";
        if(c.inlineConnectionStatus==="pending")c.sourceNote+=" Автоматическая обвязка требует подтверждённых ролей, PN, сверловки и совместимой ориентации в сборке.";
      }
      if(plateLift)c.sourceNote+=` Компоновка с отдельно заказываемой плитой ${plate!.type}, высота ${plateLift} мм. Требуется подтвердить поставку и крепёж.`;
      c.autoPose = { position: [...c.position], rotation: [...c.rotation] };
      if (mounting?.cad && !mountMatches) c.sourceNote += " Для этой CAD-модели нет подтверждённой привязки к монтажным отверстиям рамы.";
      if (profile) {
        const mismatches = (["length", "width", "height"] as const).flatMap((key, index) => {
          const catalogSize = p?.[`overall_${key}`], actualSize = c.parameters[key];
          return finite(catalogSize) && catalogSize > 0 && Math.abs(catalogSize - actualSize) > 1 ? [`${["длина", "ширина", "высота"][index]} STEP ${actualSize.toFixed(1)} мм / каталог ${catalogSize} мм`] : [];
        });
        if (mismatches.length) c.sourceNote += `. Расхождение габаритов требует проверки: ${mismatches.join("; ")}`;
      }
      pumpComponents.push(c); y += pitch;
    }
  }
  return {project,pumps,profiles,lines,frameSelection,frameHeight,pumpComponents,y,crvFlow};
}
export function coreBuildStationLayout(batch:ReturnType<typeof corePlaceStationPumps> & { measureBranches?: boolean }):Assembly {
  const {project,pumps,profiles,lines,frameSelection,frameHeight,pumpComponents,y,crvFlow}=batch;
  const dn=project.entities["station-dn"] as DnEntity,collectors=project.entities["station-collectors"] as CollectorsEntity;
  const settings = project.entities["station-settings"] as SettingsEntity | undefined;
  const baseOffsetMm = baseFlangeFaceToPipeEndMm(settings?.baseValues?.values);
  const components=[...pumpComponents];
  const assembly: Assembly = { version: 1, sourceFingerprint: sourceFingerprint(project), components, ...(Object.keys(crvFlow).length ? {crvFlow} : {}) };
  if (settings?.cabinetSeparate === true) {
    assembly.separateCabinetEquipmentId = (project.entities["station-spec"] as SpecEntity)?.items.find(i => i.option === "controlCabinet")?.equipmentId ?? null;
  }
  if (!pumpComponents.length) return addValveControls(withSpecificationModels(assembly, project, pumps, profiles, lines), project);
  const midY = (pumpComponents[0].position[1] + pumpComponents[pumpComponents.length - 1].position[1]) / 2, spanY = y;
  const maxX = Math.max(...pumpComponents.map(c => c.position[0] + (c.rotation[2]===180 ? -c.bounds![0] : c.bounds![3])));
  const frame = base("frame", frameSelection.construction?.label ?? "Рама установки — уточнить массу насоса", "frame");
  frame.parameters = { ...frame.parameters, length: maxX + 1100, width: spanY + 150, height: frameHeight };
  frame.position = [maxX / 2, midY, frameHeight / 2];
  frame.autoPose = { position: [...frame.position], rotation: [...frame.rotation], parametersKey: JSON.stringify(frame.parameters) };
  frame.sourceNote = frameSelection.construction
    ? `${frameSelection.construction.label}; высота ${frameHeight} мм по массе одного насоса ${frameSelection.massKg} кг. Показана условная компоновочная геометрия; длина, ширина, сечение и отверстия требуют уточнения.`
    : `${frameSelection.reasons.join(" ")} Условная высота 80 мм сохранена только для компоновки; конструкция рамы не выбрана.`;
  const calculatedFrame = (project.entities["station-spec"] as SpecEntity)?.frameCalculation;
  const variant = calculatedFrame?.variant;
  const automaticFrame = calculatedFrame && !calculatedFrame.issues.some(i=>i.code==="manual-frame");
  const layoutLength = calculatedFrame?.layout?.lengthMm;
  const estimate = calculatedFrame?.estimate;
  const estimatedBlank = !layoutLength && estimate && estimate.lengthMm === variant?.lengthMm;
  if(calculatedFrame?.channel?.geometry&&automaticFrame){
    const color=(project.entities["station-settings"] as SettingsEntity).stationType==="utility"?"blue":"red";
    applyChannelFrame(frame,calculatedFrame.channel.geometry,color,calculatedFrame.issues.map(i=>i.message).join("; "));
  } else if(variant?.cad && variant.hash && variant.stl && variant.boundsMm?.length === 6 && automaticFrame && (layoutLength || estimatedBlank)){
    frame.name = `Рама гнутая 410×${variant.lengthMm}×${variant.thicknessMm}`;
    frame.equipmentId = variant.id; frame.sourceKey = variant.id;
    frame.cadSource = {path:variant.cad,hash:variant.hash}; frame.meshUrl = variant.stl;
    frame.bounds = variant.boundsMm as Bounds; frame.frameColor = variant.color;
    frame.rotation = [90,0,0]; frame.position = [0,variant.lengthMm/2,50-variant.boundsMm[4]];
    if (estimatedBlank) {
      const minX = Math.min(...pumpComponents.map(c => c.position[0] + (c.rotation[2]===180 ? -c.bounds![3] : c.bounds![0])));
      frame.position = [(minX + maxX) / 2, midY, frame.position[2]];
    }
    frame.parameters = {...frame.parameters,length:variant.boundsMm[3]-variant.boundsMm[0],width:variant.lengthMm,height:50};
    frame.sourceNote = [estimatedBlank ? "Каталожная заготовка SOLIDWORKS для предварительной компоновки. " + estimate.note
      : "Каталожная заготовка SOLIDWORKS. Отверстия конкретной компоновки хранятся в расчёте рамы отдельно.",
      ...calculatedFrame.issues.map(i=>i.message)].join(" ");
    frame.autoPose = {position:[...frame.position],rotation:[...frame.rotation],parametersKey:JSON.stringify(frame.parameters)};
  } else if(calculatedFrame) {
    frame.sourceNote = "Рама по новому алгоритму не определена. Показан только условный габарит. " + calculatedFrame.issues.map(i=>i.message).join("; ");
  }
  components.unshift(frame);
  for (const type of ["suction", "discharge"] as const) {
    const discharge = type === "discharge", state = collectors[type];
    const bottomBranches = discharge && pumpComponents.every(p => {
      const axis = p.ports.find(port => port.id === "outlet")?.axis;
      return axis && distance(rotate(axis, p.rotation), [0, 0, 1]) < 1e-6;
    });
    const nominal = state.configuration?.dn ?? (discharge ? dn.dischargeCollectorDn : dn.suctionCollectorDn) ?? 65;
    const collector = base(`collector-${type}`, `${discharge ? "Напорный" : "Всасывающий"} коллектор DN${nominal}`, "collector");
    collector.parameters = { ...collector.parameters, length: state.status === "complete" ? positive(state.calculation?.lengthMm, spanY + 50) : spanY + 50, diameter: outsideDiameter(nominal) };
    if (lines) {
      const selectedPipe = state.calculation?.bom.find(r => r.role === "collector-pipe")?.componentId;
      const pipeData = selectedPipe ? lines.items[selectedPipe] : undefined;
      if (pipeData?.kind === "pipe" && pipeData.outerDiameter && pipeData.wall) {
        collector.parameters.diameter = pipeData.outerDiameter; collector.parameters.wallThickness = pipeData.wall;
        if (state.calculation?.lengthMm) collector.parameters.length = state.calculation.lengthMm;
        collector.sourceNote = `Труба коллектора: ${pipeData.source}. Отводы и их монтажные плоскости показаны предварительно; полная геометрия врезок не подтверждена.`;
      } else collector.sourceNote = "Коллектор показан предварительным контуром: нет подтверждённых размеров выбранной трубы/стенки. Рассчитайте коллектор и обновите размеры из базы.";
    }
    collector.position = [discharge ? maxX + 350 : -350, midY, pumpComponents[0].position[2]]; collector.rotation = [0, 0, 90];
    collector.autoPose = { position: [...collector.position], rotation: [...collector.rotation], parametersKey: JSON.stringify(collector.parameters) };
    collector.ports = pumpComponents.map(c => ({ id: c.id, point: [c.position[1] - midY, (discharge ? 1 : -1) * collector.parameters.diameter / 2, 0], axis: [0, discharge ? 1 : -1, 0], provisional: true }));
    const savedMount = (project.entities["station-model"] as ModelEntity)?.editor?.assembly?.components.find(c => c.id === collector.id)?.collector?.template.mount;
    const mount = savedMount ? resolveCollectorMount(savedMount, baseOffsetMm) : defaultCollectorMount(baseOffsetMm);
    const resolvedCollector = lines ? applyCollectorTemplate(collector, buildCollectorTemplate(state, lines, pumpComponents.map(p => ({ id: p.id, circuit: p.id.startsWith("pump-2-") ? 2 : 1, x: p.position[1] - midY })), type, mount, bottomBranches ? "bottom" : "side")) : collector;
    components.push(resolvedCollector);
    for (const c of pumpComponents) {
      const portId = discharge ? "outlet" : "inlet";
      // PORT_A/PORT_B models awaiting direction review are visible, but not assigned flow roles.
      if (!c.ports.some(p => p.id === portId)) continue;
      const pipe = base(`pipe-${type}-${c.id}`, `${discharge ? "Напорная" : "Всасывающая"} труба · ${c.name}`, "pipe");
      const secondary = c.id.startsWith("pump-2-");
      const branch = state.configuration?.[secondary ? "secondary" : "primary"];
      const branchDn = (discharge ? (secondary ? dn.secondaryDischargeValveDn : dn.dischargeValveDn) : (secondary ? dn.secondarySuctionValveDn : dn.suctionValveDn)) ?? branch?.dn ?? catalogPumpPort(c.equipmentId, portId, pumps.find(p=>p.id===c.equipmentId))?.dn;
      pipe.parameters.diameter = outsideDiameter(branchDn ?? 50);
      if (!branchDn) pipe.sourceNote += ". DN не задан; для компоновки предварительно принят DN50";
      pipe.routing = { from: { componentId: c.id, portId }, to: { componentId: collector.id, portId: c.id }, automatic: true, points: [] };
      components.push(pipe);
    }
  }
  for (const c of components) if (c.routing) c.routing.points = pipePoints(assembly, c);
  const complete = withSpecificationModels(assembly, project, pumps, profiles, lines);
  const uprightButterfly = new Map(pumps.filter(p =>
    verticalFramePump({ type: p.type, orientation: pumpFrameOrientation(p) })
  ).map(p => [p.id, p.type === "vertical_multistage" ? "both" : "discharge"] as const));
  const withLines = lines ? addLineAssemblies(complete, project, profiles, lines, uprightButterfly) : complete;
  if (batch.measureBranches) return withLines;
  const primaryId = pumpComponents.find(c => c.id.startsWith("pump-1-"))?.equipmentId;
  const primary = pumps.find(p => p.id === primaryId);
  const primaryType = primary?.type;
  const turnCabinet = primaryType === "horizontal_multistage" || primaryType === "end_suction";
  const verticalDischarge = verticalFramePump({type:primaryType,orientation:pumpFrameOrientation(primary)});
  const instruments = addInstrumentAssemblies(addValveControls(withLines, project), project, verticalDischarge);
  const attached = addFrameSupports(addChannelCabinet(addFrameStands({ ...addTankConnections(instruments, project), fastenerCatalog: lines?.fasteners },project,turnCabinet),project),project);
  return rebuildFasteners(addUnplacedCabinet(attached, project));
}

function addUnplacedCabinet(assembly: Assembly, project: ProjectConfig): Assembly {
  const items = (project.entities["station-spec"] as SpecEntity).items;
  if ((project.entities["station-settings"] as SettingsEntity)?.cabinetSeparate === true) return removeSeparateCabinet(assembly, true, items);
  const row = items.find(item => item.option === "controlCabinet" && item.quantity > 0);
  const size = readCabinetDimensions(row?.cabinetDimensions);
  if (!row || !size || assembly.components.some(c => c.frameMount?.role === "cabinet")) return assembly;
  const { native, bounds, heightMm, depthMm } = cabinetBodyForWidth(size.widthMm, size.heightMm, size.depthMm);
  const extents = assemblyBounds(assembly);
  if (!extents) return assembly;
  const c = base("frame-cabinet", row.name, "equipment");
  c.equipmentId = row.equipmentId;
  c.bounds = bounds;
  c.parameters = { ...c.parameters, length: size.widthMm, width: heightMm, height: depthMm };
  c.rotation = [90, 90, 0];
  c.position = [extents[3] + 300, (extents[1] + extents[4]) / 2, heightMm / 2];
  c.autoPose = { position: [...c.position], rotation: [...c.rotation], parametersKey: JSON.stringify(c.parameters) };
  c.sourceNote = `Корпус ШУ ${heightMm}×${size.widthMm} мм (В×Ш). Требуется размещение в проекте.`;
  if (native) {
    c.meshUrl = native.meshUrl;
    c.cadSource = { path: native.source, hash: native.sourceHash };
  } else {
    c.sourceKey = "cabinet-envelope";
    c.opacity = .55;
    c.sourceNote += " Габаритное представление корпуса." + (size.depthMm ? " Глубина по каталогу ШУ." : " Глубина по типовому корпусу.");
  }
  return { ...assembly, components: [...assembly.components, c] };
}

/** Older projects could save a complete station before the cabinet size was available. */
export function recoverMissingCabinet(saved: Assembly, generated: Assembly, project: ProjectConfig): Assembly {
  const items = (project.entities["station-spec"] as SpecEntity | undefined)?.items;
  if ((project.entities["station-settings"] as SettingsEntity)?.cabinetSeparate === true) return removeSeparateCabinet(saved, true, items);
  const cabinet = generated.components.find(c => c.id === "frame-cabinet");
  const selected = items?.find(r => r.option === "controlCabinet" && r.quantity > 0);
  const calculation=(project.entities["station-spec"] as SpecEntity | undefined)?.frameCalculation;
  const size=readCabinetDimensions(selected?.cabinetDimensions)??calculation?.layout?.cabinetMount?.cabinetSize??calculation?.channel?.geometry?.cabinet?.data.cabinetMount?.cabinetSize;
  if (!cabinet || !size || cabinet.equipmentId !== selected?.equipmentId) return saved;
  const frame = saved.components.find(c => c.id === "frame" && c.kind === "frame");
  const automatic = (c: Component) => !c.locked && !!c.autoPose && automaticParametersMatch(c) &&
    distance(c.position, c.autoPose.position) <= 1e-6 && distance(c.rotation, c.autoPose.rotation) <= 1e-6;
  const mountable = !!cabinet.frameMount && !!frame && automatic(frame);
  // A former release automatically parked a separate cabinet beside the frame.
  // Reuse that unedited cabinet when the project switches back to frame mounting.
  const parked = saved.components.find(c => c.id === cabinet.id && !c.frameMount && c.equipmentId === cabinet.equipmentId &&
    c.sourceKey !== "manual" && !c.hidden && automatic(c));
  const remount = parked && mountable && hadSeparateCabinet(saved, frame) ? parked : undefined;
  const oldCabinet=saved.components.find(c=>c.id===cabinet.id&&c.equipmentId===selected?.equipmentId);
  const missingRivetSeats=generated.components.some(c=>c.frameProfile?.roundHoles?.length&&
    !saved.components.find(old=>old.id===c.id)?.frameProfile?.roundHoles?.length);
  const bodyFastener=(c:Component)=>c.id.startsWith("frame-hardware-cabinet-")&&c.frameHardware?.diameter===6;
  const kit=(a:Assembly)=>a.components.filter(bodyFastener).map(c=>{
    const h=c.frameHardware!;
    return [c.id,h.joint??"rivet",h.hole,h.head,h.headDiameter,h.tail,h.sheet,h.clamp,h.length,h.washer,h.washerOuterMm,h.nut,
      h.parts?.bolt?.id,h.parts?.rivet?.id,h.parts?.nut?.id,h.parts?.washer?.id].join("|");
  }).sort().join("\n");
  const changedFasteners=kit(saved)!==kit(generated);
  const smartRetrofit=mountable&&oldCabinet?.frameMount&&!oldCabinet.frameMount.manual&&!oldCabinet.locked&&
    generated.components.some(c=>c.frameMount?.role==="stand-left"&&c.equipmentId?.startsWith("frame-hardware-stand-smart-")&&
      (missingRivetSeats||changedFasteners||!saved.components.some(old=>old.id===c.id&&old.cadSource?.hash===c.cadSource?.hash&&old.frameMount?.revision===c.frameMount?.revision)))&&
    !saved.components.some(c=>c.frameMount&&(c.frameMount.manual||c.locked)&&(["stand-left","stand-right","profile-upper","profile-lower"].includes(c.frameMount.role)||bodyFastener(c)));
  if (saved.components.some(c => c !== remount && !(smartRetrofit && c===oldCabinet) && (c.id === cabinet.id || c.frameMount?.role === "cabinet" ||
      cabinet.equipmentId && c.equipmentId === cabinet.equipmentId ||
      c.sourceKey === "manual" && cabinet.cadSource?.hash && c.cadSource?.hash === cabinet.cadSource.hash))) return saved;
  const oldPumps = saved.components.filter(c => c.kind === "pump" && !c.orphaned);
  const newPumps = generated.components.filter(c => c.kind === "pump" && !c.orphaned);
  if (!newPumps.length || oldPumps.length !== newPumps.length ||
      !newPumps.every(p => oldPumps.some(old => old.id === p.id && old.equipmentId === p.equipmentId))) return saved;

  if (!mountable) return addUnplacedCabinet(saved, project);
  // The recalculated frame can change mounting holes and pump spacing. Reuse
  // the normal merge so its connected parts follow and manual poses survive.
  return mergeAssembly(saved, generated);
}

/** Additional purchased equipment waits beside the installation for manual placement.
 * Port metadata is retained; guessing automatic valve mounting would be unsafe. */
function withSpecificationModels(assembly: Assembly, project: ProjectConfig, pumps: Pump[], profiles: ProfileCatalog, lines?: LineCatalog): Assembly {
  const components = [...assembly.components], represented = new Map<string, number>();
  for (const c of components) if (c.kind === "pump") represented.set(`pump:${c.equipmentId}`, (represented.get(`pump:${c.equipmentId}`) ?? 0) + 1);
  let slot = 0;
  for (const item of specificationModels(project)) {
    const isPump = item.key.startsWith("pump:");
    let profile = profiles.equipment?.[item.key] ?? (isPump ? profiles.profiles[item.equipmentId] : undefined);
    const pump = isPump ? pumps.find(p => p.id === item.equipmentId) : undefined;
    if (isPump && (preparedPumpCadIsNonRoundVariant(item.equipmentId) || pump && pumpHasNonRoundFlange(pump))) continue;
    const pumpCad = pump ? pumpCadProfile(pump, profile) : undefined;
    if (pumpCad) profile = pumpCad.profile;
    const row = (project.entities["station-spec"] as SpecEntity).items.find(r => r.position === item.position && r.equipmentId === item.equipmentId);
    if (row?.option === "controlCabinet" && readCabinetDimensions(row.cabinetDimensions)) continue;
    if ((project.entities["station-spec"] as SpecEntity).frameCalculation && /^frame\/stand-(left|right)$/.test(row?.assemblyRole ?? "")) continue;
    // Nested separating assemblies still have one physical valve per unit.
    // Resolve the selected drive, including DN150, before generic profile staging.
    const separator = row?.hydraulicAssembly?.requirement.kind === "isolating-valve";
    const drive = separator || /рукоятк/i.test(row?.details ?? "") ? "handle" : /редуктор/i.test(row?.details ?? "") ? "gear" : "none";
    const pn = separator ? row?.hydraulicAssembly?.requirement.pn : row?.selectedPn ?? Number(row?.details.match(/PN(\d+)/)?.[1]);
    const valve = pn && pn <= 16 ? lines?.items[item.equipmentId]?.valveModels?.find(v => v.drive === drive && (v.series === "017W" || v.series === "RSV811")) : undefined;
    const reon = valve?.series === "RSV811";
    if (valve?.shape.kind === "mesh" && valve.shape.meshBounds && valve.shape.modelHash && valve.shape.meshUrl) profile = {
      source: valve.cadSource?.path ?? valve.source, sourceHash: valve.shape.modelHash, bounds: valve.shape.meshBounds, meshUrl: valve.shape.meshUrl, ports: [],
      mapping: "series_geometry_review", warnings: [reon ? `${valve.source}. Исполнение материала и PN сверяется с паспортом` : "Геометрия серии Dendor 017W; исполнение материала и PN сверяется с паспортом"],
    };
    const drawing = pump && chlftExecution(pump.id) ? resolveStationPumpLayout(pump, profile) : undefined;
    const chlft = drawing?.ports.some(port => port.id === "frame-foot-0" && port.boreMm) ? drawing : undefined;
    if (isPump && chlftExecution(item.equipmentId) && !chlft) continue;
    const cad = chlft && chlft.info.envelope !== "cad" ? undefined : profile;
    const bounds = chlft?.bounds ?? cad?.bounds;
    if (!bounds || !chlft && !cad?.meshUrl) continue;
    const count = Math.min(500, Math.floor(item.quantity)), skip = Math.min(represented.get(item.key) ?? 0, count);
    represented.set(item.key, Math.max(0, (represented.get(item.key) ?? 0) - skip));
    for (let i = skip; i < count && components.length < 500; i++) {
      const c = base(`spec-${item.position}-${item.key}-${i}`, `${item.name} · ${item.position}.${i + 1}`, "equipment");
      if (components.some(existing => existing.id === c.id)) continue;
      c.equipmentId = item.equipmentId; c.sourceKey = item.key; c.bounds = bounds; c.meshUrl = cad?.meshUrl;
      if (cad) c.cadSource = { path: cad.source, hash: cad.sourceHash };
      if (chlft?.chlftReferenceHash) { c.chlftReferenceHash = chlft.chlftReferenceHash; c.meshUrl = chlftMeshUrl(c.chlftReferenceHash); }
      c.ports = chlft?.ports ?? cad?.ports ?? [];
      if (reon && valve?.shape.kind === "mesh") {
        c.shape = valve.shape; c.meshUrl = undefined;
        c.bounds = componentBounds(assembly, { ...c, position: valve.shape.modelPosition ?? [0, 0, 0], rotation: valve.shape.modelRotation ?? [0, 0, 0] });
        c.ports = [
          { id: "inlet", point: [0, 0, 0], axis: [-1, 0, 0], connection: "flanged", dn: lines?.items[item.equipmentId]?.dn, pn },
          { id: "outlet", point: [valve.length, 0, 0], axis: [1, 0, 0], connection: "flanged", dn: lines?.items[item.equipmentId]?.dn, pn },
        ];
      }
      c.parameters = { ...c.parameters, length: c.bounds[3] - c.bounds[0], width: c.bounds[4] - c.bounds[1], height: c.bounds[5] - c.bounds[2] };
      c.position = [2000 + (slot % 5) * Math.max(500, c.parameters.length + 100), Math.floor(slot / 5) * Math.max(500, c.parameters.width + 100), -c.bounds[2]];
      const source = chlft?.note ?? [pumpCad?.scope ? preparedPumpCadNote(pumpCad.scope) : "Геометрия STEP.", cad?.warnings.join(". ")].join(" ");
      c.sourceNote = `${source}. Требуется ручное размещение; автоматическое подключение этого оборудования не поддерживается`;
      components.push(c); slot++;
    }
  }
  return { ...assembly, components };
}

export function combineProfiles(current: ProfileCatalog, next: ProfileCatalog): ProfileCatalog {
  // Restoring an old conversion job must not undo a reviewed CAD correction.
  const supersedes = (reviewed: PumpProfile | undefined, incoming: PumpProfile) => reviewed?.flowReview?.status === "confirmed_corrected" && reviewed.flowReview.previousNormalizedHash === incoming.sourceHash;
  const profiles = { ...current.profiles };
  for (const [id, incoming] of Object.entries(next.profiles)) if (!supersedes(profiles[id], incoming)) profiles[id] = incoming;
  const equipment = { ...current.equipment };
  for (const [key, incoming] of Object.entries({ ...current.equipment, ...next.equipment })) {
    const reviewed = key.startsWith("pump:") ? profiles[key.slice(5)] : equipment[key];
    equipment[key] = supersedes(reviewed, incoming) ? reviewed! : incoming;
  }
  return { version: 1, profiles, equipment };
}

/** Retain routed port IDs and the inlet frame of older, unnormalized valve CAD. */
function refreshedReonValve(saved: Component, fresh: Component): Partial<Component> {
  if (saved.line || saved.sourceKey === "manual" || saved.equipmentId !== fresh.equipmentId ||
    !isReonButterfly({ id: fresh.equipmentId ?? "" }) || fresh.shape?.kind !== "mesh") return {};
  const inlet = saved.ports.find(port => port.id === "inlet" || port.id === "left");
  const outlet = saved.ports.find(port => port.id === "outlet" || port.id === "right");
  const geometry: Partial<Component> = {
    shape: fresh.shape,
    parameters: { ...saved.parameters, length: fresh.parameters.length, width: fresh.parameters.width, height: fresh.parameters.height },
    ports: fresh.ports.map((port, index) => ({ ...port, id: (index === 0 ? inlet : outlet)?.id ?? port.id })),
  };
  if (saved.shape || !saved.meshUrl || !/(?:^|[\\/])RSV811-DN\d+\.st(?:ep|p)$/i.test(saved.cadSource?.path ?? "") ||
    !inlet || !outlet || distance(inlet.point, outlet.point) < 1e-6) return geometry;
  const rotation = mountingRotation([1, 0, 0], rotate(subtract(outlet.point, inlet.point), saved.rotation),
    [0, 0, 1], rotate(inlet.up ?? [0, 0, 1], saved.rotation));
  return { ...geometry, rotation, position: subtract(worldPoint(saved, inlet.point), rotate(fresh.ports[0].point, rotation)) };
}

function needsReonValveTurn(saved: Component, fresh: Component): boolean {
  return saved.equipmentId === fresh.equipmentId && !!saved.line &&
    !saved.line.geometryRevision.includes(REON_VALVE_TURN_REVISION) &&
    fresh.line?.geometryRevision.includes(REON_VALVE_TURN_REVISION) === true;
}

/** Resource refresh is not an edit command. Apply it to history snapshots as well
 * so Undo/Redo never rolls back a successfully prepared browser resource. */
export function refreshModelAssets(current: Assembly, project: ProjectConfig, pumps: Pump[], prepared: ProfileCatalog, lines?: LineCatalog): Assembly {
  const rows = (project.entities["station-spec"] as SpecEntity)?.items;
  const settings = project.entities["station-settings"] as SettingsEntity;
  current = removeNonFireReonControls(current, settings?.stationType, rows);
  current = removeSeparateCabinet(removeLegacyFireRelayModels(current, rows), settings?.cabinetSeparate === true, rows);
  const generated = buildAssembly(project, pumps, prepared, lines);
  current = recoverVerticalPumpModels(current, generated);
  if (lines || !current.lineJoints) current = recoverChlftDrawing(current, generated);
  const controlled = new Set(generated.components.flatMap(c => c.valveControl ? [c.valveControl.parentId] : []));
  const frame = (project.entities["station-spec"] as SpecEntity)?.frameCalculation;
  const mountedPumpIds = new Set(frame?.issues.some(i=>i.code==="manual-frame") ? [] : frame?.layout?.pumps.flatMap(p=>{
    const match = /^pump-([12])-(\d+)$/.exec(p.id);
    return match ? [`pump-${match[1]}-${p.equipmentId}-${match[2]}`] : [];
  }));
  const framePump = (c: Component) => c.kind === "pump" && (mountedPumpIds.has(c.id) || c.ports.some(p=>p.id.startsWith("frame-foot-")));
  const supported = generated.components.filter(c => c.channelFrame || c.frameMount || c.frameDrilling || framePump(c) ||
    (c.meshUrl || c.shape?.kind === "mesh" || c.tankMount) && (c.tankMount || c.instrumentMount || c.valveControl || controlled.has(c.id) || (c.kind === "pump" ? prepared.profiles[c.equipmentId ?? ""] : prepared.equipment?.[c.sourceKey ?? ""])));
  const next = current.components.map(c => {
    const fresh = supported.find(candidate => candidate.id === c.id);
    if (!fresh || c.line?.manualGeometry) return c;
    if(fresh.kind==="frame"&&(fresh.frameDrilling||fresh.channelFrame)){
      const automatic=c.autoPose&&!c.locked&&JSON.stringify([c.position,c.rotation])===JSON.stringify([c.autoPose.position,c.autoPose.rotation])&&automaticParametersMatch(c);
      return automatic?{...fresh,hidden:c.hidden,locked:c.locked,opacity:c.opacity,...(fresh.channelFrame?{channelFrameAssembly:parseChannelFrameAssembly(c.channelFrameAssembly,fresh.channelFrame)}:{})}:c;
    }
    if(framePump(fresh)){
      const automatic=c.autoPose&&!c.locked&&distance(c.position,c.autoPose.position)<1e-6&&distance(c.rotation,c.autoPose.rotation)<1e-6;
      return {...fresh,...(!automatic?{position:c.position,rotation:c.rotation}:{}),hidden:c.hidden,locked:c.locked,opacity:c.opacity};
    }
    if (fresh.frameMount) return {...fresh,hidden:c.hidden,locked:c.locked,opacity:c.opacity,frameMount:retainedFrameMount(c,fresh)};
    if (fresh.valveControl) return { ...fresh, hidden: c.hidden, locked: c.locked, opacity: c.opacity, valveControl: c.valveControl?.manual && c.valveControl.revision === fresh.valveControl.revision ? c.valveControl : fresh.valveControl };
    if (fresh.instrumentMount) return { ...fresh, hidden: c.hidden, locked: c.locked, opacity: c.opacity, instrumentMount: retainedInstrumentMount(c.instrumentMount, fresh.instrumentMount) };
    if (fresh.tankMount) return {...fresh,hidden:c.hidden,locked:c.locked,opacity:c.opacity,tankMount:retainedTankMount(c.tankMount,fresh.tankMount)};
    // An asset refresh keeps the pose, so the matching valve port order stays until the assembly is rebuilt.
    const pendingValveTurn = needsReonValveTurn(c, fresh);
    const ports = pendingValveTurn ? swapValveMountingPorts(fresh.ports[0], fresh.ports[1]) : fresh.ports;
    const line = c.line && fresh.line ? { ...fresh.line, baseline: c.line.baseline } : undefined;
    if (pendingValveTurn && line) line.geometryRevision = line.geometryRevision.replace(REON_VALVE_TURN_REVISION, "");
    return { ...c, bounds: fresh.bounds, meshUrl: fresh.meshUrl, ports, cadSource: fresh.cadSource,
      ...(isChlftComponent(fresh) ? { chlftReferenceHash: fresh.chlftReferenceHash } : {}), ...(c.frameDrilling||fresh.frameDrilling?{frameDrilling:fresh.frameDrilling}:{}),
      ...(c.pumpGeometry||fresh.pumpGeometry?{pumpGeometry:fresh.pumpGeometry}:{}),
      parameters: fresh.parameters,
      ...(line ? { shape: fresh.shape, line } : {}),
      ...refreshedReonValve(c, fresh),
      sourceNote: fresh.sourceNote + (/Расхождение габаритов/.test(c.sourceNote) && !/Расхождение габаритов/.test(fresh.sourceNote) ? `. ${c.sourceNote}` : "") };
  });
  for (const c of supported) if (!next.some(old => old.id === c.id) && next.length < 500) next.push(c);
  // Replace legacy grouped control markers only when their mounted instances exist.
  const replaced = (c: Component) => c.frameMount&&!generated.components.some(n=>n.id===c.id) || !c.frameMount && c.id.startsWith("spec-") && next.some(n=>n.frameMount&&n.equipmentId&&n.equipmentId===c.equipmentId) || !c.tankMount && next.some(n => n.tankMount && n.equipmentId === c.equipmentId && c.id.startsWith(`spec-${n.tankMount.specPosition}-equipment:`)) || !c.instrumentMount && next.some(n => n.instrumentMount && n.equipmentId === c.equipmentId && c.id.startsWith(`spec-${n.instrumentMount.specPosition}-equipment:`)) || !c.valveControl && next.some(n => n.valveControl && n.line &&
    (/limit-switches-(bracket|switch|kit)$/.test(c.line?.role ?? "") && n.line.pumpId === c.line?.pumpId && n.line.side === c.line?.side && n.line.role === c.line?.role
      || c.id.startsWith(`spec-${n.line.specPosition}-equipment:${n.equipmentId}-`)));
  return rebuildFasteners(followFrameMounts(followTankConnections(followInstrumentAssemblies(followValveControls({ ...current, fastenerCatalog: lines?.fasteners ?? current.fastenerCatalog, components: next.filter(c => !replaced(c)&&!legacyFrameStand(c)) })))));
}

/** Recover only missing automatic collector bodies once their catalogue geometry is available. */
export function recoverEmptyCollectors(saved: Assembly, generated: Assembly): Assembly {
  let repaired = false;
  const components = saved.components.map(component => {
    const binding = component.collector;
    if (!binding || component.locked || binding.manualGeometry || binding.template.main ||
        binding.template.pieces.length || binding.template.branches.length) return component;
    const template = generated.components.find(item => item.id === component.id)?.collector?.template;
    if (!template?.main) return component;
    repaired = true;
    return applyCollectorTemplate(component, template);
  });
  return repaired ? {...saved, components} : saved;
}

/** Restore instrument takeoffs that now have source-backed dimensions on matching saved collectors. */
export function recoverCollectorNipples(saved: Assembly, generated: Assembly): Assembly {
  const movedPorts = new Map<string, Map<string, Vec3>>();
  const near = (a: Vec3, b: Vec3) => distance(a, b) < .001;
  const components = saved.components.map(component => {
    const old = component.collector?.template;
    const fresh = generated.components.find(item => item.id === component.id)?.collector?.template;
    if (!old?.main || !fresh?.main || component.locked || component.collector?.manualGeometry || old.side !== fresh.side ||
        (old.pumpBranchOrientation ?? "side") !== (fresh.pumpBranchOrientation ?? "side") || old.main.componentId !== fresh.main.componentId ||
        old.main.lengthMm !== fresh.main.lengthMm || old.main.outerMm !== fresh.main.outerMm || old.main.innerMm !== fresh.main.innerMm) return component;
    const tank = old.ports.find(p => p.id === "instrument-tank-0"), tankX = collectorTankX(old);
    if (tank && tankX !== undefined && Math.abs(tank.point[0] - tankX) >= .001) return component;

    const candidates = fresh.branches.flatMap(branch => {
      if (branch.role !== "instrument" || branch.id !== branch.portId || old.branches.some(b => b.id === branch.id)) return [];
      const piece = old.pieces.find(p => p.id === branch.id && p.componentId === branch.componentId);
      const before = old.ports.find(p => p.id === branch.portId), after = fresh.ports.find(p => p.id === branch.portId);
      const displayed = component.ports.find(p => p.id === branch.portId);
      if (!piece || !before?.axis || !after?.axis || !displayed || !near(before.point, displayed.point) || !near(before.axis, after.axis) ||
          before.dn !== after.dn || before.pn !== after.pn || before.material !== after.material || before.connection !== after.connection ||
          before.thread !== after.thread || before.gender !== after.gender || before.occupiedBy !== after.occupiedBy) return [];
      const length = branch.blankLengthMm ?? branch.endMm - old.main!.outerMm / 2;
      const expectedTip = add(branch.origin, branch.axis.map(v => v * (old.main!.outerMm / 2 + length)) as Vec3);
      const marker = piece.fidelity === "missing" && piece.shape.kind === "marker" && near(piece.position, before.point);
      const outline = piece.fidelity === "outline" && piece.shape.kind === "tube" && !piece.shape.innerMm && !piece.shape.thread &&
        piece.shape.lengthMm === length && near(add(piece.position, branch.axis.map(v => v * length) as Vec3), before.point);
      if ((!marker && !outline) || !near(before.point, expectedTip)) return [];
      const delta = subtract(after.point, before.point);
      return [{ branch, port: after, delta }];
    });
    if (!candidates.length) return component;
    const trial = { ...old, branches: [...old.branches, ...candidates.map(({ branch }) => branch)] };
    const meshes = resolvedCollectorMetal(trial).branches;
    const accepted = candidates.filter(({ branch }) => meshes[branch.id]);
    if (!accepted.length) return component;

    const upgrades = new Map(accepted.map(value => [value.branch.id, value]));
    const ports = (values: Port[]) => values.map(port => upgrades.get(port.id)?.port ?? port);
    const obsoleteNotes = new Set(accepted.flatMap(({ branch }) => {
      const kit = /^instrument-kip-(\d+)-0$/.exec(branch.id)?.[1];
      return kit ? [`КИП: комплект №${kit}: приборы размещены по расчётному торцу; геометрия сгона требует подтверждения.`] : [];
    }));
    const template = finishCollectorTemplate(structuredClone({ ...old,
      branches: [...old.branches, ...accepted.map(({ branch }) => branch)],
      ports: ports(old.ports),
      assumptions: [...new Set([...old.assumptions, ...fresh.assumptions.filter(note =>
        accepted.some(({ branch }) => branch.source.startsWith(`${note}; `)))])],
      pieces: old.pieces.filter(piece => !upgrades.has(piece.id)).map(piece => {
        const upgrade = piece.id.endsWith("-plug") && upgrades.get(piece.id.slice(0, -5));
        return upgrade ? { ...piece, position: add(piece.position, upgrade.delta) } : piece;
      }),
      issues: old.issues.filter(issue => !obsoleteNotes.has(issue) && !accepted.some(({ branch }) =>
        issue.startsWith(`${branch.id}: `) && /(?:Показан символ\.|Показан наружный контур без врезки\.)$/.test(issue))),
    }));
    movedPorts.set(component.id, new Map(accepted.map(({ branch, delta }) => [branch.portId, rotate(delta, component.rotation)])));
    return { ...applyCollectorTemplate(component, template), ports: ports(component.ports) };
  });
  if (!movedPorts.size) return saved;

  const byId = new Map(components.map(component => [component.id, component]));
  const reposition = (component: Component, parent: Component, port: Port, delta: Vec3): Component => {
    const binding = component.instrumentMount ?? component.tankMount!;
    if (delta.every(value => Math.abs(value) < 1e-9)) return component;
    if (!component.locked && !binding.manual) return { ...component, position: add(component.position, delta) };
    const rotation = component.tankMount ? mountingRotation([0, 0, 1], port.axis ?? [0, 0, 1], [1, 0, 0], [1, 0, 0]) : [0, 0, 0] as Vec3;
    const local = relativePose(composeValvePose(parent, { position: port.point, rotation }), component);
    return component.instrumentMount ? { ...component, instrumentMount: { ...component.instrumentMount, ...local } }
      : { ...component, tankMount: { ...component.tankMount!, ...local } };
  };
  const valveMoves = new Map<string, { valve: Component; delta: Vec3 }>();
  const placed = components.map(component => {
    const binding = component.instrumentMount ?? component.tankMount;
    if (!binding || component.tankMount?.mode === "floor") return component;
    const delta = movedPorts.get(binding.parentId)?.get(binding.portId), parent = byId.get(binding.parentId);
    const port = parent?.ports.find(port => port.id === binding.portId);
    if (!delta || !parent || !port) return component;
    const next = reposition(component, parent, port, delta);
    if (component.tankMount?.role === "valve") valveMoves.set(component.id, { valve: next, delta: subtract(next.position, component.position) });
    return next;
  });
  return { ...saved, components: placed.map(component => {
    const mount = component.tankMount;
    if (mount?.role !== "tank" || mount.mode !== "port") return component;
    const moved = valveMoves.get(mount.parentId), port = moved?.valve.ports.find(port => port.id === mount.portId);
    return moved && port ? reposition(component, moved.valve, port, moved.delta) : component;
  }) };
}

/** Old clients dropped valid server templates while decoding their SHA. Recover
 * just the lost bodies of matching specification instances, in their saved poses. */
export function recoverLostInsertions(saved: Assembly, generated: Assembly, rows: SpecEntity["items"]): Assembly {
  const routed = (assembly: Assembly) => assembly.components.filter(c => !c.orphaned && c.insertion?.template.geometry.kind === "elevation");
  const freshRoutes = routed(generated), savedRoutes = routed(saved);
  if (freshRoutes.some(c => savedRoutes.find(old => old.id === c.id)?.line?.geometryRevision !== c.line?.geometryRevision)
      || savedRoutes.some(c => !rows.some(row => row.elevationInsertion && !row.elevationInsertion.route.issue &&
        row.elevationInsertion.side === c.line?.side && row.elevationInsertion.pumpIds.includes(c.line.pumpId)))) {
    return mergeAssembly(saved, generated);
  }
  if (saved.components.some(c => c.line?.geometryRevision === RETIRED_FIRE_INSERTION) &&
      !rows.some(r => r.section === "discharge" && r.insertionRequirement?.withSensorNipple && !r.insertionRequirement.tankConnection)) return mergeAssembly(saved, generated);
  let repaired=false;
  const components=saved.components.map(c=>{
    if(c.insertion || !c.orphaned || c.kind!=="equipment" || !c.line || c.line.manualGeometry ||
       !c.equipmentId?.startsWith("calculated-insertion:") || c.sourceNote!==INVALID_INSERTION) return c;
    const snap=rows.find(r=>r.position===c.line!.specPosition && r.equipmentId===c.equipmentId)?.insertionAssembly?.snapshot;
    const fresh=generated.components.find(f=>f.id===c.id && f.equipmentId===c.equipmentId);
    const t=fresh?.insertion?.template;
    if(!snap || !fresh?.line || !t || t.source.recordId!==snap.id || t.source.revision!==snap.revision ||
       t.source.identityKey!==snap.identityKey || t.geometry.totalLengthMm!==c.line.length || !parseInsertionTemplate(t)) return c;
    repaired=true;
    return {...c, orphaned:false, insertion:fresh.insertion, bounds:t.geometry.bounds, ports:fresh.ports,
      sourceNote:fresh.sourceNote, line:{...c.line,issues:fresh.line.issues,fidelity:fresh.line.fidelity}};
  });
  return repaired ? rebuildFasteners({...saved,components}) : saved;
}

/** Reorient saved automatic valves in their existing flange coordinate system. */
export function recoverInlineDischargeValvePose(saved: Assembly, generated: Assembly): Assembly {
  const eligible = new Map(generated.components.filter(c =>
    c.line?.geometryRevision.endsWith(INLINE_DISCHARGE_UPRIGHT_REVISION)).map(c => [c.id, c]));
  if (!eligible.size) return saved;
  let changed = false;
  const components = saved.components.map(c => {
    const fresh = eligible.get(c.id), line = c.line;
    if (!fresh || fresh.equipmentId !== c.equipmentId || !line?.ports || c.orphaned || c.locked || line.manualGeometry
        || line.geometryRevision.endsWith(INLINE_DISCHARGE_UPRIGHT_REVISION)
        || distance(c.position, line.baseline.position) > 1e-6 || distance(c.rotation, line.baseline.rotation) > 1e-6) return c;
    const [firstId, secondId] = line.ports;
    const a = c.ports.find(p => p.id === firstId), b = c.ports.find(p => p.id === secondId);
    if (!a || !b) return c;
    const axis = a.axis ? a.axis.map(v => -v) as Vec3 : subtract(b.point, a.point);
    const worldAxis = rotate(axis, c.rotation);
    if (Math.hypot(worldAxis[0], worldAxis[1]) < 1e-6) return c;
    const rotation = mountingRotation(axis, worldAxis, a.up);
    const position = subtract(worldPoint(c, a.point), rotate(a.point, rotation));
    const posed = { ...c, position, rotation };
    if (distance(worldPoint(c, b.point), worldPoint(posed, b.point)) > 1e-6) return c;
    changed = true;
    const sourceNote = c.sourceNote.includes(DISCHARGE_QUARTER_TURN_NOTE)
      ? c.sourceNote.replace(DISCHARGE_QUARTER_TURN_NOTE, INLINE_DISCHARGE_UPRIGHT_NOTE)
      : `${c.sourceNote}. ${INLINE_DISCHARGE_UPRIGHT_NOTE}`;
    return { ...posed, sourceNote, line: { ...line, baseline: { position, rotation },
      geometryRevision: line.geometryRevision + INLINE_DISCHARGE_UPRIGHT_REVISION } };
  });
  return changed ? rebuildFasteners(followValveControls({ ...saved, components })) : saved;
}

/** Refresh geometry for the same selected fitting in automatic scenes. */
export function recoverThreadedLineGeometry(saved: Assembly, generated: Assembly): Assembly {
  if (saved.sourceFingerprint !== generated.sourceFingerprint) return saved;
  const fresh = new Map(generated.components.map(component => [component.id, component]));
  const automatic = (component: Component) => component.line && !component.locked && !component.line.manualGeometry &&
    distance(component.position, component.line.baseline.position) < 1e-6 && distance(component.rotation, component.line.baseline.rotation) < 1e-6;
  let recovered = false;
  for (const old of saved.components) {
    if (!automatic(old)) continue;
    const next = fresh.get(old.id);
    if (old.line?.fidelity === "cad" && next?.line?.fidelity !== "cad") return saved;
    if (!next?.line || old.equipmentId !== next.equipmentId) continue;
    const placeholder = old.line?.fidelity === "missing" || old.shape?.kind === "marker";
    const updatedNipple = old.line?.role.endsWith("-nipple") && next.cadSource && old.cadSource?.hash !== next.cadSource.hash;
    const updatedValve = /(?:Check|Suction|Discharge)Valve$/.test(old.line?.role ?? "") && next.cadSource?.path.endsWith(".SLDPRT") &&
      old.shape?.modelHash !== next.shape?.modelHash;
    if (next.line.fidelity === "cad" && next.shape?.kind === "mesh" && (updatedValve ||
      (placeholder || updatedNipple) && next.ports.some(port => port.connection === "threaded"))) recovered = true;
  }
  if (recovered) return mergeAssembly(saved, generated);
  const oldJoints = new Map(saved.lineJoints?.map(joint => [joint.id, joint]));
  const changedFit = generated.lineJoints?.some(joint => {
    const old = oldJoints.get(joint.id);
    return joint.axialThreadFit && old?.kind === "thread" &&
      old.a.componentId === joint.a.componentId && old.a.portId === joint.a.portId &&
      old.b.componentId === joint.b.componentId && old.b.portId === joint.b.portId &&
      (!old.axialThreadFit || Math.abs(joint.overlap - old.overlap) > 1e-6);
  });
  return changedFit ? mergeAssembly(saved, generated) : saved;
}

export function pumpConnectionsRecovered(saved: Component, fresh: Component): boolean {
  const connected = (pump: Component, role: string) => pump.ports.some(port => port.id === role && port.axis);
  return saved.kind === "pump" && fresh.kind === "pump" && saved.id === fresh.id &&
    saved.equipmentId === fresh.equipmentId && ["inlet", "outlet"].some(role => !connected(saved, role)) &&
    ["inlet", "outlet"].every(role => connected(fresh, role));
}

/** Move the new STEP's inlet into the saved inlet's world position, including
 * manual rotations. Old catalog outlines and normalized STEP have different origins. */
function verticalPumpDatum(component: Component): Vec3 {
  const inlet = component.ports.find(p => p.id === "inlet") ?? component.ports.find(p => p.id === "port-a");
  if (inlet) return inlet.point;
  const b = component.bounds!;
  return [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, b[2]];
}

function recoverVerticalPumpModels(saved: Assembly, generated: Assembly): Assembly {
  const models = new Map(generated.components.filter(c => c.kind === "pump" && (isRegisteredEvr(c.equipmentId) || onisMvCadSource(c.equipmentId) || crvConnection(c.equipmentId)) &&
    c.meshUrl && c.cadSource && c.pumpGeometry?.envelope === "cad").map(c => [c.id, c]));
  if (!models.size) return saved;
  let changed = false;
  const renamed = new Map<string, Map<string,string>>();
  const components = saved.components.map(old => {
    const fresh = models.get(old.id);
    if (!fresh || old.kind !== "pump" || old.sourceKey === "manual" || old.orphaned ||
        !old.bounds || !fresh.bounds || old.equipmentId !== fresh.equipmentId) return old;
    if (old.meshUrl) {
      if (!crvConnection(old.equipmentId) || old.cadSource?.hash !== fresh.cadSource?.hash) return old;
      const ports = new Map<string,string>();
      for (const neutral of old.ports.filter(p => isCrvInlet(p.id))) {
        const port = fresh.ports.find(p => (p.id === "inlet" || p.id === "outlet") && distance(p.point, neutral.point) < .01);
        if (port) ports.set(neutral.id, port.id);
      }
      if (ports.size !== 2) return old;
      renamed.set(old.id, ports);
    }
    const automatic = !old.locked && old.autoPose && distance(old.position, old.autoPose.position) < 1e-6 &&
      distance(old.rotation, old.autoPose.rotation) < 1e-6;
    const offset = subtract(verticalPumpDatum(old), verticalPumpDatum(fresh));
    const position = automatic ? fresh.position : old.meshUrl ? old.position : add(old.position, rotate(offset, old.rotation));
    const {length, width, height} = fresh.parameters;
    changed = true;
    return {...old, position, rotation: automatic ? fresh.rotation : old.rotation, autoPose: fresh.autoPose,
      parameters: {...old.parameters, length, width, height}, bounds: fresh.bounds, ports: fresh.ports,
      meshUrl: fresh.meshUrl, cadSource: fresh.cadSource, sourceNote: fresh.sourceNote, pumpGeometry: fresh.pumpGeometry};
  });
  if (!changed) return saved;
  if (!renamed.size) return {...saved,components};
  const remap = (ref: PortRef) => {
    const portId = renamed.get(ref.componentId)?.get(ref.portId);
    return portId ? {...ref,portId} : ref;
  };
  return {...saved,components:components.map(c => c.routing ? {...c,routing:{...c.routing,from:remap(c.routing.from),to:remap(c.routing.to)}} : c),
    ...(saved.lineJoints && {lineJoints:saved.lineJoints.map(j => ({...j,a:remap(j.a),b:remap(j.b)}))})};
}

/** Recover a saved catalogue placeholder when a mesh for that same execution
 * becomes available. Existing ports and manually edited poses stay in place. */
export function recoverInlinePumpModels(saved:Assembly, generated:Assembly):Assembly {
  const previous = saved;
  saved = recoverVerticalPumpModels(saved, generated);
  if (saved !== previous && saved.components.some((c,i) => previous.components[i] !== c && crvConnection(c.equipmentId) &&
      pumpConnectionsRecovered(previous.components[i], c)))
    saved = recoverPumpConnections(saved, generated, previous);
  const freshById=new Map(generated.components.filter(c=>c.kind==="pump"&&c.meshUrl&&c.inlineConnectionStatus).map(c=>[c.id,c]));
  let repaired=false;
  const components=saved.components.map(old=>{
    const fresh=freshById.get(old.id);
    if(old.kind!=="pump"||old.sourceKey==="manual"||old.orphaned||old.meshUrl||old.ports.length||
      !old.equipmentId||fresh?.equipmentId!==old.equipmentId||fresh.pumpGeometry?.envelope!=="cad")return old;
    const automatic=!old.locked&&old.autoPose&&distance(old.position,old.autoPose.position)<1e-6&&distance(old.rotation,old.autoPose.rotation)<1e-6;
    const {length,width,height}=fresh.parameters;
    repaired=true;
    return {...old, ...(automatic?{position:fresh.position,rotation:fresh.rotation,autoPose:fresh.autoPose}:{}),
      parameters:{...old.parameters,length,width,height},bounds:fresh.bounds,meshUrl:fresh.meshUrl,cadSource:fresh.cadSource,
      pumpGeometry:fresh.pumpGeometry,ports:fresh.ports,sourceNote:fresh.sourceNote,inlineConnectionStatus:fresh.inlineConnectionStatus};
  });
  return repaired?{...saved,components}:saved;
}

/** Only reattach branches automatically when their pump uses the same STEP. */
export function recoverPumpConnections(saved: Assembly, generated: Assembly, previous = saved): Assembly {
  if (saved.sourceFingerprint !== generated.sourceFingerprint || !generated.lineJoints?.length) return saved;
  const oldPumps = saved.components.filter(c => c.kind === "pump" && !c.orphaned);
  const freshPumps = generated.components.filter(c => c.kind === "pump");
  if (oldPumps.length !== freshPumps.length) return saved;
  const pairs = oldPumps.map(old => ({ old, fresh: freshPumps.find(c => c.id === old.id) }));
  if (pairs.some(({old, fresh}) => !fresh || old.cadSource?.hash !== fresh.cadSource?.hash)) return saved;
  const repaired = pairs.some(({old, fresh}) => old.cadSource && fresh && pumpConnectionsRecovered(previous.components.find(c => c.id === old.id) ?? old, fresh) &&
    generated.lineJoints?.some(joint => [joint.a, joint.b].some(port => port.componentId === old.id)));
  return repaired ? mergeAssembly(saved, generated) : saved;
}

/** Place the new automatic branches in the retained pose of a registered pump. */
function positionSavedPumpBranches(current: Assembly, generated: Assembly): Assembly {
  const poses = new Map<string, { previous: Component; fresh: Component }>();
  for (const fresh of generated.components) {
    if (fresh.kind !== "pump" || !(hasChlftDrawing(fresh) || fresh.cadSource && crvConnection(fresh.equipmentId))) continue;
    const previous = current.components.find(c => c.id === fresh.id && c.equipmentId === fresh.equipmentId && !c.orphaned);
    if (!previous || !previous.locked && previous.autoPose && distance(previous.position, previous.autoPose.position) < 1e-6 &&
      distance(previous.rotation, previous.autoPose.rotation) < 1e-6) continue;
    if (distance(previous.position, fresh.position) > 1e-6 || distance(previous.rotation, fresh.rotation) > 1e-6) poses.set(fresh.id, { previous, fresh });
  }
  if (!poses.size) return generated;
  // Each collector is positioned from the first connected pump, as in addLineAssemblies.
  const collectorPumps = new Map<string,string>();
  for (const joint of generated.lineJoints ?? []) for (const ref of [joint.a, joint.b]) {
    if (ref.componentId.startsWith("collector-") && ref.portId.startsWith("pump-") && !collectorPumps.has(ref.componentId)) collectorPumps.set(ref.componentId, ref.portId);
  }
  return { ...generated, components: generated.components.map(c => {
    const pump = poses.get(c.line?.pumpId ?? collectorPumps.get(c.id) ?? "");
    if (!pump) return c;
    const pose = composeValvePose(pump.previous, relativePose(pump.fresh, c));
    return { ...c, ...pose, ...(c.line ? { line: { ...c.line, baseline: pose } } : {}),
      ...(c.autoPose ? { autoPose: { ...c.autoPose, ...pose } } : {}) };
  }) };
}

/** Reopen older scenes once the selected execution has a verified catalogue drawing. */
export function recoverChlftDrawing(saved: Assembly, generated: Assembly): Assembly {
  // Scenes from the drawing-only release already have the correct nozzle and foot frames.
  // Replace only their display resource, including on manually placed specification spares.
  const assets = new Map(generated.components.filter(c => isChlftComponent(c) && hasChlftDrawing(c) && c.meshUrl).map(c => [c.id, c]));
  let changed = false;
  const components = saved.components.map(c => {
    const fresh = assets.get(c.id);
    if (!fresh || c.orphaned || c.equipmentId !== fresh.equipmentId || !hasChlftDrawing(c) ||
      c.meshUrl === fresh.meshUrl && c.chlftReferenceHash === fresh.chlftReferenceHash && c.cadSource?.hash === fresh.cadSource?.hash) return c;
    changed = true;
    return { ...c, meshUrl: fresh.meshUrl, cadSource: fresh.cadSource, chlftReferenceHash: fresh.chlftReferenceHash, sourceNote: fresh.sourceNote };
  });
  const drawingFingerprint = generated.sourceFingerprint.split("," + JSON.stringify(CHLFT_STEP_REVISION)).join("");
  if (changed || assets.size && saved.sourceFingerprint === drawingFingerprint && drawingFingerprint !== generated.sourceFingerprint)
    saved = { ...saved, components,
    sourceFingerprint: saved.sourceFingerprint === drawingFingerprint ? generated.sourceFingerprint : saved.sourceFingerprint };
  const targets = new Set(generated.components.filter(c => c.kind === "pump" && hasChlftDrawing(c) &&
    saved.components.some(old => old.id === c.id && old.equipmentId === c.equipmentId && !old.orphaned && !hasChlftDrawing(old))).map(c => c.id));
  if (!targets.size) return saved;
  const merged = mergeAssembly(saved, generated);
  const priorFingerprint = drawingFingerprint.split("," + JSON.stringify(CHLFT_LAYOUT_REVISION)).join("");
  if ((saved.sourceFingerprint === generated.sourceFingerprint || saved.sourceFingerprint === priorFingerprint) &&
    saved.lineDataRevision === generated.lineDataRevision) return merged;
  // Independent changes to specifications still require the existing explicit sync.
  // Keep the saved topology, manual lines and scene fingerprint in that case.
  const attachedCollectors = new Set((saved.lineJoints ?? []).flatMap(j => [j.a,j.b])
    .filter(ref => targets.has(ref.portId) && ref.componentId.startsWith("collector-")).map(ref => ref.componentId));
  const freshById = new Map(merged.components.map(c => [c.id,c]));
  return { ...saved, components: saved.components.map(c => {
    const fresh = freshById.get(c.id);
    return fresh && fresh.equipmentId === c.equipmentId && (targets.has(c.id) || targets.has(c.line?.pumpId ?? "") || attachedCollectors.has(c.id)) ? fresh : c;
  }) };
}

/** Synchronization retains manual geometry, removed components, and unsupported connections for review. */
export function mergeAssembly(current: Assembly, generated: Assembly): Assembly {
  current = recoverVerticalPumpModels(current, generated);
  if (generated.separateCabinetEquipmentId !== undefined) {
    current = removeSeparateCabinet({ ...current, separateCabinetEquipmentId: generated.separateCabinetEquipmentId }, true);
    generated = removeSeparateCabinet(generated, true);
  }
  current = removeLegacyFireRelayModels(current);
  generated = positionSavedPumpBranches(current, generated);
  const ids = new Set(generated.components.map(c => c.id));
  const currentPumps = new Map(current.components.filter(c => c.kind === "pump").map(c => [c.id, c]));
  const generatedPumps = new Map(generated.components.filter(c => c.kind === "pump").map(c => [c.id, c]));
  // Obsolete generated pump connection parts must disappear even if they were
  // moved or locked in a saved scene. Unrelated manual equipment stays intact.
  const supersededPumpPart = (c: Component) => {
    const old = c.line;
    if (!old) return false;
    if (c.sourceKey !== "manual" && /^(primary|secondary)-limit-switches-kit$/.test(old.role)) return true;
    if (/^(primary|secondary)-tank-/.test(old.role)) return true;
    if (!generated.components.some(p => p.id === old.pumpId)) return false;
    if (/^(primary|secondary)-(insertion|pump-insertion|pump-flange|valve-flange|valve-gaskets|check-flange|pump-gasket|pump-fasteners|reducer|after-vibration-insertion|insertion-reducer|vibration)(-|$)/.test(old.role)) return true;
    const replacedRole = old.role.replace(/-between-valves-nipple$/, "-between-valves-insertion");
    return generated.components.some(n => n.line?.pumpId === old.pumpId && n.line.side === old.side && n.line.role.includes("-tank-") && n.line.role.replace("-tank-", "-") === replacedRole);
  };
  const merged = followValveControls({ ...generated, components: [...generated.components.map(c => {
    const previous = current.components.find(old => old.id === c.id);
    if (!previous) {
      if (!c.line) return c;
      const oldPump = currentPumps.get(c.line.pumpId), newPump = generatedPumps.get(c.line.pumpId);
      const role = c.line.side === "suction" ? "inlet" : "outlet";
      if (!oldPump || !newPump || hasChlftDrawing(newPump) || newPump.cadSource && crvConnection(newPump.equipmentId) || oldPump.ports.some(port => port.id === role && port.axis)) return c;
      const automatic = !oldPump.locked && oldPump.autoPose && distance(oldPump.position, oldPump.autoPose.position) < 1e-6
        && distance(oldPump.rotation, oldPump.autoPose.rotation) < 1e-6;
      if (automatic) return c;
      // The new branch is generated in the new pump frame. Place it in the
      // retained frame when the pump position or orientation was edited.
      const transfer = mountingRotation(rotate([1, 0, 0], newPump.rotation), rotate([1, 0, 0], oldPump.rotation),
        rotate([0, 0, 1], newPump.rotation), rotate([0, 0, 1], oldPump.rotation));
      const position = add(oldPump.position, rotate(subtract(c.position, newPump.position), transfer));
      const rotation = mountingRotation([1, 0, 0], rotate(rotate([1, 0, 0], c.rotation), transfer),
        [0, 0, 1], rotate(rotate([0, 0, 1], c.rotation), transfer));
      return { ...c, position, rotation, line: { ...c.line, baseline: { position, rotation } } };
    }
    if (c.fastener) return { ...c, hidden: previous.hidden, opacity: previous.opacity };
    if (c.frameMount) return {...c,hidden:previous.hidden,locked:previous.locked,opacity:previous.opacity,frameMount:retainedFrameMount(previous,c)};
    if (c.id === "frame-cabinet") {
      const placed = !previous.frameMount && previous.autoPose &&
        (previous.locked || distance(previous.position, previous.autoPose.position) > 1e-6 || distance(previous.rotation, previous.autoPose.rotation) > 1e-6);
      return { ...c, hidden: previous.hidden, locked: previous.locked, opacity: previous.opacity,
        ...(placed ? { position: previous.position, rotation: previous.rotation } : {}) };
    }
    if (c.valveControl) return { ...c, hidden: previous.hidden, locked: previous.locked, opacity: previous.opacity, valveControl: previous.valveControl?.manual && previous.valveControl.revision === c.valveControl.revision ? previous.valveControl : c.valveControl };
    if (c.instrumentMount) return { ...c, hidden: previous.hidden, locked: previous.locked, opacity: previous.opacity,
      instrumentMount: retainedInstrumentMount(previous.instrumentMount, c.instrumentMount) };
    if (c.tankMount) return {...c,hidden:previous.hidden,locked:previous.locked,opacity:previous.opacity,tankMount:retainedTankMount(previous.tankMount,c.tankMount)};
    if (c.kind === "frame" || c.kind === "pump") {
      const automatic = previous.autoPose && !previous.locked &&
        JSON.stringify([previous.position, previous.rotation]) === JSON.stringify([previous.autoPose.position, previous.autoPose.rotation]) &&
        (c.kind !== "frame" || automaticParametersMatch(previous));
      if (automatic) return { ...c, hidden: previous.hidden, locked: previous.locked, opacity: previous.opacity,...(c.channelFrame?{channelFrameAssembly:parseChannelFrameAssembly(previous.channelFrameAssembly,c.channelFrame)}:{}) };
      if (c.kind === "pump" && hasChlftDrawing(c)) return { ...c, position: previous.position, rotation: previous.rotation,
        hidden: previous.hidden, locked: previous.locked, opacity: previous.opacity };
      if (c.kind === "frame") return { ...previous, orphaned: false,
        sourceNote: `Сохранена ручная или прежняя геометрия рамы; проверьте соответствие текущему выбору. ${c.sourceNote}` };
    }
    if (c.collector) {
      if (previous.collector?.manualGeometry || previous.locked && previous.collector) {
        // Old saved collectors predate the free-end KIP ports. Retain their
        // actual geometry and derive only missing ports from matching sgons.
        const template = structuredClone(previous.collector!.template);
        for (const port of c.ports.filter(p => p.id.startsWith("instrument") && !template.ports.some(old => old.id === p.id))) {
          const old = template.branches.find(b => b.portId === port.id), fresh = c.collector.template.branches.find(b => b.portId === port.id);
          if (old && fresh && old.componentId === fresh.componentId && old.outerMm === fresh.outerMm) template.ports.push({ ...port, point: add(old.origin, old.axis.map(v => v * old.endMm) as Vec3), axis: old.axis });
        }
        const oldTank=template.ports.find(p=>p.id==="instrument-tank-0"),newTank=c.ports.find(p=>p.id==="instrument-tank-0");
        if(oldTank&&newTank&&oldTank.dn!==newTank.dn&&newTank.dn===20){
          const oldBranch=template.branches.find(b=>b.portId===oldTank.id),freshBranch=c.collector.template.branches.find(b=>b.portId===newTank.id);
          if(oldBranch&&freshBranch){
            oldBranch.outerMm=freshBranch.outerMm;oldBranch.innerMm=freshBranch.innerMm;oldBranch.componentId=freshBranch.componentId;oldBranch.source=freshBranch.source;
            if(oldBranch.thread&&freshBranch.thread)oldBranch.thread={...oldBranch.thread,designation:freshBranch.thread.designation,pitchMm:freshBranch.thread.pitchMm};
            Object.assign(oldTank,{dn:20,thread:newTank.thread,boreMm:freshBranch.innerMm});
          }else template.issues.push("Сгон бака должен быть DN20; обновите геометрию коллектора из расчёта.");
        }
        if(oldTank&&newTank&&oldTank.dn===newTank.dn){
          if(newTank.occupiedBy)oldTank.occupiedBy=newTank.occupiedBy;else delete oldTank.occupiedBy;
          template.pieces=template.pieces.filter(p=>p.id!=="instrument-tank-0-plug");
          const cap=c.collector.template.pieces.find(p=>p.id==="instrument-tank-0-plug");
          if(cap)template.pieces.push({...structuredClone(cap),position:add(cap.position,subtract(oldTank.point,newTank.point))});
        }
        return { ...applyCollectorTemplate(previous, finishCollectorTemplate(template)), orphaned: false };
      }
      const automatic = previous.autoPose && JSON.stringify([previous.position, previous.rotation]) === JSON.stringify([previous.autoPose.position, previous.autoPose.rotation]);
      return { ...c, ...(!automatic ? { position: previous.position, rotation: previous.rotation } : {}), hidden: previous.hidden, locked: previous.locked, opacity: previous.opacity,
        collector: { ...c.collector, hiddenPieceIds: previous.collector?.hiddenPieceIds.filter(id => id === "main" || c.collector!.template.branches.some(b => b.id === id) || c.collector!.template.pieces.some(p => p.id === id)) ?? [], selectedPieceId: previous.collector?.selectedPieceId, pieceOpacities: previous.collector?.pieceOpacities } };
    }
    if (c.line) {
      const unchanged = previous.line && !previous.locked && JSON.stringify([previous.position, previous.rotation]) === JSON.stringify([previous.line.baseline.position, previous.line.baseline.rotation]);
      if (previous.line && (previous.line.manualGeometry || !unchanged && needsReonValveTurn(previous, c))) {
        return { ...previous, orphaned: false, line: { ...previous.line, specPosition: c.line.specPosition, quantity: c.line.quantity, studCutLengthMm: c.line.studCutLengthMm } };
      }
      return { ...c, ...(!unchanged ? { position: previous.position, rotation: previous.rotation } : {}), hidden: previous.hidden, locked: previous.locked, opacity: previous.opacity,
        ...(c.insertion ? { insertion: { ...c.insertion, hiddenPieceIds: previous.insertion?.hiddenPieceIds.filter(id => c.insertion!.template.geometry.pieces.some(p => p.id === id)) ?? [] } } : {}) };
    }
    if (c.kind === "collector" && previous.autoPose && automaticParametersMatch(previous) && !previous.locked && JSON.stringify([previous.position, previous.rotation]) === JSON.stringify([previous.autoPose.position, previous.autoPose.rotation])) {
      return { ...c, hidden: previous.hidden, locked: previous.locked, opacity: previous.opacity };
    }
    const addedPorts = c.kind === "collector" ? c.ports.filter(port => !previous.ports.some(old => old.id === port.id)).map(port => ({ ...port, point: [port.point[0], Math.sign(port.point[1]) * previous.parameters.diameter / 2, port.point[2]] as Vec3 })) : [];
    return { ...previous, orphaned: false, name: c.name, ...(c.kind === "collector" ? { ports: [...previous.ports, ...addedPorts] } : {}), ...(c.kind === "pump" || c.kind === "equipment" ? { bounds: c.bounds, meshUrl: c.meshUrl, ports: c.ports, sourceNote: c.sourceNote, cadSource: c.cadSource, pumpGeometry: c.pumpGeometry,
      ...(isChlftComponent(c) ? { chlftReferenceHash: c.chlftReferenceHash } : {}) } : {}), ...refreshedReonValve(previous, c) };
  }), ...current.components.filter(c => !ids.has(c.id) && !c.fastener && !c.valveControl && !c.instrumentMount && !c.tankMount && !c.frameMount && !legacyFrameStand(c) && !supersededPumpPart(c) && c.line?.geometryRevision !== RETIRED_FIRE_INSERTION
    && !(c.id.startsWith("spec-") && generated.components.some(n=>(n.frameMount||n.id==="frame-cabinet")&&n.equipmentId&&n.equipmentId===c.equipmentId))
    && c.id !== "frame-cabinet"
    && !generated.components.some(n => n.tankMount && n.equipmentId === c.equipmentId && c.id.startsWith(`spec-${n.tankMount.specPosition}-equipment:`))
    && !generated.components.some(n => n.instrumentMount && n.equipmentId === c.equipmentId && c.id.startsWith(`spec-${n.instrumentMount.specPosition}-equipment:`))
    && !(/limit-switches-(bracket|switch)$/.test(c.line?.role ?? "") && generated.components.some(n => n.valveControl && n.line?.pumpId === c.line?.pumpId && n.line?.side === c.line?.side && n.line?.role === c.line?.role))
    && !generated.components.some(n => n.line && n.equipmentId === c.equipmentId && c.id.startsWith(`spec-${n.line.specPosition}-equipment:${n.equipmentId}-`))
    && !(generated.lineJoints && c.routing?.automatic && !c.locked) && !(c.line && !c.line.manualGeometry && !c.locked && JSON.stringify([c.position, c.rotation]) === JSON.stringify([c.line.baseline.position, c.line.baseline.rotation]))).map(c => c.sourceKey === "manual" ? c : { ...c, orphaned: true })] });
  return rebuildFasteners(followFrameMounts(followTankConnections(followInstrumentAssemblies(merged))));
}
/** Refresh automatic frame geometry on open while preserving manually positioned frames. */
export function refreshSavedVerticalFrame(saved: Assembly, generated: Assembly): Assembly {
  const frame = saved.components.find(c => c.id === "frame" && c.kind === "frame");
  const next = generated.components.find(c => c.id === "frame" && c.kind === "frame");
  const channelUpdated = next?.channelFrame?.verticalClearances && frame?.channelFrame?.revision !== next.channelFrame.revision;
  const channelSupportsAdded = frame?.channelFrame && next?.channelFrame && frame.channelFrame.revision !== next.channelFrame.revision
    && generated.components.some(c=>c.frameMount?.role==="support");
  const bentReplacement = frame?.channelFrame?.verticalClearances && next?.meshUrl && next.cadSource && !next.channelFrame;
  if (!(channelUpdated || channelSupportsAdded || bentReplacement) || !frame?.autoPose || frame.locked || !automaticParametersMatch(frame) ||
      distance(frame.position,frame.autoPose.position)>1e-6 || distance(frame.rotation,frame.autoPose.rotation)>1e-6)
    return saved;
  return mergeAssembly(saved,generated);
}

export function canSetCrvInlet(component: Component) {
  return !component.locked && (component.sourceKey === "manual" || component.kind === "pump" && component.autoPose
    && distance(component.position, component.autoPose.position) < .00001
    && distance(component.rotation, component.autoPose.rotation) < .00001);
}

export function setCrvInlet(current: Assembly, component: Component, inlet: CrvInlet, project: ProjectConfig, pumps: Pump[], profiles: ProfileCatalog, lines: LineCatalog): Assembly {
  const mounting = crvMounting(component.cadSource?.hash);
  if (!mounting || !component.meshUrl || !canSetCrvInlet(component)) return current;
  if (component.kind === "pump") {
    const pump = pumps.find(p => p.id === component.equipmentId);
    const profile = pump && pumpCadProfile(pump, profiles.profiles[pump.id]).profile;
    if (!profile?.meshUrl || profile.sourceHash !== mounting.hash) return current;
    const confirmed = { ...current.crvFlow, [component.id]: { inlet, sourceHash: mounting.hash } };
    const model = project.entities["station-model"] as ModelEntity;
    const withFlow = { ...project, entities: { ...project.entities,
      "station-model": { ...model, editor: { ...emptyEditor(), ...model.editor, assembly: { ...current, crvFlow: confirmed } } },
    } };
    return mergeAssembly(current, buildAssembly(withFlow, pumps, profiles, lines));
  }
  const ports = crvPorts(mounting, inlet);
  const updateRef = (ref: PortRef) => {
    if (ref.componentId !== component.id) return ref;
    const port = component.ports.find(p => p.id === ref.portId);
    const next = port && ports.find(p => distance(p.point, port.point) < .01);
    return next ? { ...ref, portId: next.id } : ref;
  };
  return rebuildFasteners({
    ...current,
    components: current.components.map(c => {
      if (c.id === component.id) return { ...c, ports, sourceNote: crvMountingNotes(mounting, inlet).join(" ") };
      return c.routing ? { ...c, routing: { ...c.routing, from: updateRef(c.routing.from), to: updateRef(c.routing.to) } } : c;
    }),
    lineJoints: current.lineJoints?.map(j => ({ ...j, a: updateRef(j.a), b: updateRef(j.b) })),
  });
}
export function addManualPipe(assembly: Assembly, id: string): Assembly {
  const c = base(id, "Труба (ручная)", "pipe"); c.sourceKey = "manual"; c.position = [0, 0, 500];
  return { ...assembly, components: [...assembly.components, c] };
}

export type AssemblyHistory = { past: Assembly[]; present: Assembly; future: Assembly[] };
export const createHistory = (present: Assembly): AssemblyHistory => ({ past: [], present, future: [] });
export function execute(history: AssemblyHistory, next: Assembly): AssemblyHistory {
  next = rebuildFasteners(followFrameMounts(followTankConnections(followInstrumentAssemblies(next))));
  return JSON.stringify(history.present) === JSON.stringify(next) ? history : { past: [...history.past.slice(-29), history.present], present: next, future: [] };
}
export function undo(history: AssemblyHistory): AssemblyHistory {
  return history.past.length ? { past: history.past.slice(0, -1), present: history.past[history.past.length - 1], future: [history.present, ...history.future] } : history;
}
export function redo(history: AssemblyHistory): AssemblyHistory {
  return history.future.length ? { past: [...history.past, history.present], present: history.future[0], future: history.future.slice(1) } : history;
}

export function buildAssembly(...args: Parameters<typeof coreBuildAssembly>): ReturnType<typeof coreBuildAssembly> {
  return engineeringOperation("buildAssembly", coreBuildAssembly, args);
}

registerOperation("buildAssembly", ["project","pumps","profiles","lines"], coreBuildAssembly);

export function assembleWithInputs(...args:Parameters<typeof coreAssembleWithInputs>):ReturnType<typeof coreAssembleWithInputs>{return engineeringOperation("assembleWithInputs",coreAssembleWithInputs,args);}
registerOperation("assembleWithInputs",["project","pumps","profiles","lines","frame","ports"],coreAssembleWithInputs);

export function placeStationPumps(...args:Parameters<typeof corePlaceStationPumps>):ReturnType<typeof corePlaceStationPumps>{return engineeringOperation("placeStationPumps",corePlaceStationPumps,args);}
registerOperation("placeStationPumps",["project","pumps","profiles","lines","frame","ports"],corePlaceStationPumps);

export function buildStationLayout(...args:Parameters<typeof coreBuildStationLayout>):ReturnType<typeof coreBuildStationLayout>{return engineeringOperation("buildStationLayout",coreBuildStationLayout,args);}
registerOperation("buildStationLayout",["batch"],coreBuildStationLayout);
