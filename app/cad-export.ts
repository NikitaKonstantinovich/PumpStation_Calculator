import {engineeringOperation, registerOperation} from "./engineering/runtime";
import { cadLayoutGeometry } from "./cad-layout-geometry";
import threadedLineLayouts from "../data/threaded-line-layouts.json";
import { channelSection } from "./frame-calculation/channel-profiles";
import type { Assembly, Component, Vec3 } from "./model-editor/model";
import { removeLegacyFireRelayModels } from "./model-editor/instrument-assemblies";
import { removeSeparateCabinet } from "./model-editor/separate-cabinet";
import { removeNonFireReonControls } from "./model-editor/valve-controls";
import { stampMissing, stampedPart } from "./model-editor/stamped-flanges";
import { frameBoltSeat, frameProfileSlots } from "./model-editor/frame-hardware";
import { supportFittingPieces } from "./model-editor/frame-supports";
import fastenerShapes from "../data/fastener-shapes.json";
import smartStands from "../data/smart-cabinet-stand-models.json";
import gasketModels from "../data/solidworks-gaskets.json";
import { onisMvCadSource } from "./model-editor/onis-mv-cad";
import { CDM15_6_CAD_NOTE, cdm15_6CadSource } from "./model-editor/cdm15-6-cad";
import { preparedPumpCadExportNote, preparedPumpCadIsNonRoundVariant } from "./model-editor/prepared-pump-cad";
import { PUMP_ROUND_FLANGE_REQUIRED } from "./pump-catalog";
import type { InsertionPiece, InsertionShape } from "./model-editor/insertion-types";
import { insertionTakeoff, insertionTankOutlet } from "./model-editor/insertion-takeoff";
import type { DnEntity, ModelEntity, ProjectConfig, SettingsEntity, SpecItem, SpecEntity } from "./project-config";

export type CadFormat = "solidworks" | "edrawings" | "edrawings-exe";
export type CadComponentKind = "collector" | "insertion" | "channel-frame" | "frame";
export type CadGeometry = { kind: string; [key: string]: unknown };
export type CadInstance = {
  id: string; componentId: string; name: string; equipmentId?: string;
  specPosition?: string; pieceId?: string; group: string; parameters?: Component["parameters"];
  transform: number[]; hidden: boolean; geometry: CadGeometry;
  detailName?: string; appearance?: "red" | "blue" | "metal"; material?: string;
  subassembly?: { id: string; name: string; transform: number[]; kind?: CadComponentKind };
};
export type CadManifest = {
  version: 1; projectId: string; projectName: string; projectUpdatedAt: string;
  coordinates: "right-handed-z-up-mm"; transformConvention: "solidworks-row-axes-metres";
  sourceFingerprint: string; instances: CadInstance[]; warnings: string[];
};
export type CadOmission = Pick<CadInstance, "id" | "componentId" | "name" | "specPosition" | "pieceId" | "group"> & { code: string; reason: string; remedy: string };
export type CadJob = {
  id: string; projectId: string; snapshotKey?: string; staleReason?: string; omissions?: CadOmission[];
  artifacts?: Partial<Record<CadFormat, "queued" | "ready" | "failed" | "expired">>; exportError?: string;
  status: "queued" | "building" | "completed" | "partial" | "failed";
  stage: string; completed: number; total: number; error?: string;
  warnings: string[]; createdAt: string;
  previousAssembly?: CadJob;
};
type Pose = { position: Vec3; rotation: Vec3 };
const zero: Vec3 = [0, 0, 0];
// Identical to Three.js Euler XYZ. SW stores the transformed axes as rows.
function rotate(p: Vec3, r: Vec3): Vec3 {
  const [x, y, z] = r.map(n => n * Math.PI / 180), [a, b, c] = p;
  const u = a * Math.cos(z) - b * Math.sin(z), v = a * Math.sin(z) + b * Math.cos(z);
  const w = -u * Math.sin(y) + c * Math.cos(y), t = u * Math.cos(y) + c * Math.sin(y);
  return [t, v * Math.cos(x) - w * Math.sin(x), v * Math.sin(x) + w * Math.cos(x)];
}
/** Native CAD units are metres in the API; the browser scene uses millimetres. */
export function cadTransform(...poses: Pose[]): number[] {
  const apply = (p: Vec3, translate: boolean) => {
    for (const pose of [...poses].reverse()) {
      p = rotate(p, pose.rotation);
      if (translate) p = p.map((n, i) => n + pose.position[i]) as Vec3;
    }
    return p;
  };
  return [...apply([1, 0, 0], false), ...apply([0, 1, 0], false), ...apply([0, 0, 1], false),
    ...apply(zero, true).map(n => n / 1000), 1, 0, 0, 0];
}

