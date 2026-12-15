import type { AssemblyComponent } from "./suction-catalog";
import type { InsertCatalog } from "./component-insert-calculations";
import { generateInsertCalculations } from "./component-insert-calculations";
import type { InsertGeometryContext } from "./model-editor/insertion-template";
import type { LineGeometry } from "./model-editor/line-types";
import type { InsertionShape } from "./model-editor/insertion-types";
import { stampedShape, stampMissing } from "./model-editor/stamped-flanges";
import type { Port } from "./model-editor/model";
import { field, number, itemDn } from "./line-spec-parts";
import valveDimensions from "./suction-fasteners.json";
import gasketModels from "../data/line-gasket-models.json";
import { gasketPressures } from "./sealing-selection";
import reonModels from "../data/reon-valve-models.json";
import { isReonButterfly } from "./reon-valves";
import valveModels from "../data/line-valve-models.json";
import checkValveModels from "../data/check-valve-models.json";
import threadedLineMounts from "../data/threaded-line-mounts.json";
import type { Bounds, Vec3 } from "./model-editor/model";
import { vibrationExecutions } from "./vibration-dimensions";
import { eccentricOffset } from "./model-editor/eccentric-offset";
import { threadEndMount } from "./model-editor/thread-end-mount";
import { ldPrideBallValveModel } from "./ld-pride-ball-valves";

const positive = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

type ThreadedLineMount = {
  equipmentId: string;
  source: string;
  lengthMm: number;
  threads: [{ designation: string; gender: "male" | "female"; depthMm?: number }, { designation: string; gender: "male" | "female"; depthMm?: number }];
  meshHash?: string;
  cadPath?: string;
  bounds?: Bounds;
  position?: Vec3;
  rotation?: Vec3;
  fidelity?: "outline";
  outlineOuterMm?: number;
  outlineInnerMm?: number;
  notes?: string[];
};

const threadedMounts = new Map((threadedLineMounts as unknown as ThreadedLineMount[]).map(mount => [mount.equipmentId, mount]));

function applyThreadedMount(result: LineGeometry, mount: ThreadedLineMount): LineGeometry {
  const length = mount.lengthMm;
  const hasMesh = mount.meshHash && mount.bounds && mount.position && mount.rotation;
  const fidelity = hasMesh && mount.fidelity !== "outline" ? "cad" : "outline";
  const shape: InsertionShape = hasMesh ? {
    kind: "mesh", meshUrl: `/model-assets/model-${mount.meshHash}-v1.stl`, modelHash: mount.meshHash,
    meshBounds: mount.bounds, modelPosition: mount.position, modelRotation: mount.rotation,
  } : mount.outlineOuterMm && mount.outlineInnerMm ? {
    kind: "tube", lengthMm: length, outerMm: mount.outlineOuterMm, innerMm: mount.outlineInnerMm,
  } : { kind: "marker", lengthMm: length };
  const ports: Port[] = mount.threads.map((thread, index) => ({
    id: index ? "right" : "left", point: [index ? length : 0, 0, 0], axis: [index ? 1 : -1, 0, 0], up: [0, 0, 1],
    connection: "threaded", dn: result.dn, pn: result.pn, plane: "thread-reference", purpose: "connection",
    thread: thread.designation, gender: thread.gender, threadDepthMm: thread.depthMm,
    provisional: true, source: mount.source,
  }));
  const issues = [...mount.notes ?? []];
  if (fidelity !== "cad" && !hasMesh) issues.push("Использованы размерные базы по чертежу. Точная 3D-модель корпуса не привязана.");
  if (ports.some(port => !positive(port.threadDepthMm))) issues.push("Предел захода одного или обоих резьбовых концов не подтверждён.");
  const cadSource = fidelity === "cad" && mount.cadPath && mount.meshHash ? { path: mount.cadPath, hash: mount.meshHash } : undefined;
  const radius = !hasMesh && mount.outlineOuterMm ? mount.outlineOuterMm / 2 : undefined;
  const bounds: Bounds | undefined = radius ? [0, -radius, -radius, length, radius, radius] : undefined;
  return { ...result, kind: "threaded-catalog-fitting", length, shape, fidelity, bounds, source: mount.source, issues, ports, cadSource };
}

