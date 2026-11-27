import { tankNipplePressureCheck, type InsertCalculation, type InsertConfiguration, type InsertConnection, type InsertGeometry, type InsertMaterial } from "./component-insert-calculations";
import { finitePositive, insertionBomIssues, insertionPhysicalKey, insertionPrice, type CalculatedInsertion } from "./calculated-insertion";
import { isLegacyNomenclature, LEGACY_NOMENCLATURE_CATALOG_ID } from "./component-nomenclature";
import type { AssemblyComponent } from "./suction-catalog";
import type { SpecTechnicalStatus } from "./project-config";

export type InsertionEnd = { dn: number; connection: InsertConnection; thread?: string | null; gender?: string | null };
export type InsertionDesign = { configuration: InsertConfiguration; totalLengthMm: number; threadLeft: string | null; threadRight: string | null };
export type InsertionRequirement = {
  location: string;
  purpose: "between-valves" | "pump-transition" | "after-vibration";
  material: InsertMaterial; pn: number; from: InsertionEnd; to: InsertionEnd;
  geometry: InsertGeometry;
  withSensorNipple?: boolean;
  tankConnection?: boolean;
  checkPressure?: boolean;
  design?: InsertionDesign;
};
export type InsertionFinding = { code: "missing-product" | "missing-price" | "missing-dimensions" | "incompatible" | "engineering-decision" | "incomplete-bom" | "tank-nipple-pressure-check" | "loose-flange-boring"; message: string };
export type InsertionSelection = { item?: AssemblyComponent; reversed: boolean; exact: boolean; technicalStatus: SpecTechnicalStatus; findings: InsertionFinding[]; explanation: string; candidates: string[] };
const finding = (code: InsertionFinding["code"], message: string): InsertionFinding => ({ code, message });
const missingPrice = () => finding("missing-price", "В сохранённой ревизии нет подтверждённой цены готовой вставки.");
const physicalPart = (physical: string | null | undefined): unknown[] => {
  try { const value: unknown = JSON.parse(physical ?? "null"); return Array.isArray(value) ? value : []; } catch { return []; }
};
const threadGender = (physical: string | null | undefined) => {
  const gender = physicalPart(physical)[16];
  return typeof gender === "string" ? gender : null;
};
function isStraightTankInsertion(configuration?: InsertConfiguration): boolean {
  if (configuration?.geometry !== "straight" || configuration.dnSmall !== configuration.dnLarge) return false;
  const sensor = configuration.sensor;
  if (!sensor?.requested || sensor.dn !== 25 || sensor.gender !== "male" || sensor.orientation !== "side" || sensor.plug !== null) return false;
  const part = physicalPart(sensor.part);
  return (part[0] === "nipple" || part[0] === "threadEnd") && part[2] === 25 && part[16] === "male";
}

export const insertionOutletDescription = (r: InsertionRequirement) => r.tankConnection
  ? "с боковым сгоном DN25 для мембранного бака объёмом от 50 л" : "без сгона";
const end = (c: InsertCalculation, side: "left" | "right"): InsertionEnd => ({
  dn: side === "left" ? c.dnLarge : c.dnSmall ?? c.dnLarge,
  connection: side === "left" ? c.leftConnection : c.rightConnection,
  thread: side === "left" ? c.threadLeft : c.threadRight,
  gender: threadGender(c.configuration?.[side]?.part),
});
const sameEnd = (actual: InsertionEnd, required: InsertionEnd, checkThread: boolean) => actual.dn === required.dn && actual.connection === required.connection &&
  (!checkThread || actual.connection !== "threaded" || Boolean(required.thread && required.gender && actual.thread === required.thread && actual.gender === required.gender));

/** Direction always runs away from the pump; a reducer's stored left side is its larger DN. */
export function insertionOrientations(item: Pick<AssemblyComponent, "calculatedInsertion">, r: InsertionRequirement): boolean[] {
  const c = item.calculatedInsertion?.calculation;
  if (!c?.configuration || c.material !== r.material || c.pn !== r.pn || c.geometry !== r.geometry) return [];
  const tank = r.tankConnection === true;
  if (tank !== (r.withSensorNipple === true) || c.withSensorNipple !== tank || c.configuration.sensor?.requested !== tank) return [];
  if (tank && (r.purpose !== "between-valves" || !r.location?.startsWith("discharge:") ||
    c.dnLarge !== c.dnSmall || !isStraightTankInsertion(c.configuration))) return [];
  if (r.purpose === "between-valves") {
    const threaded = c.leftConnection === "threaded" || c.rightConnection === "threaded";
    if (c.geometry !== "straight" || (threaded && !(tank && [end(c, "left"), end(c, "right")].every(e => e.connection === "threaded" && e.gender === "male")))) return [];
  }
  if (!["between-valves", "pump-transition", "after-vibration"].includes(r.purpose) || !r.location) return [];
  return [false, true].filter(reversed => sameEnd(end(c, reversed ? "right" : "left"), r.from, false) && sameEnd(end(c, reversed ? "left" : "right"), r.to, false));
}
export function insertionDesign(c: InsertCalculation): InsertionDesign | undefined {
  return finitePositive(c.totalLengthMm) ? { configuration: c.configuration, totalLengthMm: c.totalLengthMm, threadLeft: c.threadLeft, threadRight: c.threadRight } : undefined;
}

