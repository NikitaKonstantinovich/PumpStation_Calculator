import snapshot from "../data/threaded-unions.json";
import type { ComponentItem } from "./component-database-types";
import { UNION_CATALOG_ID } from "./threaded-union-card";
import { documentPath } from "./product-card";

type Family = typeof snapshot.families[number];
type Variant = typeof snapshot.variants[number];
export type ThreadedUnionCard = Omit<Family, "code"> & Omit<Variant, "family_code">;

export function threadedUnionComponent(card: ThreadedUnionCard): ComponentItem {
  const ends = `${card.pump_end}/${card.pipe_end}`;
  const name = ["Американка", card.brand ?? card.material, card.article ?? card.series, ends, `DN${card.dn}`].filter(Boolean).join(" ");
  const attributes = {
    Артикул: card.article, Изготовитель: card.manufacturer, DN: card.dn, PN: card.pn,
    "Резьба со стороны насоса": card.pump_end, "Резьба с другой стороны": card.pipe_end, Резьба: card.thread,
    "Стандарт резьбы": card.thread_standard, Материал: card.material, Покрытие: card.finish, Уплотнение: card.seal_material,
    "Габаритная длина, мм": card.length_mm,
    "Масса, кг": card.mass_kg, "Дата цены": card.price_date,
    Документация: documentPath(card.document_sha256),
  };
  return {
    id: card.id, catalogId: UNION_CATALOG_ID, family: name, productCard:"union",
    ...(card.mass_kg == null ? {} : {massProvenance:{estimated:card.mass_kind === "analogue", source:[card.mass_note, card.mass_reference].filter(Boolean).join(" ")}}),
    fields: Object.entries(attributes).filter(([, value]) => value != null)
      .map(([column, value]) => ({ column, headerPath: [column], value })),
    prices: card.price_kopecks == null ? [] : [{ label: "Цена, ₽/шт.", amount: card.price_kopecks / 100, currency: "RUB" }],
  };
}

const families = new Map(snapshot.families.map(family => [family.code, family]));
export const shippedThreadedUnions = snapshot.variants.map(variant => {
  const family = families.get(variant.family_code);
  if (!family) throw new Error(`Отсутствует семейство американки ${variant.id}`);
  return threadedUnionComponent({ ...variant, ...family });
});
