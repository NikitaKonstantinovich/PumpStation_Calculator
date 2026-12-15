import snapshot from "../data/fastener-cards.json";
import supplement from "../data/flange-hardware-supplement.json";
import type { BindingCatalog } from "./collector-catalog";
import type { ComponentItem } from "./component-database-types";
import { documentPath } from "./product-card";

export type FastenerCard = {
  id: string; family_code: string; name: string; kind: string; nominal_mm: number;
  standard: string | null; material: string | null; coating: string | null; strength_class: string | null;
  manufacturer: string | null; article: string | null; document_sha256: string | null; price_date: string | null;
  length_mm: number | null; width_mm: number | null; pitch_mm: number | null; inner_mm: number | null;
  outer_mm: number | null; mass_kg: number | null; estimated_mass_note: string | null; unit_price: number | null;
};
export type FastenerComponent = BindingCatalog["items"][number] & ComponentItem;
const supplements = new Map(supplement.map(item => [item.id, item]));
export const fastenersForReview = new Set(["метизы-002-r0063", "метизы-002-r0064"]);

export function fastenerComponent(card: FastenerCard): FastenerComponent {
  const origin = supplements.get(card.id);
  const imported = /^(.*)-r(\d+)$/.exec(card.id);
  const attributes = {
    Наименование: card.name, "Тип изделия": card.kind, Стандарт: card.standard, Артикул: card.article,
    Изготовитель: card.manufacturer, Материал: card.material, Покрытие: card.coating, "Класс прочности": card.strength_class,
    "Диаметр резьбы, мм": card.nominal_mm, [card.kind === "Шпилька" ? "Длина шпильки, мм" : "Длина болта, мм"]: card.length_mm,
    "Ширина, мм": card.width_mm, "Шаг резьбы": card.pitch_mm, "Внутренний диаметр, мм": card.inner_mm,
    "Наружный диаметр, мм": card.outer_mm, "Масса, кг": card.mass_kg, "Дата цены": card.price_date,
    Документация: documentPath(card.document_sha256),
  };
  return {
    id: card.id, catalogId: "метизы", family: card.name, productCard: "fastener",
    tableId: origin?.tableId ?? imported?.[1] ?? card.family_code,
    sourceSheet: origin?.sourceSheet ?? "Метизы", sourceRow: origin?.sourceRow ?? Number(imported?.[2] ?? 0),
    fields: Object.entries(attributes).filter(([,value]) => value != null)
      .map(([column,value]) => ({column, headerPath:[column], value})),
    prices: card.unit_price == null ? [] : [{label:"Цена, ₽/шт.", amount:card.unit_price, currency:"RUB", sourceColumn:"unit_price"}],
    ...(card.estimated_mass_note ? {massProvenance: {estimated:true, source:card.estimated_mass_note}} : {}),
  };
}
export const shippedFasteners = snapshot.map(fastenerComponent);
const importedIds = new Set(shippedFasteners.map(item => item.id));

// Preserve the position of each replaced item: equal-size hardware selection is stable.
// Retire only identities owned by this catalogue. Frame hardware has independent revisions.
export function replaceFasteners<T extends {id?: unknown; catalogId?: unknown}>(items: readonly T[], cards: readonly FastenerComponent[]) {
  const remaining = new Map(cards.map(card => [card.id, card]));
  const owned = new Set([...importedIds, ...remaining.keys(), ...fastenersForReview]);
  const result: (T | FastenerComponent)[] = [];
  for (const item of items) {
    const id = String(item.id);
    if (item.catalogId !== "метизы" || !owned.has(id)) { result.push(item); continue; }
    const current = remaining.get(id);
    if (current) { result.push(current); remaining.delete(id); }
  }
  return [...result, ...remaining.values()];
}