/** Express a world transform in the coordinate system of the fabrication assembly. */
function localCadTransform(parent: number[], world: number[]): number[] {
  const inverseRotate = (xyz: number[]) => [0, 3, 6].map(i =>
    Number(xyz.reduce((sum, n, j) => sum + n * parent[i + j], 0).toFixed(10)));
  return [0, 3, 6].flatMap(i => inverseRotate(world.slice(i, i + 3)))
    .concat(inverseRotate(world.slice(9, 12).map((n, i) => n - parent[9 + i])), [1, 0, 0, 0]);
}

export type CadComponentRow = {
  kind: CadComponentKind; name: string; quantity: number; instances: CadInstance[]; canonical: string; warnings: string[];
  occurrences: { id: string; partIds: string[] }[];
};

/** Remove scene references from a fabrication recipe, preserving its dimensions and roles. */
function componentGeometry(geometry: CadGeometry): CadGeometry {
  const metadata = new Set(["id", "componentId", "portId", "circuit", "name", "source", "owner", "modelNote"]);
  const compare = (a: unknown, b: unknown) => {
    const x = stableCadData(a), y = stableCadData(b);
    return x < y ? -1 : x > y ? 1 : 0;
  };
  const clean = (value: unknown): unknown => {
    if (typeof value === "number") return Number(value.toFixed(9));
    if (Array.isArray(value)) return value.map(clean);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => !metadata.has(key)).map(([key, child]) => {
      const result = clean(child);
      return [key, ["holes", "branches"].includes(key) && Array.isArray(result)
        ? result.sort(compare) : result];
    }));
  };
  const result = clean(geometry) as CadGeometry;
  if (geometry.kind === "channel-member") {
    const member = geometry.member as Record<string, unknown>;
    const holes = geometry.holes as Record<string, unknown>[];
    if (holes.some(hole => hole.memberId !== member.id)) throw new Error("Отверстие относится к другому швеллеру.");
    (result.member as Record<string, unknown>).id = "member";
    result.holes = (result.holes as Record<string, unknown>[]).map(hole => ({ ...hole, memberId: "member" }));
    // Sort after replacing the owner reference, so source IDs cannot affect order.
    (result.holes as unknown[]).sort(compare);
  }
  return result;
}

function componentLabel(part: CadInstance, kind: CadComponentKind): string {
  const g = part.geometry, num = (n: number) => String(Number(n.toFixed(3))).replace(".", ",");
  if (g.kind === "collector-main") return `Труба ${kind === "insertion" ? "вставки" : "коллектора"} Ø${num(g.outerMm as number)}×${num(((g.outerMm as number)-(g.innerMm as number))/2)} мм L=${num(g.lengthMm as number)} мм`;
  if (g.kind === "collector-branch") {
    const b = g.branch as { outerMm: number; innerMm: number; blankLengthMm?: number; endMm: number; thread?: { designation: string } };
    return `${b.thread ? "Сгон" : "Патрубок"} Ø${num(b.outerMm)}×${num((b.outerMm-b.innerMm)/2)} мм L=${num(b.blankLengthMm ?? b.endMm)} мм${b.thread ? " · " + b.thread.designation : ""}`;
  }
  if (g.kind === "channel-member") {
    const m = g.member as { start: number; end: number; profileCode: string }, profile = g.profile as { name?: string };
    return `Швеллер ${profile.name ?? m.profileCode} · L=${num(m.end-m.start)} мм`;
  }
  if (kind === "frame" && g.kind === "native") return "Рама";
  const label = (part.detailName || part.name)
    .replace(/\s*·\s*(?:сгон вставки|напорная вставка|над краном вставки)\s*·\s*pump-[12]-.+-\d+\s*$/i, "")
    .replace(/\s*·\s*(?:КИП\s*\d+.*|(?:открыт|закрыт)[а-я]*)$/i, "")
    .trim();
  // A numeric suffix on hardware can be its strength class, not a pump number.
  return g.hardware || /болт|гайк|шайб|шпильк|гровер/i.test(label) ? label : label.replace(/\s*·\s*\d+(?:\.\d+)*$/, "");
}

