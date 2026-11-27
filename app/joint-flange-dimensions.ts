import { galvanizedInsertFlangeId, galvanizedInsertFamily } from "./galvanized-insert-flanges";
import type { BindingCatalog } from "./collector-catalog";
import type { AssemblyComponent } from "./suction-catalog";
import { flangeKinds } from "./collector-calculations";
import { catalogPressures, readFlangeDimensions, acceptedFlangeMaterials } from "./flange-dimensions";
import { collarLipThickness, reviewCollarDimensions } from "./component-collar-dimensions";
import { stampedShape } from "./model-editor/stamped-flanges";
import flanges from "../data/flange-dimensions.json";
import collars from "../data/collar-dimensions.json";
import { supplierFlangeFor } from "./component-supplier-flanges";
import { flangeRowDn, verificationFlangeIndex, verificationFlangeJoints } from "./flange-verification";

type Database = { items: AssemblyComponent[]; source?: BindingCatalog["source"] };
const field = (item: Database["items"][number], label: string) => item.fields.find(value => value.headerPath.at(-1) === label)?.value;
export type JointFlangeDimensions = ReturnType<typeof calculateJointFlangeThickness>;
/** The physical bolt grip contains each backing flange AND each collar lip.
 * Excluding loose flanges from the insert BOM does not remove them from the joint. */
export function jointFlangeThickness(database: Database, material: "st20" | "aisi304", size: number, pn: number, collarComponentId?: string, weldFlangeComponentId?: string, looseFlangeComponentId?: string, useStampedSeat = false) {
  const cache = verificationFlangeJoints(database.items);
  // The published engineering rule can choose different parts on circuit 2.
  const kinds = weldFlangeComponentId ? ["weldFlange" as const] : flangeKinds(material, size, pn);
  const key = cache && Number.isFinite(size) && Number.isFinite(pn)
    ? JSON.stringify([database.source?.sha256, material, size, pn, collarComponentId, weldFlangeComponentId, looseFlangeComponentId, useStampedSeat, kinds])
    : undefined;
  const cached = key === undefined ? undefined : cache?.get(key);
  if (cached) return structuredClone(cached);
  const result = calculateJointFlangeThickness(database, material, size, pn, kinds, collarComponentId, weldFlangeComponentId, looseFlangeComponentId, useStampedSeat);
  // Callers own the returned arrays and partThicknesses map on both paths.
  if (key !== undefined) cache?.set(key, structuredClone(result));
  return result;
}

