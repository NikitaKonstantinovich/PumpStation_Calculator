import type { ComponentItem } from "./component-database-types";
import type { EquipmentRow } from "./equipment-admin";

export const UNION_CATALOG_ID = "американки";
export const UNION_CATALOG_NAME = "Американки";
export const UNION_EQUIPMENT_CATEGORY = `binding:${UNION_CATALOG_ID}`;
export const INSERTION_CATALOG_ID = "расчётные-вставки";
export const INSERTION_CATALOG_NAME = "Расчётные вставки";

// Older binding imports can contain copies of the supplements now owned by the union catalogue.
export function isReplacedBindingItem(item: { id?: unknown; catalogId?: unknown }) {
  return item.catalogId === UNION_CATALOG_ID || /^suction-table:(?:rf-\d+|union-(?:valtec-)?\d+)$/.test(String(item.id));
}

export const unionCardSections = [
  { name: "Изделие", fields: ["Артикул", "Изготовитель"] },
  { name: "Присоединения", fields: ["DN", "PN", "Резьба со стороны насоса", "Резьба с другой стороны", "Резьба", "Стандарт резьбы"] },
  { name: "Материалы, размеры и масса", fields: ["Материал корпуса", "Покрытие", "Материал уплотнения", "Габаритная длина, мм", "Масса, кг"] },
  { name: "Цена и документация", fields: ["Цена, ₽/шт.", "Дата цены", "Документация", "3D-модель"] },
];

export function threadedUnionEquipment(item: ComponentItem): EquipmentRow {
  const quote = item.prices[0];
  return {
    key: `equipment:${item.id}`, category: UNION_EQUIPMENT_CATEGORY, categoryName: UNION_CATALOG_NAME,
    name: item.family, productCard:"union", pump: false, active: true, incomplete: !quote, sources: {},
    values: {
      ...Object.fromEntries(item.fields.map(field => [field.column === "Материал" ? "Материал корпуса"
        : field.column === "Уплотнение" ? "Материал уплотнения" : field.column, field.value])),
      "Цена, ₽/шт.": quote?.amount ?? null, "3D-модель":null,
    },
  };
}