export function cadComponentRows(instances: CadInstance[], warnings: string[] = []): CadComponentRow[] {
  const groups = new Map<string, CadInstance[]>();
  for (const instance of instances) {
    const owner = instance.subassembly;
    if (!owner?.kind) continue;
    const group = groups.get(owner.id);
    if (group) group.push(instance);
    else groups.set(owner.id, [instance]);
  }
  const rows = new Map<string, CadComponentRow>();
  for (const group of groups.values()) {
    const owner = group[0].subassembly!;
    const local = group.map(part => ({ originalId: part.id, part: { ...part, id: "",
      // Library gasket validation distinguishes seated line parts from stock.
      componentId: part.componentId.startsWith("line-") ? "line-component" : "component", pieceId: undefined,
      name: componentLabel(part, owner.kind!), detailName: componentLabel(part, owner.kind!),
      group: "Комплектующее", specPosition: undefined, subassembly: undefined, hidden: false,
      parameters: part.geometry.kind === "unavailable" ? part.parameters : undefined,
      geometry: componentGeometry(part.geometry),
      transform: localCadTransform(owner.transform, part.transform).map(n => Number(n.toFixed(8))) } }));
    // Ignore source instance IDs, order and editor visibility.
    const sorted = local.map(item => ({ ...item, key: cadSnapshotData([item.part]) }))
      .sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : a.originalId < b.originalId ? -1 : a.originalId > b.originalId ? 1 : 0);
    const pieces = sorted.map(({ part }, index) => ({ ...part, id: `piece-${index + 1}` }));
    const canonical = cadSnapshotData(pieces);
    const key = owner.kind + canonical;
    const row = rows.get(key);
    const occurrence = { id: owner.id, partIds: sorted.map(part => part.originalId) };
    const notes = warnings.filter(warning => warning.startsWith(owner.name + ":"));
    if (row) {
      row.quantity++;
      row.occurrences.push(occurrence);
      row.warnings = [...new Set([...row.warnings, ...notes])];
    }
    else rows.set(key, { kind: owner.kind!, name: owner.name, quantity: 1, instances: pieces, canonical,
      warnings: notes, occurrences: [occurrence] });
  }
  return [...rows.values()];
}

export type CadComponentBuild = Pick<CadComponentRow, "kind" | "name" | "instances" | "warnings" | "occurrences"> & { snapshotKey: string };

export async function cadComponentBuilds(rows: CadComponentRow[]): Promise<CadComponentBuild[]> {
  return Promise.all(rows.map(async row => ({ kind: row.kind, name: row.name, instances: row.instances,
    warnings: row.warnings, occurrences: row.occurrences, snapshotKey: await digestSnapshot(row.canonical) })));
}

export function cadComponentManifest(row: CadComponentRow, key: string): CadManifest {
  if (!/^[a-f0-9]{64}$/.test(key) || cadSnapshotData(row.instances) !== row.canonical) throw new Error("Некорректный снимок комплектующего.");
  return { version: 1, projectId: `cad-component/${row.kind}/${key}`, projectName: row.name,
    projectUpdatedAt: "", sourceFingerprint: "", coordinates: "right-handed-z-up-mm",
    transformConvention: "solidworks-row-axes-metres", instances: structuredClone(row.instances), warnings: [...row.warnings] };
}
const meshHash = (url?: string) => url?.match(/\/model-([a-f0-9]{64})-v1\.stl$/)?.[1];
const smartStandHashes = new Set(Object.values(smartStands.assets).map(stand => stand.sourceHash));

/** Snapshot only: never rebuild, follow connections, recenter, or auto-layout here. */
export function coreCreateCadManifest(project: ProjectConfig): CadManifest {
  const assembly = (project.entities["station-model"] as ModelEntity)?.editor?.assembly;
  const settings = project.entities["station-settings"] as SettingsEntity | undefined;
  return { version: 1, projectId: project.project.id, projectName: project.project.name, projectUpdatedAt: project.project.updatedAt,
    coordinates: "right-handed-z-up-mm", transformConvention: "solidworks-row-axes-metres", sourceFingerprint: assembly?.sourceFingerprint ?? "",
    ...cadContents(assembly, (project.entities["station-spec"] as SpecEntity)?.items,
      settings?.stationType, (project.entities["station-dn"] as DnEntity)?.collectorMaterial, settings?.cabinetSeparate === true) };
}

