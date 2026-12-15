import type { AssemblyComponent } from "./suction-catalog";
import { field, number, itemName } from "./line-spec-parts";
import type { FastenerCatalog, HardwareItem } from "./model-editor/fastener-types";
import { missingFlangeHardware } from "./flange-hardware";

/** Uses the current server catalogue, including its dimension corrections. */
export function fastenerCatalog(items: AssemblyComponent[], currentFasteners?:boolean): FastenerCatalog {
  return { version: 1, items: [...items,...missingFlangeHardware(items,currentFasteners)].flatMap(item => {
    if (item.catalogId !== "метизы") return [];
    const name = itemName(item), diameter = number(field(item, /^Диаметр резьбы, мм$/i));
    const kind = /^Болт /.test(name) ? "bolt" : /^Шпилька /.test(name) ? "stud" : /^Гайка /.test(name) ? "nut" : /^Шайба /.test(name) ? "washer" : null;
    const length = number(field(item, /^(Длина болта, мм|Длина шпильки, мм|Ширина, мм)$/i));
    if (!kind || !diameter || !length) return [];
    const record=item.sourceSheet ? item.sourceSheet+(item.sourceRow ? ", строка "+item.sourceRow : "") : field(item,/^Источник(?: цены)?$/i);
    return [{ id: item.id, name, kind, diameter, length, source: [`Каталог ${item.id}`,record].filter(Boolean).join("; ") } as HardwareItem];
  }) };
}
