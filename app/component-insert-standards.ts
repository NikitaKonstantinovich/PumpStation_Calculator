import standards from "../data/component-insert-standards.json";
import welded from "../data/st20-welded-reducer-lengths.json";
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

function adoptWeldedReducerLength(part: InsertPart): void {
  const { pn, wallThickness, wallThicknessSmall } = part;
  if (!pn || ![10, 16, 25].includes(pn) || !wallThickness || !wallThicknessSmall ||
    (part.geometry !== "concentric" && part.geometry !== "eccentric")) return;
  const row = welded.rows.find(row => row.dn === part.dn && row.dnSmall === part.dnSmall &&
    row.outer === part.outerDiameter && row.outerSmall === part.outerDiameterSmall);
  if (!row) return;
  const wall = Math.min(wallThickness, wallThicknessSmall);
  const ost34 = `ОСТ 34 10.753-97, таблица ${part.geometry === "concentric" ? 2 : 3}`;
  const options = [];
  if (pn <= 16 && wall >= 10) options.push({ length: row.ost34Pn16, source: `${ost34}, PN16. ${welded.ost34}` });
  if (wall >= row.ost34Wall25) options.push({ length: row.ost34Pn25, source: `${ost34}, PN25. ${welded.ost34}` });
  const requiredWall = pn <= 16 ? row.ost36Wall16 : row.ost36Wall25;
  if (row.ost36 && requiredWall && wall >= requiredWall) options.push({ length: row.ost36, source: `ОСТ 36-22-77, таблица размеров. ${welded.ost36}` });
  if (!options.length) return;
  const selected = options.reduce((longest, option) => option.length > longest.length ? option : longest);
  const lengths = [...new Set(options.map(option => option.length))].sort((a, b) => a - b);
  const source = `Проектное решение 23.11.2026. Для Ø${row.outer}/${row.outerSmall} мм принята осевая длина ${selected.length} мм по ${selected.source} Табличные длины для выбора: ${lengths.join(" / ")} мм. Стенки, материал и PN взяты из исходной позиции.`;
  part.lengthMm = selected.length;
  part.dimensionSources.lengthMm = source;
  part.standardLengthSource = source;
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
  if (!nearest) return adoptWeldedReducerLength(part);
  const closest = candidates.filter(candidate => candidate.maxDelta === nearest.maxDelta && candidate.totalDelta === nearest.totalDelta);
  const sameWalls = closest.filter(({ reference }) => reference.wallPairs.some(([large, small]) =>
    large === part.wallThickness && small === part.wallThicknessSmall));
  const matches = sameWalls.length ? sameWalls : closest;
  const lengths = [...new Set(matches.map(({ reference }) => reference.lengthMm))].sort((a, b) => a - b);
  const match = matches.find(candidate => candidate.reference.lengthMm === lengths[lengths.length - 1])!;
  const { reference, largeDelta, smallDelta } = match;
  const choice = lengths.length > 1 ? ` По решению от 23.11.2026 из табличных длин ${lengths.join(" / ")} мм выбрана большая, ${reference.lengthMm} мм.` : "";
  const source = `Проектное решение 16.11.2026: длина по ГОСТ 17378-2001, таблица ${reference.execution}, PDF стр. ${reference.page}, Ø${reference.outerDiameter}/Ø${reference.outerDiameterSmall} мм. Отклонения наружных диаметров ${largeDelta}/${smallDelta} мм при допуске до 4 мм на каждом конце.${choice} ${standards.sources[0].url}`;
  part.lengthMm = reference.lengthMm;
  part.dimensionSources.lengthMm = source;
  part.standardLengthSource = source;
}