export function cadContents(assembly?: Assembly | null, spec: SpecItem[] = [], stationType?: SettingsEntity["stationType"], stationMaterial?: string | null, cabinetSeparate = assembly?.separateCabinetEquipmentId !== undefined): Pick<CadManifest, "instances" | "warnings"> {
  if (!assembly?.components.length) throw new Error("Сначала соберите установку в 3D-редакторе.");
  assembly = removeSeparateCabinet(removeLegacyFireRelayModels(assembly, spec), cabinetSeparate, spec);
  assembly = removeNonFireReonControls(assembly, stationType, spec);
  const instances: CadInstance[] = [], warnings = new Set<string>();
  const ids = new Set<string>();
  const positions = new Map<string, string | null>();
  const components = new Map(assembly.components.map(c => [c.id, c]));
  const ownerOf = (c: Component, part: string, geometry: CadGeometry): Component | undefined => {
    if (c.collector) {
      // Mounting a device on a collector does not make it a fabrication part.
      // Ports identify the welded branches/sgons and their flange ends; caps
      // and other removable accessories remain in the station assembly.
      const t = c.collector.template;
      const roots = (t.ports ?? []).map(p => p.id.startsWith("network-") ? `end-${p.id.slice(8)}`
        : p.id.startsWith("instrument") ? p.id : `branch-${p.id}`);
      return part === "main" || t.branches.some(b => b.id === part) || roots.some(root =>
        part === root || ["collar", "looseFlange", "weldFlange"].some(kind => part === `${root}-${kind}`)) ? c : undefined;
    }
    if (c.insertion || c.channelFrame || c.kind === "frame" && geometry.kind === "native") return c;
    // Loose flanges can also be represented as separate seated line components.
    if (!/looseFlange$/.test(c.line?.role ?? "")) return;
    const seen=new Set([c.id]), pending=[c.id], owners=new Set<Component>();
    while (pending.length) {
      const id=pending.pop()!;
      for (const j of assembly.lineJoints ?? []) {
        const next=j.a.componentId===id?j.b.componentId:j.b.componentId===id?j.a.componentId:undefined;
        if (!next || seen.has(next)) continue;
        seen.add(next); const target=components.get(next);
        if (target?.collector || target?.insertion) owners.add(target);
        else if (target?.shape?.kind==="collar") pending.push(next);
      }
    }
    return owners.size===1 ? [...owners][0] : undefined;
  };
  for (const row of spec) {
    if (row.equipmentId) positions.set(row.equipmentId, positions.has(row.equipmentId) ? null : row.position);
  }
  const add = (c: Component, part: string, geometry: CadGeometry, poses: Pose[] = [], hidden = false, name = c.name, equipmentId = c.equipmentId) => {
    const id = JSON.stringify([c.id, part]);
    if (ids.has(id)) throw new Error(`Повторный идентификатор детали: ${c.name}`);
    ids.add(id);
    const circuit = /^pump-([12])-/.exec(c.id)?.[1];
    const role = c.line?.role ?? "";
    const valve = !c.valveControl && !c.fastener && (/^(primary|secondary)(SuctionValve|DischargeValve|CheckValve)$/.test(role) || /затвор|клапан обратный/i.test(c.name));
    const sealOrHardware = !!c.fastener || /прокладк|шайб|уплотнител/i.test(name) || /gasket/i.test(role);
    const pipe = !sealOrHardware && ["tube","insertion-nipple","collector-main","collector-branch"].includes(geometry.kind);
    const fitting = !valve && !sealOrHardware && (pipe || c.kind==="pipe" || ["elbow","collar","flange","reducer-outline"].includes(geometry.kind) || /^(?:труба|патрубок)|воротник|фланец|переход (?:концентр|эксцентр)/i.test(name));
    const grade = /AISI\s*\d+|нерж[а-я]*|stainless|Ст(?:аль)?\.?\s*(?:20|3)(?!\d)|09Г2С|(?:12|08)Х18Н\d+Т?|углеродист[а-я]*|carbon steel/i.exec(name)?.[0] ?? c.insertion?.template.source?.material ?? c.ports?.find(p=>p.material)?.material ?? stationMaterial;
    const metal = /aisi|нерж|stainless|12х18|08х18/i.test(grade ?? "");
    const steel = /ст(?:аль)?\.?\s*(?:20|3)|st20|09г2с|углеродист|carbon/i.test(grade ?? "");
    const preferred = stationType === "fire" || stationType === "combined" && c.line?.circuit !== 2 ? "red" : "blue";
    const selected = /красн/i.test(c.name) ? "red" : /син(?:ий|яя|ее|его)/i.test(c.name) ? "blue" : undefined;
    const galvanized = (geometry.kind === "native" || geometry.kind === "smart-drilled-stand")
      && typeof geometry.hash === "string" && smartStandHashes.has(geometry.hash)
      || geometry.kind === "flange" && typeof geometry.stampedHash === "string" && stampedPart({kind:"flange", stampedHash:geometry.stampedHash})?.finish === "galvanized";
    const appearance = galvanized ? "metal" : c.channelFrame ? c.frameColor ?? "blue" : c.tankMount?.role === "tank" ? "blue" : valve && !/латун/i.test(c.name) ? selected ?? preferred : fitting ? metal ? "metal" : steel ? "red" : undefined : undefined;
    if (valve && selected && selected !== preferred) warnings.add(`${c.name}: в сборке сохранено выбранное спецификацией исполнение другого цвета.`);
    const dims = geometry.kind === "collector-branch" ? geometry.branch as CadGeometry : geometry;
    let detailName = name || c.name;
    const num=(n:number,precision=3)=>String(Number(n.toFixed(precision))).replace(".",",");
    if (geometry.kind === "elbow" && typeof dims.outerMm === "number" && typeof dims.innerMm === "number" &&
        typeof dims.bendRadiusMm === "number" && typeof dims.bendAngleDeg === "number") {
      const material = grade === "st20" ? "Ст20" : grade === "aisi304" ? "AISI 304" : grade;
      detailName = `Отвод ${num(dims.bendAngleDeg,6)}° Ø${num(dims.outerMm)}×${num((dims.outerMm-dims.innerMm)/2)} мм R${num(dims.bendRadiusMm)} мм${material ? " · "+material : ""}`;
    } else if (pipe && typeof dims.outerMm==="number" && typeof dims.innerMm==="number") {
      detailName = `${detailName} Ø${num(dims.outerMm)}×${num((dims.outerMm-dims.innerMm)/2)} мм`;
      const length=dims.lengthMm ?? dims.blankLengthMm;
      if(typeof length==="number")detailName+=` L=${num(length)} мм`;
    }
    const owner=ownerOf(c,part,geometry);
    instances.push({ id, componentId: c.id, pieceId: (c.collector || c.insertion || c.channelFrame) && part ? part : undefined, name: detailName, detailName, appearance, material: galvanized ? "Оцинкованная сталь" : fitting ? grade ?? undefined : undefined,
      subassembly: owner ? {id:owner.id,name:owner.name,transform:cadTransform(owner),
        kind:owner.collector ? "collector" : owner.insertion ? "insertion" : owner.channelFrame ? "channel-frame" : "frame"} : undefined,
      specPosition: c.line?.specPosition ?? c.instrumentMount?.specPosition ?? c.tankMount?.specPosition ?? /^spec-(.+?)-equipment:/.exec(c.id)?.[1] ?? positions.get(equipmentId ?? "") ?? undefined,
      group: c.line ? `Контур ${c.line.circuit} · ${c.line.pumpId} · ${c.line.side === "suction" ? "всасывание" : "нагнетание"}` : c.instrumentMount?.parentId ?? c.tankMount?.parentId ?? c.valveControl?.parentId ?? (circuit ? `Контур ${circuit}` : c.name),
      parameters: c.parameters,
      equipmentId, transform: cadTransform(c, ...poses), hidden: c.hidden || hidden, geometry });
  };
  const shape = (c: Component, p: InsertionPiece, hidden = false) => {
    const s = p.shape;
    if (c.insertion && p.id === "sensor-nipple" && s.kind === "tube" && p.fidelity !== "missing") {
      const tankOutlet = p.ports?.some(port => port.purpose === "tank" && port.dn === 25);
      add(c, p.id, { ...s, kind: "insertion-nipple", ...(tankOutlet ? { dn: 25 } : {}) }, [p], hidden, p.name, p.componentId);
    } else if(s.kind==="flange" && s.stampedHash) {
      const stock=stampedPart(s);
      add(c,p.id,stock ? {...s} : {kind:"unavailable",reason:stampMissing},[p],hidden,stock?.name??p.name,p.componentId===c.id?c.equipmentId:p.componentId);
    } else if (s.kind === "mesh" && s.modelHash && p.fidelity !== "missing" && (p.fidelity !== "outline" || threadedLineLayouts.some(row=>row.sourceHash===s.modelHash&&row.equipmentId===(p.componentId===c.id?c.equipmentId:p.componentId)))) {
      const layout=threadedLineLayouts.find(row=>row.sourceHash===s.modelHash&&row.equipmentId===(p.componentId===c.id?c.equipmentId:p.componentId));
      if(layout)warnings.add(`${p.name}: ${layout.note}`);
      add(c, p.id, { kind: "native", hash: s.modelHash, ...(layout?{source:layout.source,modelNote:layout.note}:{}) }, [p, { position: s.modelPosition ?? zero, rotation: s.modelRotation ?? zero }], hidden, p.name, p.componentId===c.id?c.equipmentId:p.componentId);
    } else if (p.fidelity !== "missing" && cadLayoutGeometry(s)) {
      const layout=cadLayoutGeometry(s)!;
      warnings.add(`${p.name}: ${layout.note}`);
      add(c,p.id,{...layout.geometry,modelNote:layout.note},[p],hidden,p.name,p.componentId===c.id?c.equipmentId:p.componentId);
    } else if (["marker", "reducer-outline"].includes(s.kind) || p.fidelity === "missing" || p.fidelity === "outline") {
      add(c, p.id, { kind: "unavailable", shape: s, reason: "Для детали задана только условная геометрия." }, [p], hidden, p.name,p.componentId===c.id?c.equipmentId:p.componentId);
    } else {
      if (s.thread) warnings.add("Резьба собственных деталей передаётся номинальной поверхностью без винтового профиля.");
      // Earlier STEP imports could produce the complementary bend angle in SOLIDWORKS.
      const geometry = s.kind === "elbow" ? { ...s, fabricationRevision: "solidworks-elbow-v2" } : { ...s };
      add(c, p.id, geometry, [p], hidden, p.name, p.componentId===c.id?c.equipmentId:p.componentId);
    }
  };
  for (const c of assembly.components) {
    if (/fasteners-(bolts|studs|nuts|washers)$/.test(c.line?.role ?? "")) continue; // BOM rows, not physical instances.
    if (c.orphaned) warnings.add(`${c.name}: элемент оставлен в компоновке после изменения спецификации.`);
    if ((c.kind === "pump" || c.sourceKey?.startsWith("pump:")) && preparedPumpCadIsNonRoundVariant(c.equipmentId)) {
      warnings.add(`${c.name}: ${PUMP_ROUND_FLANGE_REQUIRED}`);
      add(c, "", { kind: "unavailable", reason: PUMP_ROUND_FLANGE_REQUIRED });
      continue;
    }
    if(c.channelFrame){
      const g=c.channelFrame;
      for(const m of g.members)add(c,m.id,{kind:"channel-member",section:channelSection(g.profile,16),member:m,profile:g.profile,holes:g.holes.filter(h=>h.memberId===m.id&&h.valid)},[],c.channelFrameAssembly?.hiddenPieceIds.includes(m.id)??false,`${m.name} · ${g.profile.name} · L=${(m.end-m.start).toFixed(1)} мм`);
      if(g.holes.some(h=>!h.valid))warnings.add(`${c.name}: неподтверждённые отверстия не вырезаны в CAD.`);
      continue;
    }
    if(c.frameDrilling?.holes.length) {
      const hash = c.cadSource?.hash ?? meshHash(c.meshUrl);
      if (c.frameDrilling.normal === "-x" && hash && smartStandHashes.has(hash)) {
        add(c, "", {kind:"smart-drilled-stand", hash, holes:c.frameDrilling.holes.map(h => ({point:h.point, diameter:h.diameter}))});
        continue;
      }
      warnings.add(`${c.name}: в CAD передаётся исходная заготовка без монтажных отверстий; отверстия показаны в 3D-редакторе и сохранены в расчёте рамы.`);
    }
    if(c.frameProfile){
      add(c, "", { kind: "frame-profile", lengthMm: c.frameProfile.length, slots: frameProfileSlots(c.frameProfile),
        ...(c.frameProfile.roundHoles?.length?{roundHoles:c.frameProfile.roundHoles}:{}) });
      continue;
    }
    if(c.supportFittings){
      for(const p of supportFittingPieces(c.supportFittings))add(c,p.id,p.geometry,[{position:p.position,rotation:p.rotation}],false,p.part.name,p.part.id);
      warnings.add("Гроверы виброопор показаны сжатыми кольцами без разреза; резьба номинальная.");continue;
    }
    if(c.frameHardware){
      if(c.frameHardware.previewOnly){
        warnings.add("Крепёж насосов по справочным точкам STEP или размерного листа показан в редакторе. Для передачи в CAD подтвердите привязку сверления рамы.");
        continue;
      }
      const b=c.frameHardware,seat=frameBoltSeat(b);
      const shape=fastenerShapes.rows.find(r=>r.d===b.diameter);
      const dims=shape?[shape.flats,shape.head,shape.washerInner,shape.washerOuter]:b.diameter===6?[10,4,6.4,12]:undefined;
      if(!dims){add(c,"",{kind:"unavailable",reason:"Не определена форма головки крепежа рамы."});continue;}
      b.centers.forEach((p,i)=>{
        const emit=(id:"bolt"|"washer"|"rivet"|"nut",x:number,geometry:CadGeometry,rotation:Vec3=zero,suffix="")=>{
          const part=b.parts?.[id];
          const name=part?.name??({bolt:`Болт M${b.diameter}×${b.length}`,washer:`Шайба M${b.diameter}`,rivet:`Гайка-заклёпка M${b.diameter}`,nut:`Гайка M${b.diameter}`})[id];
          add(c,`${i}/${id}${suffix}`,geometry,[{position:[p[0]+x,p[1],p[2]],rotation}],false,name,part?.id);
        };
        emit("bolt",seat,{kind:"rod",lengthMm:b.length,outerMm:b.diameter,headMm:dims[1],flatsMm:dims[0],hardware:"bolt",nominalMm:b.diameter},[0,0,180]);
        if(b.washer)emit("washer",seat-b.washer,{kind:"tube",lengthMm:b.washer,outerMm:b.washerOuterMm??dims[3],innerMm:dims[2],hardware:"washer",nominalMm:b.diameter});
        if(b.joint==="through"){
          emit("washer",-b.sheet-b.washer,{kind:"tube",lengthMm:b.washer,outerMm:b.washerOuterMm??dims[3],innerMm:dims[2],hardware:"washer",nominalMm:b.diameter},zero,"-bottom");
          emit("nut",-b.sheet-b.washer-b.nut!,{kind:"hex",lengthMm:b.nut!,flatsMm:dims[0],innerMm:b.diameter,hardware:"nut",nominalMm:b.diameter});
        }else emit("rivet",0,{kind:"rivet-nut",headLengthMm:b.head,headOuterMm:b.headDiameter,bodyLengthMm:b.sheet+b.tail,bodyOuterMm:b.hole,innerMm:b.diameter,hardware:"rivet-nut",nominalMm:b.diameter});
      });
      warnings.add(b.joint==="through"?"Крепёж рамы: резьба показана номинальной поверхностью.":"Крепёж рамы: резьба и деформированная часть гаек-заклёпок показаны условно.");continue;
    }
    if (c.chlftReferenceHash) {
      add(c, "", { kind: "unavailable", reason: "В 3D использован STEP типоразмера с привязкой к размерам исполнения. Для CAD-сборки требуется соответствующий STEP этого исполнения." });
      continue;
    }
    const hash = c.cadSource?.hash ?? meshHash(c.meshUrl);
    if (c.sourceKey === "cabinet-envelope" && !hash) {
      add(c, "", { kind: "unavailable", reason: "Для корпуса ШУ задан габарит. Требуется точная CAD-модель." }); continue;
    }
    if (hash) {
      if (c.kind === "pump" && onisMvCadSource(c.equipmentId, hash)) warnings.add(`${c.name}: ${c.sourceNote}`);
      if (c.kind === "pump" && cdm15_6CadSource(c.equipmentId, hash)) warnings.add(`${c.name}: ${CDM15_6_CAD_NOTE}`);
      const manual = c.sourceKey === "manual";
      const preparedNote = c.kind === "pump" || c.sourceKey?.startsWith("pump:") || manual ? preparedPumpCadExportNote(c.equipmentId, hash, manual) : undefined;
      if (preparedNote) warnings.add(`${c.name}: ${preparedNote}`);
      const mesh=c.shape?.kind==="mesh" && c.shape.modelHash===hash ? c.shape : undefined;
      add(c, "", { kind: "native", hash, ...(c.cadSource ? { source: c.cadSource.path } : {}) },mesh?[{position:mesh.modelPosition??zero,rotation:mesh.modelRotation??zero}]:[]); continue;
    }
    if (c.tankMount?.role === "tank" && c.tankMount.volume === 8 && !c.meshUrl && c.bounds) {
      const diameter=c.bounds[3]-c.bounds[0],height=c.bounds[5]-c.bounds[2];
      const note="Габаритная компоновочная модель бака WAV 8 по размерам редактора; форма днищ и местные детали упрощены.";
      warnings.add(`${c.name}: ${note}`);
      add(c,"",{kind:"tank-envelope",diameterMm:diameter,heightMm:height,modelNote:note});
    } else if (c.fastener) {
      const b = c.fastener, d = b.dimensions;
      for(const issue of b.issues) if(issue.startsWith("Штампованный фланец:")) warnings.add(issue);
      if (b.status !== "ready" || !d) { add(c, "", { kind: "unavailable", reason: b.issues.join(" ") || "Крепёж не рассчитан." }); continue; }
      warnings.add("Резьба крепежа передаётся номинальной поверхностью без винтового профиля.");
      const protrusion = d.ends === 2 ? (d.length - b.grip - 2 * (d.nut + d.washer)) / 2 : 0;
      const start = d.ends === 2 ? -(d.nut + d.washer + protrusion) : 0;
      b.centers.forEach((p, i) => {
        const emit = (role: string, x: number, g: CadGeometry) => {
          const type=role==="rod"?"rod":role.startsWith("washer")?"washer":"nut";
          const h=b.hardware?.[type];
          add(c, `${i + 1}/${role}`, {...g,hardware:type==="rod"?(d.ends===1?"bolt":"stud"):type,nominalMm:d.diameter},
            [{position:[x,p[1],p[2]],rotation:zero}],false,h?.name??`${({rod:d.ends===1?"Болт":"Шпилька",washer:"Шайба",nut:"Гайка"})[type]} М${d.diameter}`,h?.id);
        };
        emit("rod", start, { kind: "rod", lengthMm: d.length, outerMm: d.diameter, headMm: d.ends === 1 ? d.head : 0, flatsMm: d.flats });
        (d.ends === 2 ? [-d.washer, b.grip] : [b.grip]).forEach((x, j) => {
          emit(`washer-${j}`, x, { kind: "tube", lengthMm: d.washer, outerMm: d.washerOuter, innerMm: d.washerInner });
          emit(`nut-${j}`, j === 0 && d.ends === 2 ? -d.washer - d.nut : b.grip + d.washer,
            { kind: "hex", lengthMm: d.nut, flatsMm: d.flats, innerMm: d.diameter,
              seatAtEnd: j === 0 && d.ends === 2, maxNutMm:(d.length-b.grip)/d.ends-d.washer });
        });
      });
    } else if (c.collector) {
      const { template: t, hiddenPieceIds } = c.collector;
      for (const issue of t.issues) warnings.add(`${c.name}: ${issue}`);
      add(c, "main", !t.main ? { kind: "unavailable", reason: "Нет геометрии магистрали." } : { kind: "collector-main", ...t.main, branches: t.branches }, [], hiddenPieceIds.includes("main"), `Труба — ${c.name}`, t.main?.componentId);
      for (const b of t.branches) {
        if (b.thread) warnings.add("Резьба собственных деталей передаётся номинальной поверхностью без винтового профиля.");
        add(c, b.id, !t.main ? { kind: "unavailable", reason: "Не заданы размеры магистрали для посадки патрубка." } : { kind: "collector-branch", main: t.main, branch: b }, [], hiddenPieceIds.includes(b.id),b.name,b.componentId);
      }
      for (const p of t.pieces) shape(c, p, hiddenPieceIds.includes(p.id));
      for (const assumption of t.assumptions) warnings.add(`${c.name}: ${assumption}`);
    } else if (c.insertion) {
      const g = c.insertion.template.geometry, takeoff = insertionTakeoff(g);
      const hasTank = insertionTankOutlet(g);
      if (!g.pieces.length) add(c, "", { kind: "unavailable", reason: "Не определён состав вставки." });
      for (const p of g.pieces) {
        const hidden = c.insertion.hiddenPieceIds.includes(p.id);
        if (takeoff && (p === takeoff.pipe || p === takeoff.nipple)) {
          const { main, branch, pose } = takeoff;
          const geometry = p === takeoff.pipe ? { kind: "collector-main", ...main, branches: [branch], role: "insertion-base" }
            : { kind: "collector-branch", main, branch };
          add(c, p.id, geometry, [pose], hidden, p.name, p.componentId);
          if (p === takeoff.nipple && branch.thread) warnings.add("Резьба собственных деталей передаётся номинальной поверхностью без винтового профиля.");
        } else if (hasTank && (p.id === "base" || p.id === "sensor-nipple")) {
          add(c, p.id, { kind: "unavailable", reason: "Недостаточно размеров для седловой врезки DN25." }, [p], hidden, p.name, p.componentId);
        } else shape(c, p, hidden);
      }
      if (c.insertion.template.geometry.kind === "elevation") for (const warning of c.insertion.template.warnings) warnings.add(`${c.name}: ${warning}`);
      for (const issue of c.insertion.template.issues) warnings.add(`${c.name}: ${issue}`);
    } else if (c.shape) {
      shape(c, { id: "body", name: c.name, componentId: c.id, role: "body", auxiliary: false, position: zero, rotation: zero,
        ports: [], source: c.sourceNote, fidelity: c.line?.fidelity ?? "parametric", shape: c.shape });
    } else if (c.kind === "pipe" && !c.routing) {
      if (!c.parameters.wallThickness) { add(c, "", { kind: "unavailable", reason: "Не задана толщина стенки трубы." }); continue; }
      const s: InsertionShape = { kind: "tube", lengthMm: c.parameters.length, outerMm: c.parameters.diameter,
        innerMm: c.parameters.diameter - 2 * c.parameters.wallThickness };
      add(c, "", { ...s }, [{ position: [-c.parameters.length / 2, 0, 0], rotation: zero }]);
    } else {
      // Frame/envelope dimensions cannot stand in for an actual fabrication model.
      add(c, "", { kind: "catalogue", equipmentId: c.equipmentId ?? "", parameters: c.parameters, ...(c.routing ? { routing: c.routing } : {}) });
    }
  }
  if (!instances.length) throw new Error("В компоновке нет физических деталей для сохранения.");
  return structuredClone({ instances, warnings: [...warnings] });
}