/** Read the selected row, never select a replacement by name, DN or price. */
export function lineGeometry(item: AssemblyComponent, catalog: InsertCatalog, context: InsertGeometryContext): LineGeometry {
  const part = catalog.parts.find(p => p.id === item.id), flange = context.flanges[item.id], cad = context.models[item.id];
  const get = (pattern: RegExp) => number(field(item, pattern));
  const source = part ? Object.values(part.dimensionSources).join("; ") || part.source : `Каталог: ${item.id}`;
  const result: LineGeometry = { equipmentId: item.id, revision: catalog.version, source, length: null, ports: [], fidelity: "missing", issues: [], kind: part?.kind, dn: itemDn(item) ?? undefined, pn: get(/^PN$/i) ?? undefined };
  const mountId = item.catalogId === "шаровые-краны" ? ldPrideBallValveModel(item, result.dn)?.equipmentId : item.id;
  const mount = mountId ? threadedMounts.get(mountId) : undefined;
  if (mount) return applyThreadedMount(result, mount);
  const vibrations = vibrationExecutions(item);
  if (vibrations.length) {
    result.kind = "vibration-compensator";
    result.vibrationModels = vibrations.map(execution => {
      const confirmed = execution.status === "confirmed";
      const cad = confirmed ? execution.cad : undefined;
      const length = confirmed ? cad?.lengthMm ?? execution.lengthMm! : null;
      const provisional = Boolean(cad && Math.abs(cad.lengthMm - execution.lengthMm!) > .01);
      const [centerY, centerZ] = cad?.center ?? [0,0];
      const offset: Vec3 = cad ? [-cad.planesMm[0], -centerY, -centerZ] : [0,0,0];
      return { pn: execution.pn, length, provisional, cadSource: cad ? {path: cad.source, hash: cad.sourceHash} : undefined, source: `${execution.source}${cad ? `; STEP: ${cad.source}; проверены уплотнительные торцы` : ""}`,
        fidelity: cad ? "cad" as const : "missing" as const,
        shape: cad ? { kind: "mesh" as const, meshUrl: `/model-assets/model-${cad.sourceHash}-v1.stl`, modelHash: cad.sourceHash, meshBounds: cad.bounds as Bounds, modelRotation: [0,0,0] as Vec3, modelPosition: offset }
          : length ? { kind: "marker" as const, lengthMm: length } : undefined,
        bounds: cad ? cad.bounds.map((value, i) => value + offset[i % 3]) as Bounds : length ? [0,-8,-8,length,8,8] as Bounds : undefined,
        issues: [...(!confirmed ? [execution.reason, "Неизвестна монтажная длина выбранного исполнения"] : !cad ? [execution.reason, "Монтажная длина подтверждена; точная геометрия корпуса отсутствует"] : []),
          ...(provisional ? [execution.reason] : []),
          ...(cad?.flangeClockingDiffers ? ["Отверстия двух фланцев на исходном STEP развернуты друг относительно друга. Крепёж проверяется по каждому ответному фланцу."] : []),
          ...(execution.separateGasket === false && execution.sealingSource ? [execution.sealingSource] : [])] };
    });
    // Selection must happen later using the row's selected PN. Never publish
    // PN16 geometry as a generic body for an unresolved PN25 price execution.
    return result;
  }
  const legacyDn = Number(item.id.match(/^suction-table:ff-(\d+)$/)?.[1]);
  if (legacyDn) {
    result.dn = legacyDn;
    // The legacy price row has no length. Reuse the existing engineering calculation,
    // and let the assembly choose only a variant with its exact selected end parts.
    result.insertionBodies = generateInsertCalculations({ dnFrom: legacyDn, dnTo: legacyDn, materials: ["aisi304", "st20"], withSensorNipple: false, includeEccentric: false }, catalog)
      .filter(r => r.geometry === "straight").flatMap(r => {
        const pipe = catalog.parts.find(p => p.id === r.bom.find(b => b.role === "base")?.componentId);
        const left = r.bom.find(b => b.role === `left-${r.leftConnection}`)?.componentId;
        const right = r.bom.find(b => b.role === `right-${r.rightConnection}`)?.componentId;
        const al = r.configuration.axialLeftMm, ar = r.configuration.axialRightMm;
        if (!pipe || !left || !right || !positive(r.pn) || !positive(r.baseLengthMm) || !positive(pipe.outerDiameter) || !positive(pipe.wallThickness)
          || pipe.wallThickness * 2 >= pipe.outerDiameter || al === null || ar === null || al < 0 || ar < 0) return [];
        return [{ leftPartId: left, rightPartId: right, pipeId: pipe.id, pn: r.pn, material: r.material, length: r.baseLengthMm,
          outer: pipe.outerDiameter, wall: pipe.wallThickness, leftAxial: al, rightAxial: ar,
          source: `Расчёт геометрии вставки ${r.name}; основа ${pipe.id}; ${r.dimensions.filter(d => /Длина трубы|Осевая добавка|наружный диаметр|толщина стенки/.test(d.name)).map(d => `${d.name}: ${d.value} ${d.unit}; ${d.source ?? ""}`).join("; ")}`,
          issues: r.warnings }];
      });
  }
  let shape: InsertionShape | undefined;
  const length = part?.kind === "reducer" ? part.lengthMm : part?.lengthMm ?? get(/^(?:Строительная длина|Длина|Длина изделия|Длина вставки|L), мм$/i);
  const outer = part?.outerDiameter ?? get(/^(?:Наружный диаметр|Диаметр), мм$/i);
  const wall = part?.wallThickness ?? get(/^Толщина(?: стенки| 1)?, мм$/i);
  const inner = positive(outer) && positive(wall) ? outer - 2 * wall : get(/^Внутренний диаметр, мм$/i);
  if (positive(outer)) result.outerDiameter = outer;
  if (positive(wall)) result.wall = wall;
  result.length = length;
  const reonSeries = isReonButterfly(item) ? "RSV811" : item.id.startsWith("reon:rsv30red-t-") ? "RSV30RED-T"
    : item.id.startsWith("reon:rsv32-t-") ? "RSV32-T" : null;
  const reon = reonModels.rows.find(model => model.series === reonSeries && model.dn === result.dn);
  if (reon) {
    result.valveModels = [{
      drive: reon.drive, series: reon.series, source: `${reonModels.source} • ${"modelSeries" in reon ? `${reon.modelSeries} для ${reon.series}` : reon.series} DN${reon.dn}`,
      cadSource: {path: reon.source, hash: reon.sourceHash}, length: reon.length, catalogLength: reon.catalogLength,
      shape: {kind: "mesh", meshUrl: reon.meshUrl, modelHash: reon.sourceHash, meshBounds: reon.bounds as Bounds,
        modelPosition: reon.position as Vec3, modelRotation: reon.rotation as Vec3},
    }];
  } else if (reonSeries) {
    result.issues.push(`Не опубликован STEP для РЕОН ${reonSeries} DN${result.dn}`);
  }
  const series = /\b017W\b(?!\.)/.test(item.family) ? "017W" : /010[СC]/i.test(item.family) ? "010C" : /\b012F\b/i.test(item.family) ? "012F" : null;
  if (series && ["затворы", "обратные-клапаны"].includes(item.catalogId)) {
    const original = checkValveModels.rows.find(m => m.series === series && m.dn === result.dn && (!m.componentId || m.componentId === item.id));
    const matches = original ? [original] : valveModels.rows.filter(m => m.series === series && m.dn === result.dn);
    if (matches.length) result.valveModels = matches.map(m => ({
      drive: m.drive, series: m.series, source: m.source, length: m.length, catalogLength: m.catalogLength,
      cadSource: { path: m.source, hash: m.sourceHash },
      flowDirection: "flowDirection" in m && m.flowDirection === "left-to-right" ? "left-to-right" as const : undefined,
      shape: { kind: "mesh", meshUrl: `/model-assets/model-${m.sourceHash}-v1.stl`, modelHash: m.sourceHash, meshBounds: m.bounds as Bounds, modelPosition: m.position as Vec3, modelRotation: m.rotation as Vec3 },
    }));
  }
  if (part?.kind === "pipe" || part?.kind === "nipple" || part?.kind === "threadEnd") {
    if (positive(length) && positive(outer) && positive(inner) && inner < outer) {
      shape = { kind: "tube", lengthMm: length, outerMm: outer, innerMm: inner }; result.wall = (outer - inner) / 2;
    } else result.issues.push(...(!positive(wall) ? ["Не задана толщина стенки"] : []));
  } else if (part?.kind === "reducer") {
    if (positive(length) && positive(outer) && positive(part.outerDiameterSmall)) {
      shape = { kind: "reducer-outline", lengthMm: length, outerMm: outer, innerMm: positive(inner) ? inner : undefined, smallOuterMm: part.outerDiameterSmall,
        smallInnerMm: positive(part.wallThicknessSmall) ? part.outerDiameterSmall - 2 * part.wallThicknessSmall : undefined,
        offset: part.geometry === "eccentric" ? eccentricOffset(outer, part.outerDiameterSmall) : [0, 0, 0] };
      result.fidelity = "outline"; result.issues.push("Профиль перехода показан компоновочной оболочкой; точная форма не подтверждена");
      if (!positive(wall) || !positive(part.wallThicknessSmall)) result.issues.push("Не задана толщина стенки одного или обоих концов перехода; показан только контур");
    }
  } else if (part?.kind === "weldFlange" || part?.kind === "looseFlange") {
    result.length = flange?.thicknessMm ?? part.thicknessMm;
    if (positive(result.length) && positive(flange?.outerDiameterMm) && positive(flange?.boreDiameterMm) && positive(flange?.holes) && positive(flange?.boltCircleMm) && positive(flange?.boltHoleDiameterMm)) {
      shape = { kind: "flange", lengthMm: result.length, outerMm: flange.outerDiameterMm, innerMm: flange.boreDiameterMm, boltCircleMm: flange.boltCircleMm, boltHoles: flange.holes, boltHoleMm: flange.boltHoleDiameterMm,
        ...(flange.faceHeightMm !== undefined && flange.faceDiameterMm !== undefined ? { faceHeightMm: flange.faceHeightMm, faceDiameterMm: flange.faceDiameterMm } : {}) };
      if(part.kind==="looseFlange"){
        shape=stampedShape(item.id,shape,true);
        if(shape.stampedHash==="missing") result.issues.push(stampMissing);
        else result.length=shape.lengthMm!;
      }
    } else result.issues.push("Не подтверждены полный профиль и сверловка фланца");
  } else if (part?.kind === "collar") {
    result.lipThickness = part.thicknessMm ?? undefined;
    if (positive(length) && positive(outer) && positive(inner) && positive(part.lipOuterDiameterMm) && positive(part.thicknessMm)) {
      shape = { kind: "collar", lengthMm: length, outerMm: outer, innerMm: inner, lipOuterMm: part.lipOuterDiameterMm, lipThicknessMm: part.thicknessMm };
      result.fidelity = "outline"; result.issues.push("Профиль воротника и скругление требуют подтверждения CAD");
    }
  } else if (item.catalogId === "прокладки") {
    result.kind = "gasket";
    result.length = get(/^(?:Толщина|Толщина прокладки), мм$/i);
    // Legacy "Диаметр" is nominal DN here; gasket thickness is axial, not pipe wall.
    const gasketOuter = get(/^Наружный диаметр(?: прокладки)?, мм$/i), gasketInner = get(/^Внутренний диаметр(?: прокладки)?, мм$/i);
    if (positive(result.length) && positive(gasketOuter) && positive(gasketInner) && gasketInner < gasketOuter) shape = { kind: "tube", lengthMm: result.length, outerMm: gasketOuter, innerMm: gasketInner };
    else result.issues.push("Не подтверждены наружный/внутренний диаметры и толщина прокладки");
    const pressures = gasketPressures(item);
    result.gasketModels = gasketModels.rows.filter(r => r.componentId === item.id && r.name === field(item, /^Наименование$/i) &&
      r.dn === result.dn && r.execution === field(item, /^Исполнение$/i) && Math.abs(r.geometry.thickness - (result.length ?? 0)) < 1e-5)
      .flatMap(r => [r.modelPn, ...(r.equivalentPns ?? [])].filter(pn => pressures.includes(pn)).map(pn => ({
        pn, length: r.geometry.thickness, source: [gasketModels.source, r.source, pn !== r.modelPn && r.equivalenceSource].filter(Boolean).join(" "),
        shape: { kind: "mesh" as const, meshUrl: `/model-assets/model-${r.sourceHash}-v1.stl`, modelHash: r.sourceHash,
          meshBounds: r.geometry.bounds as Bounds, modelPosition: r.geometry.position as Vec3, modelRotation: r.geometry.rotation as Vec3 }
      })));
  }
  // This existing reference is specific to the selected valve model, not a generic DN length.
  if (!positive(result.length) && /\b017W\b|\b010[СC]\b|\b012F\b/i.test(item.family)) {
    const reference = valveDimensions.find(r => r.dn === result.dn);
    result.length = /\b017W\b/i.test(item.family) ? reference?.wafer017WLength ?? null : /\b010[СC]\b/i.test(item.family) ? reference?.wafer010CLength ?? null : null;
    if (positive(result.length)) result.source += `; ${reference?.source ?? "Справочник строительных длин выбранной модели"}`;
  }
  if (cad && part && shape) {
    shape = { kind: "mesh", meshUrl: `/model-assets/model-${cad.hash}-v1.stl`, modelHash: cad.hash, meshBounds: cad.bounds, modelPosition: cad.position, modelRotation: cad.rotation };
    result.fidelity = "cad"; result.issues = []; result.source += `; ${cad.source}`;
  }
  if (shape) {
    result.shape = shape;
    if (result.fidelity === "missing") result.fidelity = "parametric";
  } else result.issues.push("Нет подтверждённой геометрии выбранного исполнения");
  if (!positive(result.length)) result.issues.push("Неизвестна монтажная длина");
  if (part) result.issues.push(...part.warnings);
  const brassCoreCheck = item.catalogId === "обратные-клапаны" && /латунн[а-яё]*\s+сердечник/i.test(item.family) && !/фланц/i.test(item.family);
  const threaded = brassCoreCheck || /резьб|американ|ниппель|шаров/i.test(item.family) || part?.kind === "nipple" || part?.kind === "threadEnd";
  const connection = threaded ? "threaded" : ["pipe", "reducer", "collar"].includes(part?.kind ?? "") ? "weld" : "flanged";
  const provisional = !positive(result.length) || threaded || !shape || result.fidelity === "outline";
  if (threaded && part?.kind !== "threadEnd") result.issues.push("Не подтверждены монтажные плоскости и глубина навинчивания резьбы");
  const common: Partial<Port> = { connection, dn: result.dn, pn: result.pn, material: part?.material, source: result.source, provisional, plane: threaded ? "thread-reference" : connection === "weld" ? "weld-end" : "mating-face", up: [0, 0, 1], purpose: "connection" };
  result.ports = [{ ...common, id: "left", point: [0, 0, 0], axis: [-1, 0, 0] }, { ...common, id: "right", point: [result.length ?? 0, shape?.offset?.[1] ?? 0, shape?.offset?.[2] ?? 0], axis: [1, 0, 0], ...(part?.dnSmall ? { dn: part.dnSmall } : {}) }];
  if (part?.kind === "threadEnd") {
    const mount = threadEndMount(part, result.source);
    Object.assign(result.ports[0], { connection: "weld", plane: "weld-end" });
    Object.assign(result.ports[1], mount);
    if (mount.threadDepthMm === undefined) result.issues.push("Не подтверждена глубина навинчивания резьбового патрубка");
  }
  if (part?.kind === "collar") {
    Object.assign(result.ports[0], { connection: "flanged", plane: "mating-face" });
    if (positive(result.lipThickness)) result.ports.push({ ...common, id: "flange-seat", point: [result.lipThickness, 0, 0], axis: [1, 0, 0], connection: "collar", plane: "mating-face" });
  }
  if (part?.kind === "looseFlange") for (const port of result.ports) port.connection = "collar";
  if (/^suction-table:rf-\d+$/.test(item.id)) {
    Object.assign(result.ports[0], { connection: "flanged", plane: "mating-face" });
    Object.assign(result.ports[1], { dn: get(/^DN резьбы$/i) ?? undefined, gender: "male" });
  }
  if (/^suction-table:union-valtec-\d+$/.test(item.id)) {
    const threadValue = field(item, /^Резьба$/i);
    const thread = typeof threadValue === "string" ? threadValue : undefined;
    Object.assign(result.ports[0], { gender: "male", thread });
    Object.assign(result.ports[1], { gender: "female", thread });
    const bodyLength = get(/^Габаритная длина, мм$/i);
    if (positive(bodyLength)) result.issues.push(`Паспортный габарит ${bodyLength} мм указан для справки`);
    const passport = field(item, /^Источник$/i);
    if (typeof passport === "string") {
      result.source = passport;
      for (const port of result.ports) port.source = passport;
    }
  }
  if (brassCoreCheck || item.catalogId === "шаровые-краны" && /ВР|В-В/i.test(item.family) || item.catalogId === "резьбовые-фитинги" && /ниппель.*НР\/НР/i.test(item.family)) {
    const gender = item.catalogId === "резьбовые-фитинги" ? "male" : "female";
    for (const port of result.ports) port.gender = gender;
  }
  return result;
}
