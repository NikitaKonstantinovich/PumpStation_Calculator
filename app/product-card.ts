import type { ComponentItem } from "./component-database-types";
import type { EquipmentRow } from "./equipment-admin";

export const documentPath = (hash: string | null | undefined) =>
  hash && /^[0-9a-f]{64}$/.test(hash) ? `/api/pumps/catalog-drawings/${hash}.pdf` : null;

export const fastenerIdentity = ["Тип изделия", "Стандарт", "Артикул", "Изготовитель", "Материал", "Покрытие", "Класс прочности"];
function fastenerDimensions(kind: unknown) {
  if (kind === "Шайба") return ["Под резьбу крепежа", "Толщина шайбы, мм", "Внутренний диаметр, мм", "Наружный диаметр, мм"];
  const length = kind === "Гайка" ? "Высота гайки, мм" : kind === "Заклёпка резьбовая" ? "Ширина по каталогу, мм" : "Длина, мм";
  return ["Номинальная резьба", length, "Шаг резьбы, мм"];
}
export function fastenerSections(row: EquipmentRow) {
  const files = ["Масса, кг/шт.", "Цена, ₽/шт.", "Дата цены", "Документация", "3D-модель"];
  if (row.values["Конфигурация 3D-модели"]) files.push("Конфигурация 3D-модели");
  if (row.values["Проверка размеров"]) files.push("Проверка размеров");
  return [
    {name:"Характеристики изделия", fields:fastenerIdentity},
    {name:"Размеры", fields:fastenerDimensions(row.values["Тип изделия"])},
    {name:"Стоимость, масса и файлы", fields:files},
  ];
}
export function fastenerEquipment(item: ComponentItem): EquipmentRow {
  const data = Object.fromEntries(item.fields.map(f => [f.column, f.value]));
  const kind = data["Тип изделия"];
  const [nominal, length] = fastenerDimensions(kind);
  return {
    key:`equipment:${item.id}`, category:"binding:метизы", categoryName:"Метизы", name:item.family,
    productCard:"fastener", pump:false, active:true, incomplete:!item.prices.length || data["Масса, кг"] == null, sources:{},
    values:{
      ...Object.fromEntries(fastenerIdentity.map(key => [key, data[key] ?? null])),
      [nominal]: data["Диаметр резьбы, мм"],
      [length]: data["Длина болта, мм"] ?? data["Длина шпильки, мм"] ?? data["Ширина, мм"] ?? null,
      ...(kind === "Шайба" ? {"Внутренний диаметр, мм":data["Внутренний диаметр, мм"] ?? null, "Наружный диаметр, мм":data["Наружный диаметр, мм"] ?? null}
        : {"Шаг резьбы, мм":data["Шаг резьбы"] ?? null}),
      "Масса, кг/шт.": data["Масса, кг"] ?? null, "Цена, ₽/шт.": item.prices[0]?.amount ?? null,
      "Дата цены": data["Дата цены"] ?? null, Документация: data.Документация ?? null, "3D-модель":null,
    },
  };
}
