import reference from "../data/st20-concentric-reducers.json";
import type { BindingCatalog } from "./collector-catalog";
import type { InsertPart } from "./component-insert-calculations";

const reviewedSmallEnds = new Map([[60.3, 50], [219.1, 200]]);
const unlistedEnds = new Set(["530/478", "630/478", "630/570", "720/670"]);

// Keep the original components available to other calculators. Only omit the
// reviewed executions from standard inserts while the mating DN is unknown.
export function isUnlistedSteelInsert(part: InsertPart): boolean {
  return part.kind === "reducer" && part.material === "st20" && part.dnSmall === null
    && unlistedEnds.has(`${part.outerDiameter}/${part.outerDiameterSmall}`)
    && reference.rows.some(row => (row.id === part.id || row.sourceId === part.id) && row.dn === part.dn && row.pn === part.pn
      && row.dims.every((value, index) => value === [part.outerDiameter, part.outerDiameterSmall, part.wallThickness, part.wallThicknessSmall][index]));
}

/** A persisted adopted length applies only to the exact execution reviewed with it. */
export function applySt20ReducerProvenance(item: BindingCatalog["items"][number], sourceSha256: string, part: InsertPart) {
  if (sourceSha256 === reference.sourceSha256 && item.tableId === "переходы-001"
    && part.kind === "reducer" && part.geometry === "eccentric" && part.material === "st20" && part.dnSmall === null) {
    const exact = reference.rows.find(row => row.sourceId === item.id && row.dn === part.dn && row.pn === part.pn
      && row.dims.every((value, index) => value === [part.outerDiameter, part.outerDiameterSmall, part.wallThickness, part.wallThicknessSmall][index]));
    if (exact?.dnSmall && part.outerDiameterSmall !== null && reviewedSmallEnds.get(part.outerDiameterSmall) === exact.dnSmall) {
      part.dnSmall = exact.dnSmall;
      part.dimensionSources.dnSmall = `ГОСТ 17378-2001, исполнение 1: Ø${part.outerDiameterSmall.toLocaleString("ru-RU")} соответствует DN${exact.dnSmall}; ${reference.standardUrl}; ${exact.dnSmallSource}`;
    }
  }
  if (item.tableId !== reference.id && !item.fields.some(f => f.column === "CALC_ST20_LENGTH_MM")) return;
  const row = reference.rows.find(r => r.id === item.id);
  const matches = row && sourceSha256 === reference.sourceSha256 && item.tableId === reference.id && item.family === reference.family
    && part.kind === "reducer" && part.geometry === "concentric" && part.material === "st20"
    && row.dn === part.dn && row.pn === part.pn && (row.dnSmall === null || row.dnSmall === part.dnSmall)
    && row.dims.every((value, index) => value === [part.outerDiameter, part.outerDiameterSmall, part.wallThickness, part.wallThicknessSmall][index]);
  if (item.fields.some(f => f.column === "CALC_ST20_LENGTH_MM")) {
    if (matches && row.lengthMm === part.lengthMm) part.dimensionSources.lengthMm = row.lengthSource;
    else {
      part.lengthMm = null; delete part.dimensionSources.lengthMm;
      part.warnings.push("Длина концентрического перехода СТ20 требует повторной проверки: изменились исходная книга, DN, PN или размеры исполнения.");
    }
  }
  if (matches) {
    part.source += part.price === row.price.amount ? `; ${row.price.source}` : "; цена изменена в базе после проверки прайса 28.10.2026";
    if (row.lengthMm === null && part.lengthMm === null) return row.lengthSource;
  }
}
