import catalogue from "../data/galvanized-insert-flanges.json";
import type { BindingCatalog } from "./collector-catalog";
import type { InsertCalculation } from "./component-insert-calculations";

export const galvanizedInsertFamily = "Пресс фланец стальной оцинкованный";
const ids = new Map(catalogue.parts.filter(part => !part.pumpSide).map(part => [part.dn, part.id]));
export const galvanizedInsertFlangeId = (material: string, dn: number | null, pn: number | null) =>
  material === "aisi304" && pn === 16 && dn !== null ? ids.get(dn) : undefined;

export const collectorLooseFlangeId = (collector: { material: string; pn: number }, dn: number | null, connectionPn: number) =>
  collector.pn === 16 ? galvanizedInsertFlangeId(collector.material, dn, connectionPn) : undefined;

export function looseFlangeBoringNote(dn: number | null, stockBore: number, finishedBore: number) {
  if (stockBore >= finishedBore) return "";
  const mm = (value: number) => String(value).replace(".", ",");
  return `Для заготовки Ø${mm(stockBore)} мм требуется расточка под воротник до Ø${mm(finishedBore)} мм.` +
    (dn === 150 ? " Сверловка заготовки — 8 отверстий на окружности Ø240 мм." : "");
}

/** Compare only the loose rings on ends covered by the PN16 insertion rule. */
export function insertionFlangeSeries(row: InsertCalculation): "previous" | "galvanized" | undefined {
  if (row.material !== "aisi304" || row.pn !== 16) return;
  const relevant = (["left", "right"] as const).flatMap(side => {
    if (row.configuration?.[side]?.connection !== "collar") return [];
    const expected = galvanizedInsertFlangeId(row.material, side === "left" ? row.dnLarge : row.dnSmall ?? row.dnLarge, row.pn);
    if (!expected) return [];
    return [{ expected, actual: row.bom?.find(p => p.role === `${side}-looseFlange` && p.kind === "looseFlange")?.componentId }];
  });
  if (!relevant.length) return;
  if (relevant.every(p => p.actual === p.expected)) return "galvanized";
  if (relevant.every(p => p.actual === p.expected || /^фланцы-006-r\d+$/.test(p.actual ?? ""))) return "previous";
}

type SourceItem = Pick<BindingCatalog["items"][number], "id" | "catalogId" | "family" | "fields"> & { tableId?: string };
export function galvanizedFlangeModel(item: SourceItem, pn: number | null, sourceHash?: string) {
  if (item.catalogId !== "фланцы" || item.tableId !== "фланцы-004" || item.family !== galvanizedInsertFamily ||
      pn !== 16 || (sourceHash && sourceHash !== catalogue.sourceSha256)) return;
  const stock = catalogue.parts.find(model => model.id === item.id);
  if (!stock) return;
  const value = (label: string) => item.fields.find(field => field.headerPath.at(-1) === label)?.value;
  if (String(value("DN")).replace(/^DN/i, "") !== String(stock.dn) ||
      value("Наименование") !== `Пресс-фланец ст.20 Ду ${stock.dn} Ру 16 ПФСОР Ц.`) return;
  return stock;
}
