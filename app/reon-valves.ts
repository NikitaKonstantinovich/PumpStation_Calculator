import type { SettingsEntity } from "./project-config";
import type { AssemblyComponent } from "./suction-catalog";
import catalog from "../data/reon-valves.json";

export type FlangeValveBrand = "reon" | "dendor";
export const flangeValveBrand = (settings: Pick<SettingsEntity, "dendorValves">): FlangeValveBrand =>
  settings.dendorValves === true ? "dendor" : "reon";
export const reonValveColor = ({ stationType }: Pick<SettingsEntity, "stationType">) =>
  stationType === "fire" || stationType === "combined" ? "red" as const : "blue" as const;

type ValveKind = "butterfly" | "check";
type ValveColor = "red" | "blue";
export const reonValveFamily = (kind: ValveKind, color: ValveColor) =>
  kind === "butterfly" ? "RSV811" : color === "red" ? "RSV30RED-T" : "RSV32-T";
export const reonValveId = (kind: ValveKind, color: ValveColor, dn: number) => kind === "butterfly"
  ? `reon:rsv811-${color}-dn${dn}` : `reon:${reonValveFamily(kind, color).toLowerCase()}-dn${dn}`;
export const isReonButterfly = (item?: Pick<AssemblyComponent, "id">) => /^reon:rsv811-(?:red|blue)-dn\d+$/.test(item?.id ?? "");
export function isDendorValve(item: Pick<AssemblyComponent, "id" | "family" | "fields">) {
  if (item.id.startsWith("reon:")) return false;
  const manufacturer = item.fields.find(field => /^(Производитель|Бренд)$/i.test(field.headerPath.at(-1) ?? ""))?.value;
  if (manufacturer) return /^(Dendor|Дендор)$/i.test(String(manufacturer).trim());
  return /\b(?:Dendor|017W|012F|KMS)\b|\b010[СC](?=\.|\s|$)|Дендор/i.test(item.family);
}
export const needsLineValveControls = (settings: Pick<SettingsEntity, "stationType">, secondary: boolean) =>
  settings.stationType === "utility" || settings.stationType === "combined" || (settings.stationType === "fire" && !secondary);

function component(id: string, catalogId: string, family: string, fields: Record<string, string | number>, amount: number | null, execution?: string): AssemblyComponent {
  return { id, catalogId, family, sourceSheet: "Каталог РЕОН",
    fields: Object.entries(fields).map(([column,value]) => ({ column, headerPath: [column], value })),
    prices: amount === null ? [] : [{ label: execution ? `${execution} / Цена РЕОН, ₽` : "Цена РЕОН, ₽", amount, currency: "RUB" }],
  };
}

const butterfly = catalog.RSV811;
const valves = (["red", "blue"] as const).flatMap(color => {
  const isBlue = color === "blue";
  const series = isBlue ? "RSV32-T" : "RSV30RED-T";
  const check = catalog[series];
  const checks = check.items.map(row => component(reonValveId("check", color, row.dn), "обратные-клапаны",
    `Обратный клапан двухстворчатый межфланцевый РЕОН ${series} DN${row.dn}`,
    { DN: `DN${row.dn}`, PN: "PN16", Артикул: row.article, "Материал корпуса": "Серый чугун GG25",
      "Строительная длина, мм": row.length, "Масса, кг": row.mass, Источник: `${check.source}?oid=${row.oid}` }, row.price));
  const butterflies = butterfly.items.map(row => component(reonValveId("butterfly", color, row.dn), "затворы",
    `Затвор дисковый межфланцевый РЕОН RSV811 DN${row.dn} · ${isBlue ? "синий корпус по заказу" : "красный корпус"}`,
    { DN: `DN${row.dn}`, PN: "PN16", Артикул: row.article, "Материал корпуса": "Высокопрочный чугун GGG40", "Исполнение": "Рукоятка",
      "Строительная длина, мм": row.length, "Масса, кг": row.mass, "Верхний фланец ISO 5211": row.topFlange,
      "Крепление, Ø окружности, мм": row.boltCircle, Источник: `${butterfly.source}?oid=${row.oid}` },
    isBlue ? null : row.price, "Рукоятка"));
  return [...checks, ...butterflies];
});

const kits = catalog.kits.items.map(({dn, oid, price}) => component(`reon:rsv811-kv-${dn}`, "кипиа",
  `Комплект концевых выключателей РЕОН для RSV811 DN${dn}`,
  { "Диаметр затвора": `DN${dn}`, "Исполнение": "Крепёжная площадка и 2 выключателя RUICHI KZ-8111", Источник: `${catalog.kits.source}?oid=${oid}` }, price));

export function reonControlKitId(dn: number): string | undefined {
  const range = catalog.kits.items.find(kit => {
    const [min, max = min] = kit.dn.split("-").map(Number);
    return dn >= min && dn <= max;
  });
  return range ? `reon:rsv811-kv-${range.dn}` : undefined;
}

export const reonValveItems = [...valves, ...kits];