/** Preserve body and end choices on ordinary lines when reopening a former relay design. */
export function stationLineInsertionDesign(location: string, design?: InsertionDesign, tankConnection = false): InsertionDesign | undefined {
  if (tankConnection) return location.startsWith("discharge:") && isStraightTankInsertion(design?.configuration) ? design : undefined;
  if (!design?.configuration?.sensor?.requested) return design;
  return { ...design, configuration: { ...design.configuration, sensor: { requested: false, dn: null, gender: null, part: null, plug: null } } };
}

// Revision numbers belong to one product. Compare publication dates across products.
export function latestInsertionFirst(a: AssemblyComponent, b: AssemblyComponent): number {
  const left = a.calculatedInsertion!, right = b.calculatedInsertion!;
  return right.pricedAt.localeCompare(left.pricedAt) || right.revision - left.revision || a.id.localeCompare(b.id);
}

function technicalFindings(c: InsertCalculation, checkPressure = true): InsertionFinding[] {
  const findings = insertionBomIssues(c).map(message => finding("incomplete-bom", message));
  if (!c.complete) findings.push(finding("engineering-decision", `Расчёт вставки не завершён. ${(c.warnings ?? []).join("; ")}`));
  const assumptions = c.assumptions?.filter(a => a.code !== "standard-reducer-length" && a.code !== "flange-nominal-fit" &&
    a.code !== "tank-nipple-pressure-check" && a.code !== "loose-flange-boring" && (checkPressure || a.code !== "sensor-pn25-pressure"));
  if (assumptions?.length) findings.push(finding("engineering-decision", assumptions.map(a => `${a.message} Основание: ${a.source}`).join("; ")));
  return findings;
}

function publishedInsertionNotes(snapshot: CalculatedInsertion): InsertionFinding[] {
  const notes: InsertionFinding[] = [];
  const c = snapshot.calculation;
  for (const note of c.assumptions ?? []) {
    if (note.code === "loose-flange-boring") notes.push(finding(note.code, note.message));
  }
  if (isStraightTankInsertion(c.configuration)) {
    const pressure = c.assumptions?.find(a => a.code === "tank-nipple-pressure-check") ??
      tankNipplePressureCheck(c.bom?.find(part => part.role === "sensor-nipple")?.name ?? "Боковой сгон DN25",
        physicalPart(c.configuration.sensor.part)[4], c.pn);
    notes.push(finding("tank-nipple-pressure-check", `${pressure.message} ${pressure.source}`));
  }
  if (insertionPrice(snapshot) === null) notes.push(missingPrice());
  return notes;
}

export function selectStationInsertion(items: AssemblyComponent[], r: InsertionRequirement): InsertionSelection {
  const candidates = items.filter(item => item.calculatedInsertion).flatMap(item => insertionOrientations(item, r).map(reversed => ({ item, reversed })));
  const design = r.design;
  const missing = !design || !finitePositive(design.totalLengthMm) || !finitePositive(design.configuration?.baseLengthMm) ||
    !Number.isFinite(design.configuration?.axialLeftMm) || design.configuration?.axialLeftMm == null || !Number.isFinite(design.configuration?.axialRightMm) || design.configuration?.axialRightMm == null;
  const exact = missing ? [] : candidates.filter(({ item, reversed }) => {
    const c = item.calculatedInsertion!.calculation;
    const expected = design!.configuration;
    const expectedEnd = (side: "left" | "right", base: InsertionEnd): InsertionEnd => ({ ...base,
      thread: base.thread ?? (side === "left" ? design!.threadLeft : design!.threadRight), gender: base.gender ?? threadGender(expected[side]?.part) });
    return c.totalLengthMm === design!.totalLengthMm && insertionPhysicalKey(c.configuration) === insertionPhysicalKey(expected) &&
      c.withSensorNipple === expected.sensor?.requested && c.leftConnection === expected.left?.connection && c.rightConnection === expected.right?.connection &&
      sameEnd(end(c, reversed ? "right" : "left"), expectedEnd(reversed ? "right" : "left", r.from), true) &&
      sameEnd(end(c, reversed ? "left" : "right"), expectedEnd(reversed ? "left" : "right", r.to), true) &&
      (!expected.sensor.requested || Boolean(expected.sensor.part && finitePositive(expected.sensor.dn) && expected.sensor.gender));
  });
  // Price is deliberately absent from the ordering. A missing price never authorizes substitution.
  exact.sort((a, b) => latestInsertionFirst(a.item, b.item) || Number(a.reversed) - Number(b.reversed));
  const selected = exact[0];
  if (!selected) return { reversed: false, exact: false, technicalStatus: "unverified", candidates: [...new Set(candidates.map(c => c.item.id))],
    findings: [...(missing ? [finding("missing-dimensions", "Не подтверждены монтажная длина, геометрия концов и состав вставки для этого места. Выберите исполнение в спецификации.")] : []),
      ...(!candidates.length ? [finding("missing-product", `Нет расчётного изделия ${insertionOutletDescription(r)} с требуемыми материалом, PN, обоими DN, соединениями и геометрией.`)] : missing ? [] : [finding("incompatible", "Расчётные вставки не соответствуют подтверждённой длине, соединениям, сгону или конфигурации.")])],
    explanation: "Точное рассчитанное исполнение не выбрано." };
  const s = selected.item.calculatedInsertion!, findings = technicalFindings(s.calculation, r.checkPressure);
  const ready = !findings.length;
  return { ...selected, exact: ready, candidates: [...new Set(exact.map(c => c.item.id))], findings: [...findings, ...publishedInsertionNotes(s)],
    technicalStatus: ready ? "ready" : "incomplete",
    explanation: `Выбрана последняя выгруженная вставка для этого исполнения, ревизия ${s.revision}. ${selected.reversed ? "Правый конец обращён к насосу." : "Левый конец обращён к насосу."}` };
}

