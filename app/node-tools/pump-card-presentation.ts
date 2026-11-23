import type { CatalogItem } from "./catalog-schema";
import type { Values } from "./schema";
import { pumpMountingSection } from "./pump-mounting-card";
import { pumpConnectionRow, pumpConnectionNotes } from "./pump-connection-card";

export type PumpDetailRow = { key: string; label: string; value: string; origin?: string };
export type PumpDetailSection = { id: string; title: string; rows: PumpDetailRow[]; note?: string; additional?: boolean; table?: { headings: string[]; rows: string[][] } };
export const CARD_SECTIONS: Record<string, string> = { electric: "Двигатель и электрика", connections: "Присоединения", dimensions: "Габариты и масса", mounting: "Монтажная сетка основания", materials: "Материалы", fluid: "Условия эксплуатации", price: "Цена за один насос", passport: "Паспортные характеристики модели", technicalSheet: "Заводской техлист ONIS", additional: "Дополнительные характеристики", curves: "Исходные точки характеристик", files: "Чертёж и документы", dimensionSymbols: "Обозначения размеров на чертеже", sources: "Источники и применимость", diagnostics: "Замечания к данным" };
export const CARD_MAIN_FIELDS: Record<string, string> = { power: "Мощность двигателя", voltage: "Напряжение", frequency: "Частота питания", rpm: "Частота вращения", mass: "Масса" };
export type CardPresentation = { sectionOrder: string[]; hiddenSections: string[]; mainFields: string[]; showPassport: boolean; showPrice: boolean; expandedDetails: boolean };
const object = (v: unknown): Values => v && typeof v === "object" && !Array.isArray(v) ? v as Values : {};
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const present = (v: unknown) => v != null && !(typeof v === "string" && (!v.trim() || /^(null|undefined|nan)$/i.test(v.trim())));
const NAMES: Record<string, string> = { water: "Чистая вода", wastewater: "Сточная вода", unknown: "Не подтверждено", conflict: "Конфликт источников", not_applicable: "Не применимо", confirmed_absent: "Отсутствует", confirmed_present: "Есть", source_value: "Данные источника", catalog_model_default: "Справочные данные модели", exact_variant: "Данные исполнения", body: "Корпус", casing: "Корпус", impeller: "Рабочее колесо", shaft: "Вал", seal: "Уплотнение", shaft_seal: "Уплотнение вала", mechanical_seal: "Торцевое уплотнение", base: "Основание", flange: "Фланцевое", flanged: "Фланцевое", thread: "Резьбовое", threaded: "Резьбовое", horizontal: "Горизонтальное", vertical: "Вертикальное", inline: "Соосное", model_reference: "Справочные размеры модели; исполнение не подтверждено", designation_reference: "Размеры обозначения; привязка к артикулу не подтверждена", variant_bound_designation: "Размеры обозначения, явно связанные с исполнением", variant_bound_family_geometry: "Геометрия основания типоразмера, явно связанная с исполнением", designation_scope_article_review: "Размеры обозначения; применимость к артикулу требует проверки", symbol_only: "Смысл обозначения не подтверждён", alternative_execution: "Другое исполнение", delta: "Треугольник (Δ)", star: "Звезда (Y)", mm: "мм", count: "шт." };
export function pumpDetailValue(v: unknown, digits = 2): string {
  if (!present(v) || typeof v === "number" && !finite(v)) return "Нет данных";
  if (typeof v === "number") return v.toLocaleString("ru-RU", { maximumFractionDigits: digits });
  if (typeof v === "boolean") return v ? "Да" : "Нет";
  return typeof v === "string" ? NAMES[v.trim()] ?? v.trim() : "Нет данных";
}
export function cardPresentation(v: Values = {}): CardPresentation {
  const keys = Object.keys(CARD_SECTIONS), list = (value: unknown, allowed: string[], fallback: string[]) => Array.isArray(value) ? [...new Set(value.filter((key): key is string => typeof key === "string" && allowed.includes(key)))] : fallback;
  const order = list(v.sectionOrder, keys, keys);
  return { sectionOrder: [...order, ...keys.filter(key => !order.includes(key))], hiddenSections: list(v.hiddenSections, keys, []), mainFields: list(v.mainFields, Object.keys(CARD_MAIN_FIELDS), ["power", "voltage", "frequency", "rpm"]), showPassport: v.showPassport !== false, showPrice: v.showPrice !== false, expandedDetails: v.expandedDetails === true };
}
const COMPONENTS: Record<string, string> = { body: "Корпус", casing: "Корпус", корпус: "Корпус", impeller: "Рабочее колесо", impeller_material: "Рабочее колесо", "рабочее колесо": "Рабочее колесо", shaft: "Вал", pump_shaft_material: "Вал", вал: "Вал", "вал насоса": "Вал", seal: "Уплотнение", shaft_seal: "Уплотнение", mechanical_seal: "Уплотнение", "уплотнение вала": "Уплотнение", "торцевое уплотнение": "Уплотнение", base: "Основание", основание: "Основание", pump_drum_material: "Цилиндр насосной части", цилиндр: "Цилиндр насосной части" };
const DIMENSIONS: Record<string, string> = { overall_length: "Длина", overall_width: "Ширина", overall_height: "Высота", base_length: "Длина основания", base_width: "Ширина основания", construction_length: "Строительная длина", flange_face_to_face: "Межфланцевая длина", flange_center_height: "Высота оси фланцев", pump_height_without_motor: "Высота насосной части без двигателя", mounting_hole_pitch_x: "Шаг креплений по X", mounting_hole_pitch_y: "Шаг креплений по Y" };
export function engineeringSections(item: CatalogItem): PumpDetailSection[] {
  const p = item.pump, e = object(p.electric), d = object(p.dimensions), base = object(d.baseGeometry), f = object(p.fluid), material = object(p.materials);
  const source = "Данные выбранного исполнения", rows: PumpDetailSection[] = [];
  const row = (key: string, label: string, value: unknown, unit = "", origin = source, digits = 2): PumpDetailRow => ({ key, label, value: pumpDetailValue(value, digits) + (present(value) && !(typeof value === "number" && !finite(value)) && unit ? " " + unit : ""), origin });
  const section = (id: string, entries: PumpDetailRow[], extra: Partial<PumpDetailSection> = {}) => rows.push({ id, title: CARD_SECTIONS[id], rows: entries, ...Object.fromEntries(Object.entries(extra).filter(entry => entry[1] !== undefined)) });
  const ratings = Array.isArray(e.ratings) ? e.ratings.map(object) : [];
  const voltage = ratings.length ? ratings.map(r => pumpDetailValue(r.voltageV, 0)).join(" / ") : e.voltageV ?? p.voltage;
  section("electric", [row("power", "Мощность двигателя", p.power, "кВт"), row("voltage", "Напряжение", voltage, "В"), row("frequency", "Частота питания", p.frequencyHz, "Гц"), row("rpm", "Частота вращения", p.speedRpm, "об/мин", source, 0), ...(!ratings.length && present(e.phaseCount) ? [row("phases", "Число фаз", e.phaseCount, "", source, 0)] : [])], ratings.length ? { table: { headings: ["Напряжение, В", "Ток, А", "Фазы", "Схема подключения"], rows: ratings.map(r => [pumpDetailValue(r.voltageV, 0), pumpDetailValue(r.currentA), pumpDetailValue(r.phaseCount, 0), pumpDetailValue(r.connectionScheme)]) } } : {});
  const spatial = p.type === "horizontal_multistage" ? p.spatialData : undefined;
  const outlet = spatial?.ports.find(port => port.id === "outlet");
  const baseZ = spatial?.boundsMm[2];
  const portRows = spatial && outlet && finite(baseZ) ? [
    row("inletHeight", "Высота оси всасывания от основания", -baseZ, "мм", spatial.source),
    row("outletOffset", "Расстояние от входного торца до оси напора", outlet.point[0], "мм", outlet.source),
    row("outletElevation", "Высота напорного торца от основания", outlet.point[2] - baseZ, "мм", outlet.source),
  ] : [];
  const connectionNote = [pumpConnectionNotes(p as unknown as Values), ...(spatial?.issues ?? [])].filter(Boolean).join(" ");
  section("connections", portRows, { note:connectionNote, table: { headings: ["Патрубок", "Присоединение", "PN фланца", "Рабочее давление", "Тип", "Стандарт", "Высота оси"], rows: [pumpConnectionRow(p as unknown as Values,"inlet"),pumpConnectionRow(p as unknown as Values,"outlet")] } });
  const dimensionRows = Object.entries(DIMENSIONS).flatMap(([key, label]) => present(d[key]) ? [row(key, label, d[key], "мм", pumpDetailValue(d.scope), 1)] : present(base[key]) ? [row(key, label, base[key], "мм", pumpDetailValue(base.scope), 1)] : []);
  section("dimensions", [row("mass", "Масса", p.weightKg, "кг", p.weightSource??source, 1), ...dimensionRows], { note: [typeof d.note === "string" && d.note ? d.note : present(d.scope) ? pumpDetailValue(d.scope) : "", present(base.scope) ? pumpDetailValue(base.scope) : "", p.physicalNote ?? ""].filter(Boolean).join(". ") });
  const mountingSection=pumpMountingSection(p);
  if(mountingSection)rows.push(mountingSection);
  const symbols = [d, base].flatMap(part => Array.isArray(part.sourceValues) ? part.sourceValues.map(object).filter(v => present(v.symbol)).map(v => [pumpDetailValue(v.symbol), pumpDetailValue(v.valueMm ?? v.value, 1), pumpDetailValue(v.unit ?? "mm"), pumpDetailValue(v.name), pumpDetailValue(part.scope)]) : []);
  if (symbols.length) section("dimensionSymbols", [], { additional: true, note: "Обозначения сохранены по чертежу. Символ сам по себе не определяет назначение размера.", table: { headings: ["Символ", "Значение", "Ед.", "Назначение по источнику", "Применимость"], rows: symbols } });
  const components = Array.isArray(material.components) ? material.components.map(object) : [];
  const materialRows: PumpDetailRow[] = [];
  for (const c of components) {
    const label = COMPONENTS[String(c.component).toLowerCase()];
    if (!label) continue;
    const value = c.state === "conflict" ? pumpDetailValue(c.material) + " · Конфликт источников" : ["confirmed_absent", "not_applicable"].includes(String(c.state)) ? c.state : c.material ?? c.state;
    const entry = row("material" + materialRows.length, label, value, "", pumpDetailValue(material.scope));
    if (!materialRows.some(r => r.label === entry.label && r.value === entry.value)) materialRows.push(entry);
  }
  if (!materialRows.some(r => r.label === "Уплотнение") && present(material.sealDescription)) materialRows.push(row("sealDescription", "Уплотнение по источнику", material.sealDescription, "", pumpDetailValue(material.scope)));
  if (present(material.sealCode)) materialRows.push(row("sealCode", "Обозначение уплотнения", material.sealCode));
  if (materialRows.length) section("materials", materialRows, { note: present(material.scope) ? pumpDetailValue(material.scope) : undefined });
  const fluidRows = [row("medium", "Среда", f.medium ?? p.medium), ...[["temperatureMinC", "Минимальная температура", "°C"], ["temperatureMaxC", "Максимальная температура", "°C"], ["maxWorkingPressureBar", "Максимальное рабочее давление", "бар"]].flatMap(([key, label, unit]) => present(f[key]) ? [row(key, label, f[key], unit)] : [])];
  const limits = object(f.operatingLimits), envelope = object(f.seriesEnvelope);
  const seriesOrigin = "Справочные условия серии; применимость к материалу уплотнения не подтверждена";
  const limitOrigin = Object.keys(limits).length ? "Условия выбранного исполнения" : "Справочные условия серии; применимость к материалу уплотнения не подтверждена";
  for (const [key, label] of [["liquid_min_c", "Минимальная температура жидкости"], ["liquid_standard_max_c", "Максимальная температура жидкости — стандартное исполнение"], ["ambient_max_c", "Максимальная температура воздуха"]]) if (present(limits[key] ?? envelope[key])) fluidRows.push(row(key, label, limits[key] ?? envelope[key], "°C", present(limits[key]) ? limitOrigin : seriesOrigin));
  if (present(limits.liquid_high_temperature_option_max_c)) fluidRows.push(row("temperatureOption", "Температура для специального высокотемпературного исполнения", limits.liquid_high_temperature_option_max_c, "°C", "Дополнительное исполнение; наличие у выбранного насоса не подтверждено"));
  section("fluid", fluidRows, { note: [present(f.pressureTemperatureCondition) ? "Условие давления: " + pumpDetailValue(f.pressureTemperatureCondition) : "", !Object.keys(limits).length && Object.keys(envelope).length ? limitOrigin : "", present(limits.liquid_high_temperature_option_max_c) ? "Повышенная температура допустима только для специального исполнения, которое требует отдельного подтверждения." : ""].filter(Boolean).join(". "), ...(Array.isArray(f.pressureRatings) && f.pressureRatings.length ? { table: { headings: ["Температура, °C", "Рабочее давление, бар"], rows: f.pressureRatings.map(object).map(r => [pumpDetailValue(r.temperatureC), pumpDetailValue(r.maxWorkingPressureBar)]) } } : {}) });
  section("price", [row("price", p.priceKind === "net" ? "Закупочная цена из каталога" : p.priceKind === "list" ? "Прайсовая цена из каталога" : "Цена из каталога", p.price, p.priceCurrency ?? ""), ...(present(p.availability) ? [row("availability", "Наличие по источнику", p.availability)] : [])], { note: p.priceKind === "net" ? "Цена за один насос. Скидка уже учтена; повторно не применяется. В подборе цена может быть пересчитана в рубли по курсу проекта." : "Цена за один насос в валюте источника. Закупочная цена в подборе учитывает настройки скидки и курс проекта. Налоговые условия — только по документу поставщика." });
  section("passport", [row("nominalQ", "Номинальный расход", p.nominalFlow, "м³/ч", "Справочные данные модели"), row("nominalH", "Номинальный напор", p.ratedHead, "м", "Справочные данные модели"), ...(present(p.efficiency) ? [row("nominalEta", "КПД модели", p.efficiency, "%", "Справочные данные модели")] : []), ...(present(f.nominalNpshrM) ? [row("nominalNpshr", "Номинальный NPSHr насоса", f.nominalNpshrM, "м", "Справочные данные модели")] : [])], { additional: true, note: "Паспортные значения модели не являются рабочей точкой установки. NPSHr — требование насоса, а не располагаемый кавитационный запас системы." });
  if (p.technicalSheet?.length) {
    const units: Record<string,string> = {mm:"мм",kg:"кг",bar:"бар",month:"мес.","kg/m³":"кг/м³"};
    const format = (key: string, value: string | number) => {
      if (typeof value !== "string" || !["packagingDimensionsMm","flange.pnOptions"].includes(key)) return value;
      try {
        const values: unknown = JSON.parse(value);
        return Array.isArray(values) && values.every(finite) ? values.join(key === "packagingDimensionsMm" ? " × " : " / ") : value;
      } catch { return value; }
    };
    section("technicalSheet", p.technicalSheet.map(p => row(p.key,p.label,format(p.key,p.value),units[p.unit ?? ""] ?? p.unit ?? "",
      p.page === 41 ? "Каталог ONIS, страница PDF 41" : "Техлист ONIS, стр. " + p.page)),
    {additional:true,note:"Масса и размеры приведены по заводскому документу. При расхождении источников значения для расчёта показаны отдельно в разделе «Габариты и масса»."});
  }
  const extras = [["protectionClass", "Степень защиты"], ["insulationClass", "Класс изоляции"], ["efficiencyClass", "Класс энергоэффективности"], ["poleCount","Число полюсов"]].flatMap(([key, label]) => present(e[key]) ? [row(key, label, e[key])] : []);
  if (!ratings.length && present(e.currentA)) extras.push(row("current", "Ток при указанном напряжении", e.currentA, "А"));
  if (present(p.mounting?.hasSensors)) extras.push(row("sensors", "Наличие датчиков", p.mounting!.hasSensors));
  if (extras.length) section("additional", extras, { additional: true });
  const priceSource = object(item.provenance.priceSnapshot), evidence = object(item.provenance.dimensions);
  const origins: PumpDetailRow[] = [row("catalog", "Характеристики", "Закреплённый снимок нового каталога", "", ""), row("nominal", "Номинальные Q/H", "Модель; применимость к исполнению проверяется отдельно", "", "")];
  for (const [key, label, value] of [["dimensionScope", "Применимость размеров", d.scope], ["baseScope", "Применимость основания", base.scope], ["document", "Документ размеров", evidence.document], ["page", "Страница", evidence.printedPage ?? evidence.page], ["priceDate", "Дата цены", priceSource.source_date]] as const) if (present(value)) origins.push(row(key, label, value, "", ""));
  origins.push(row("priceBasis", "Источник цены", "Связанный с исполнением ценовой снимок; идентификаторы доступны в инспекторе редактора", "", ""));
  section("sources", origins, { additional: true });
  return rows;
}