function calculateJointFlangeThickness(database: Database, material: "st20" | "aisi304", size: number, pn: number, kinds: ReturnType<typeof flangeKinds>, collarComponentId?: string, weldFlangeComponentId?: string, looseFlangeComponentId?: string, useStampedSeat = false) {
  const index = verificationFlangeIndex(database.items);
  const pressures = index?.pressures ?? catalogPressures(database.items);
  const candidates = index ? index.byDn.get(size) ?? [] : database.items;
  const sources: string[] = [], warnings: string[] = [], dimensions: Array<{ name: string; value: number; unit: "мм"; source: string }> = [];
  const partThicknesses = new Map<string, number>();
  const adoptedHoleCounts: number[] = [];
  const boltCircles = new Set<number>();
  let oneSide = 0, found = false;
  const necks: Array<{ neck: number; lip: number }> = [];
  for (const kind of kinds) {
    const galvanized = kind === "looseFlange" && !!looseFlangeComponentId && looseFlangeComponentId === galvanizedInsertFlangeId(material, size, pn);
    let items = candidates.filter(item => flangeRowDn(item) === size && (kind === "collar" && collarComponentId
      ? item.id === collarComponentId && (pressures.get(item.id) ?? 0) >= pn : weldFlangeComponentId
        ? item.id === weldFlangeComponentId && (pressures.get(item.id) === pn || supplierFlangeFor(item, database.source?.sha256)?.compatiblePns.includes(pn))
        : pressures.get(item.id) === pn && (kind !== "looseFlange" || !looseFlangeComponentId || item.id === looseFlangeComponentId))
      && (galvanized ? item.catalogId === "фланцы" && item.family === galvanizedInsertFamily :
        (material === "aisi304" ? /AISI\s*304/i : /(?:сталь|ст[.\s]*)\s*20/i).test(item.family)
        && (kind === "collar" ? item.catalogId === "воротники" : item.catalogId === "фланцы" && (kind === "looseFlange" ? /свободн/i : /плоск/i).test(item.family))));
    if (kind === "weldFlange" && !weldFlangeComponentId) {
      items = items.filter(item => field(item, "Назначение") !== "Фланец вставки" && !item.id.startsWith("st20-ready-bore:"));
      const pipeDiameters = new Set(candidates.filter(item => item.catalogId === "трубы" && flangeRowDn(item) === size && pressures.get(item.id) === pn
        && (material === "aisi304" ? /AISI\s*304/i : /(?:сталь|ст[.\s]*)\s*20/i).test(item.family))
        .map(item => Number(String(field(item, "Диаметр, мм") ?? field(item, "Наружный диаметр, мм") ?? "").replace(",", "."))).filter(d => Number.isFinite(d) && d > 0));
      if (pipeDiameters.size === 1) {
        const [pipeOuter] = pipeDiameters;
        const matching = items.filter(item => {
          const seat = readFlangeDimensions(item, pn, flanges, database.source?.sha256).dimensions.pipeOuterDiameterMm;
          return seat !== undefined && Math.abs(seat - pipeOuter) <= .001;
        });
        if (matching.length) items = matching;
      }
    }
    found ||= items.length > 0;
    const values: number[] = [];
    if (!items.length) warnings.push(`Нет ${kind === "collar" ? "воротника" : "фланца"} ${material} DN${size} PN${pn} для крепёжного пакета`);
    for (const item of items) {
      if (kind === "collar") {
        if (useStampedSeat) {
          const check = reviewCollarDimensions(item, database.source?.sha256 ?? collars.sourceSha256, collars, pressures.get(item.id));
          if (check?.approved && check.row.d) necks.push({ neck: check.row.d, lip: check.row.e });
        }
        const policy = collarLipThickness(item, database.source?.sha256 ?? collars.sourceSha256, collars);
        const lip = Number(field(item, "Толщина борта, мм"));
        if (!policy || lip !== policy.valueMm) warnings.push(`Не подтверждена толщина борта воротника ${item.id} в крепёжном пакете`);
        else {
          partThicknesses.set(item.id, lip);
          values.push(lip); sources.push(`${item.id}: ${policy.source}`); dimensions.push({ name: `Борт воротника ${item.id} (одна сторона)`, value: lip, unit: "мм", source: policy.source });
        }
      } else {
        const result = readFlangeDimensions(item, pressures.get(item.id) ?? pn, flanges, database.source?.sha256);
        warnings.push(...result.warnings);
        if (result.standard && result.dimensions.holes) adoptedHoleCounts.push(result.dimensions.holes);
        const d = result.dimensions;
        if (!result.warnings.length && d.boltCircleMm) boltCircles.add(d.boltCircleMm);
        if (d.thicknessMm) partThicknesses.set(item.id, d.thicknessMm);
        let thickness = d.thicknessMm, source = result.source;
        if (useStampedSeat && kind === "looseFlange" && !result.warnings.length) {
          const ring = stampedShape(item.id, { kind: "flange", lengthMm: thickness, innerMm: d.boreDiameterMm, outerMm: d.outerDiameterMm, boltCircleMm: d.boltCircleMm, boltHoleMm: d.boltHoleDiameterMm, boltHoles: d.holes, faceHeightMm: d.faceHeightMm, faceDiameterMm: d.faceDiameterMm }, true);
          if (ring.stampedHash && ring.stampedHash !== "missing" && ring.innerMm && necks.length && necks.every(n => n.neck <= ring.innerMm! && n.lip > ring.innerMm!)) {
            thickness = ring.lengthMm; source = `Опорная высота штампованного фланца по CAD: ${ring.stampedHash}`;
          }
        }
        if (thickness) { values.push(thickness); sources.push(`${item.id}: ${source}`); dimensions.push({ name: `Толщина фланца ${item.id} (одна сторона)`, value: thickness, unit: "мм", source }); }
        if (/AISI\s*304/i.test(item.family) && /12Х18Н10Т/i.test(String(field(item, "Наименование")))) {
          const accepted = acceptedFlangeMaterials(item, pn, flanges, database.source?.sha256);
          if (accepted) sources.push(`${item.id}: ${accepted.materials}; ${accepted.source}`);
          else warnings.push(`Материал фланца ${item.id}: семейство AISI304 противоречит 12Х18Н10Т в наименовании; геометрия определена, материал требует уточнения`);
        }
      }
    }
    if (new Set(values).size > 1) warnings.push(`Несколько толщин ${kind} DN${size} PN${pn}; требуется определённое исполнение`);
    if (!values.length || values.length !== items.length || new Set(values).size > 1) oneSide = NaN;
    else oneSide += values[0];
  }
  const holeCounts = new Set(adoptedHoleCounts);
  if (holeCounts.size > 1) warnings.push(`Несколько вариантов сверловки фланцев DN${size} PN${pn}; требуется определённое исполнение`);
  return { found, thicknessMm: Number.isFinite(oneSide) && oneSide > 0 ? 2 * oneSide : null, holes: holeCounts.size === 1 ? adoptedHoleCounts[0] : null, boltCircle: boltCircles.size === 1 ? [...boltCircles][0] : undefined, source: [...sources, `Проверка таблицы фланцев: ${flanges.verifiedAt}; исходные данные воротников: ${collars.providedAt}`].join("; "), warnings: [...new Set(warnings)], dimensions, partThicknesses };
}
