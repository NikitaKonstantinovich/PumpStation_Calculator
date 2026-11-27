import type { CollectorCatalog, CollectorComponent } from "./collector-calculations";
import type { ComponentItem } from "./component-database-types";

/** Weld-on male ends have a priced blank length. Instrument sgons are a different product. */
export function collectorThreadEnds(items: readonly ComponentItem[]): CollectorComponent[] {
  return items.flatMap(item => {
    if (item.catalogId !== "сгоны-резьба") return [];
    const value = (label: string) => item.fields.find(field => field.headerPath.at(-1) === label)?.value;
    if (value("Назначение") !== "Резьбовой конец вставки" || value("Исполнение резьбы") !== "НР") return [];
    const material = /AISI\s*304/i.test(item.family) ? "aisi304" : /Ст(?:аль)?\s*20/i.test(item.family) ? "st20" : null;
    if (!material) return [];
    const length = Number(value("Длина, мм")), outer = Number(value("Диаметр, мм")), wall = Number(value("Толщина, мм"));
    const price = item.prices.find(p => p.currency === "RUB" && p.amount > 0 && /цен/i.test(p.label));
    return [{ id: item.id, kind: "threadEnd", threadGender: "male", material,
      name: String(value("Наименование") ?? item.family), dn: Number(value("DN")), pn: Number(value("PN")) || null,
      lengthMm: length > 0 ? length : null, outerDiameter: outer > 0 ? outer : null,
      innerDiameter: wall > 0 && outer > 2 * wall ? outer - 2 * wall : null, price: price?.amount ?? null,
      source: [value("Артикул"), value("Источник размеров"), value("Источник цены"), price?.label, value("Неподтверждённые данные")].filter(Boolean).join(" · ") || item.id }];
  });
}

/** Older pinned catalogues already contain the original component cards, including their prices. */
export function withCollectorThreadEnds(catalog: CollectorCatalog, items: readonly ComponentItem[]): CollectorCatalog {
  if (catalog.threadEndsIncluded) return catalog;
  return { ...catalog, threadEndsIncluded: true, components: [...catalog.components, ...collectorThreadEnds(items)] };
}

/** Axial coordinate of the deepest point of a perpendicular saddle, relative to the header axis. */
export function saddleStartMm(headerOd: number, branchOd: number, offset: number) {
  const radius = headerOd / 2;
  return Math.sqrt(Math.max(0, radius ** 2 - (Math.abs(offset) + branchOd / 2) ** 2));
}

/** The flat end of a saddle-cut blank must clear its highest point as well. */
export function saddleCrownMm(headerOd: number, branchOd: number, offset: number) {
  const radius = headerOd / 2;
  return Math.sqrt(Math.max(0, radius ** 2 - Math.max(0, Math.abs(offset) - branchOd / 2) ** 2));
}

/** Same OD tolerance as the welded fittings on the adjoining elevation insertion. */
export function compatibleWeldDiameters(a: number | null, b: number | null) {
  return a !== null && b !== null && a > 0 && b > 0 && Number(Math.abs(a - b).toFixed(9)) < 4;
}