function matchesThread(actual: InsertionEnd, required: InsertionEnd): boolean {
  if (required.connection !== "threaded") return true;
  return Boolean(typeof actual.thread === "string" && actual.thread.trim() && (actual.gender === "male" || actual.gender === "female") &&
    (!required.thread || actual.thread === required.thread) && (!required.gender || actual.gender === required.gender));
}

function automaticFindings(c: InsertCalculation, checkPressure: boolean | undefined): InsertionFinding[] {
  const findings = technicalFindings(c, checkPressure);
  const { baseLengthMm, axialLeftMm, axialRightMm, extension } = c.configuration;
  if (!finitePositive(c.totalLengthMm) || !finitePositive(baseLengthMm) || c.baseLengthMm !== baseLengthMm ||
    axialLeftMm == null || axialRightMm == null || !Number.isFinite(axialLeftMm + axialRightMm) ||
    Math.abs(c.totalLengthMm - (baseLengthMm + axialLeftMm + axialRightMm)) >= .001) {
    findings.push(finding("missing-dimensions", "У расчётной вставки не подтверждена монтажная длина или размеры концов."));
  }
  if (extension || c.extension) findings.push(finding("incompatible", "В каталоге сохранено устаревшее исполнение вставки с удлиняющей трубой."));
  return findings;
}

/** Uses a published assembly for the current station connection, regardless of saved design overrides. */
export function selectAutomaticStationInsertion(items: AssemblyComponent[], r: InsertionRequirement): InsertionSelection {
  const candidates = items.flatMap(item => {
    const c = item.calculatedInsertion?.calculation;
    if (!c || item.catalogId === LEGACY_NOMENCLATURE_CATALOG_ID || /^suction-table:ff-\d+$/.test(item.id) || isLegacyNomenclature(item)) return [];
    const reversed = insertionOrientations(item, r).find(reversed =>
      matchesThread(end(c, reversed ? "right" : "left"), r.from) && matchesThread(end(c, reversed ? "left" : "right"), r.to));
    return reversed === undefined ? [] : [{ item, reversed, findings: automaticFindings(c, r.checkPressure) }];
  }).sort((a, b) => latestInsertionFirst(a.item, b.item));
  const eligible = candidates.filter(candidate => !candidate.findings.length);
  const selected = eligible[0];
  if (!selected) return {
    reversed: false, exact: false, technicalStatus: "unverified", candidates: candidates.map(candidate => candidate.item.id),
    findings: candidates[0]?.findings ?? [finding("missing-product", `В каталоге нет расчётной вставки ${insertionOutletDescription(r)} с требуемыми материалом, PN, DN, соединениями и геометрией.`)],
    explanation: "Автоматический подбор не нашёл подходящего расчётного исполнения вставки.",
  };
  const snapshot = selected.item.calculatedInsertion!;
  return {
    item: selected.item, reversed: selected.reversed, exact: true, technicalStatus: "ready",
    candidates: eligible.map(candidate => candidate.item.id), findings: publishedInsertionNotes(snapshot),
    explanation: `Вставка подобрана автоматически по параметрам соединения, ревизия ${snapshot.revision}. ${selected.reversed ? "Правый конец обращён к насосу." : "Левый конец обращён к насосу."}`,
  };
}
