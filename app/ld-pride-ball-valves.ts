import { componentFieldLabel, type ComponentItem } from "./component-database-types";

const models = new Map([
  [15, { equipmentId: "шаровые-краны-001-r0193", pn: 40 }],
  [20, { equipmentId: "шаровые-краны-001-r0194", pn: 40 }],
  [25, { equipmentId: "шаровые-краны-001-r0195", pn: 40 }],
  [32, { equipmentId: "шаровые-краны-001-r0196", pn: 25 }],
  [40, { equipmentId: "шаровые-краны-001-r0197", pn: 25 }],
  [50, { equipmentId: "шаровые-краны-001-r0198", pn: 25 }],
]);

export function ldPrideBallValveModel(item: ComponentItem, dn: number | undefined) {
  const model = dn === undefined ? undefined : models.get(dn);
  if (!model || item.catalogId !== "шаровые-краны") return undefined;

  const field = (pattern: RegExp) => String(item.fields.find(f => pattern.test(componentFieldLabel(f)))?.value ?? "").trim();
  const manufacturer = field(/^(?:Производитель|Бренд|Торговая марка)$/i);
  if (manufacturer && !/^(?:LD(?:\s+Pride)?|ЛД(?:\s+Прайд)?)$/iu.test(manufacturer)) return undefined;
  if (/НР|наруж/i.test(field(/^(?:Резьбовое соединение|Тип резьбы)$/i)) ||
      /бабочк/i.test(`${item.family} ${field(/^(?:Исполнение|Управление|Рукоятка)$/i)}`)) return undefined;

  const article = field(/^Артикул$/i).toUpperCase().replace(/\s/g, "").replace(/^LD(?:PRIDE)?\.?/, "");
  if (article) {
    const execution = article.replaceAll("В", "B").replaceAll("Р", "P");
    return article === `47.301.${dn}.0` || execution === `47.${dn}.B-B.P` ? model : undefined;
  }
  // Rows from the original price table omit the manufacturer and article.
  return item.id === model.equipmentId && /латун/i.test(item.family) && /ручка[\s—–-]*рычаг/i.test(item.family) ? model : undefined;
}
