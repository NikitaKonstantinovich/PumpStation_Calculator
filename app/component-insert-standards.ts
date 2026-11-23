import standards from "../data/component-insert-standards.json";
import type { InsertPart } from "./component-insert-calculations";

export type StandardFlatFlangeDimensions = (typeof standards.flangeDimensions)[number];

/**
 * Resolve only the catalog's explicitly encoded type-01 / series-1 steel flange.
 * These are dimensions of the part, not an assembly drawing or an axial addition.
 * An unfamiliar source revision or any different execution requires verification.
 */
export function selectStandardFlatFlangeDimensions(input: {
  name: string; dn: number; pn: number | null; material: string; sourceSha256: string;
}): StandardFlatFlangeDimensions | null {
  if (input.sourceSha256 !== standards.sourceSha256 || input.material !== "st20") return null;
  const designation = input.name.trim().match(/^Фланец\s+плоский\s+(\d+)-(\d+)-01-1-[BВ]-Ст\.?\s*20-IV(?:\s+ГОСТ\s*33259(?:-2015)?)?$/iu);
  if (!designation || Number(designation[1]) !== input.dn || Number(designation[2]) !== input.pn) return null;
  return standards.flangeDimensions.find(row => row.dn === input.dn && row.pn === input.pn && row.type === "01" && row.series === 1 && row.face === "B" && row.material === input.material) ?? null;
}

/** The standard supplies only the adopted axial length. The catalog part retains its own ends and PN. */
export function adoptStandardSteelReducerLength(part: InsertPart): void {
  const { outerDiameter, outerDiameterSmall } = part;
  if (part.kind !== "reducer" || part.material !== "st20" || part.lengthMm !== null || !part.dnSmall ||
    !outerDiameter || !outerDiameterSmall || outerDiameter <= outerDiameterSmall) return;

  const candidates = standards.referenceGroups.map(reference => {
    const largeDelta = Number(Math.abs(reference.outerDiameter - outerDiameter).toFixed(9));
    const smallDelta = Number(Math.abs(reference.outerDiameterSmall - outerDiameterSmall).toFixed(9));
    return { reference, largeDelta, smallDelta, maxDelta: Math.max(largeDelta, smallDelta), totalDelta: largeDelta + smallDelta };
  }).filter(candidate => candidate.maxDelta <= 4)
    .sort((left, right) => left.maxDelta - right.maxDelta || left.totalDelta - right.totalDelta);
  const nearest = candidates[0];
  if (!nearest) return;
  const closest = candidates.filter(candidate => candidate.maxDelta === nearest.maxDelta && candidate.totalDelta === nearest.totalDelta);
  const sameWalls = closest.filter(({ reference }) => reference.wallPairs.some(([large, small]) =>
    large === part.wallThickness && small === part.wallThicknessSmall));
  const matches = sameWalls.length ? sameWalls : closest;
  const lengths = [...new Set(matches.map(({ reference }) => reference.lengthMm))].sort((a, b) => a - b);
  if (lengths.length !== 1) {
    part.warnings.push(`ГОСТ 17378-2001: для перехода Ø${outerDiameter}/Ø${outerDiameterSmall} мм найдены длины ${lengths.join(" / ")} мм. Нужна длина конкретного исполнения по паспорту или чертежу.`);
    return;
  }
  const match = matches[0];
  const { reference, largeDelta, smallDelta } = match;
  const source = `Проектное решение 16.11.2026: длина по ГОСТ 17378-2001, таблица ${reference.execution}, PDF стр. ${reference.page}, Ø${reference.outerDiameter}/Ø${reference.outerDiameterSmall} мм. Отклонения наружных диаметров ${largeDelta}/${smallDelta} мм при допуске до 4 мм на каждом конце. ${standards.sources[0].url}`;
  part.lengthMm = reference.lengthMm;
  part.dimensionSources.lengthMm = source;
  part.standardLengthSource = source;
}
