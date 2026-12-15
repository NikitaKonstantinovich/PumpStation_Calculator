import { isReonButterfly, reonControlKitId, type FlangeValveBrand } from "./reon-valves";
import type { AssemblyComponent } from "./suction-catalog";
import { field, itemDn, type lineSpecParts } from "./line-spec-parts";

export const VALVE_LIMIT_SWITCHES_REVISION = "valve-limit-positions-v5-reon-dn25-32";

function supportsSmallReonBracket(valve: AssemblyComponent) {
  const flange = field(valve, /^Верхний фланец ISO 5211$/i);
  const circle = field(valve, /^Крепление, Ø окружности, мм$/i);
  // Older cards can omit these dimensions. The 025/032RSV811 article has an F05 mount.
  return (flange == null || String(flange).trim().toUpperCase() === "F05")
    && (circle == null || Number(String(circle).trim().replace(",", ".")) === 50);
}

/** The shared RSV811 DN25/32 body uses the same Ø50 bracket and EKF switches as
 * the small DENDOR assembly. Larger RSV811 sizes use their REON kit card. */
export function addValveLimitSwitches(parts: ReturnType<typeof lineSpecParts>, items: AssemblyComponent[], prefix: string, count: number, dn: number, valve?: AssemblyComponent, brand: FlangeValveBrand = isReonButterfly(valve) ? "reon" : "dendor") {
  const smallReon = brand === "reon" && (dn === 25 || dn === 32);
  const matchingReon = valve && isReonButterfly(valve) && valve.id.endsWith(`-dn${dn}`) && itemDn(valve) === dn;
  if (brand === "reon" && !smallReon) {
    const id = matchingReon ? reonControlKitId(dn) : undefined;
    const kit = id && items.find(item => item.id === id);
    parts.add(`${prefix}-limit-switches-kit`, `Комплект РЕОН для RSV811 DN${dn} — площадка и 2 концевика KZ-8111`,
      count, `1 площадка и 2 выключателя на затвор × ${count} затв.`, kit || undefined, "компл.", undefined,
      kit ? String(field(kit, /^Источник$/i)) : `Требуется согласовать комплект КВ для РЕОН RSV811 DN${dn}.`);
    return;
  }
  const range = smallReon || [50, 65, 80].includes(dn) ? [50, 80] : [100, 125, 150].includes(dn) ? [100, 150] : null;
  const bracketId = range ? `кронштейны-001-r000${range[0] === 50 ? 5 : 6}` : undefined;
  const candidate = items.find(item => item.id === bracketId);
  const bracketName = candidate ? String(field(candidate, /^Название$|^Наименование$/i) ?? "") : "";
  const valveMatches = smallReon ? matchingReon : valve && /\b017W\b/i.test(valve.family) && itemDn(valve) === dn;
  const mountMatches = !smallReon || (valve && supportsSmallReonBracket(valve));
  const bracket = valveMatches && mountMatches && candidate?.catalogId === "кронштейны" && /Dendor/i.test(bracketName) && range?.every(size => new RegExp(`DN${size}\\b`, "i").test(bracketName)) ? candidate : undefined;
  const reason = !valveMatches ? `Сначала подтвердите затвор ${smallReon ? "РЕОН RSV811" : "Dendor 017W"} DN${dn}.`
    : !mountMatches ? `Для малого кронштейна на РЕОН RSV811 DN${dn} требуется верхний фланец F05 со сверловкой Ø50 мм. Проверьте размеры в карточке затвора.`
    : !range ? `В каталоге нет подтверждённой цены кронштейна для Dendor 017W DN${dn}. Требуется подбор конкретного исполнения.`
    : !bracket ? `Кронштейн Dendor DN${range[0]}–${range[1]} отсутствует в каталоге или его применимость изменилась.` : "";
  const application = smallReon ? `РЕОН RSV811 DN${dn}, фланец F05, Ø50 мм` : `DN затвора ${dn}`;
  parts.add(`${prefix}-limit-switches-bracket`, bracket ? `Кронштейн концевых выключателей Dendor 017W DN${range![0]}–${range![1]}` : `Кронштейн концевых выключателей для затвора DN${dn}`, count,
    `1 кронштейн на затвор × ${count} затв.; ${application}`, bracket, "шт.", undefined,
    reason || `${bracket!.sourceSheet}!строка ${bracket!.sourceRow}; ${bracketName}. Цена отдельного кронштейна из каталога.`);
  const sensor = items.find(item => item.id === "кипиа-004-r0028" && item.catalogId === "кипиа" && /EKF/i.test(item.family) && /^TZ[\s-]*8111$/i.test(String(field(item, /^Исполнение$/i) ?? "")));
  parts.add(`${prefix}-limit-switches-switch`, "Концевой выключатель TZ-8111 PROxima, EKF", count * 2,
    `2 выключателя на затвор (положения «открыт» и «закрыт») × ${count} затв.`, sensor, "шт.", undefined,
    sensor ? `${sensor.sourceSheet}!строка ${sensor.sourceRow}; TZ-8111 подтверждён изображением пользователя 29.10.2026. Цена за один выключатель из каталога.` : "TZ-8111 отсутствует в каталоге; другой концевой выключатель автоматически не подставляется.");
}