export const cadJobActive = (job: CadJob | null) => job?.status === "queued" || job?.status === "building";
export const cadReady = (job: CadJob | null, key: string | null) => !!key && job?.snapshotKey === key && !job.staleReason &&
  (job.status === "completed" || job.status === "partial") && job.completed > 0;

function libraryLineGasket(part: CadInstance): boolean {
  if (part.group !== "Комплектующее" || part.subassembly || !part.componentId.startsWith("line-")) return false;
  const g = part.geometry;
  return gasketModels.some(model => model.equipmentId === part.equipmentId && (
    g.kind === "catalogue" && Math.abs(Number((g.parameters as Record<string, unknown>)?.length) - model.dimensions.lengthMm) < .035 ||
    g.kind === "tube" && Object.entries(model.dimensions).every(([key, value]) => typeof g[key] === "number" && Math.abs((g[key] as number) - value) < .035)
  ));
}

export function cadSnapshotData(instances: CadInstance[]) {
  // Visibility is captured at build time. Camera, selection and display states do not invalidate the build.
  const input = instances.map(p => ({ id: p.id, equipmentId: p.equipmentId, name: p.name, group: p.group,
    subassembly: p.subassembly && { id: p.subassembly.id, name: p.subassembly.name, transform: p.subassembly.transform },
    specPosition: p.specPosition, transform: p.transform, parameters: p.parameters, geometry: p.geometry, detailName:p.detailName, appearance:p.appearance, material:p.material,
    // This source-specific library decision changes the resulting document;
    // ordinary line/stock scene IDs remain outside component identity.
    libraryVariant: libraryLineGasket(p) ? "line-gasket" : undefined }))
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return stableCadData(input);
}

function stableCadData(input: unknown): string {
  return JSON.stringify(input, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value);
}

export const snapshotKey = (instances: CadInstance[]) => digestSnapshot(cadSnapshotData(instances));

export async function digestSnapshot(canonical: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

export function createCadManifest(...args:Parameters<typeof coreCreateCadManifest>):ReturnType<typeof coreCreateCadManifest>{return engineeringOperation("createCadManifest",coreCreateCadManifest,args);}
registerOperation("createCadManifest",["project"],coreCreateCadManifest);
