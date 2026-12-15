import { makeField, type Field, type NodeType } from "../engineering/schema";
import type { ComponentsDatabase } from "../component-database-types";
import type { ProjectConfig, SpecItem, SpecSection } from "../project-config";
import type { Pump } from "../pump-catalog";
import type { StationSpecificationResources } from "../station-specification";
import type { SpecificationReadiness } from "../specification-readiness";
import type { Diagnostic, ParameterBinding } from "./schema";

export type SpecificationManualRow = {
  id: string; name: string; details: string; quantity: number; unit: string;
  price: number | null; section: SpecSection; description: string; confirmed: boolean;
};
export type SpecificationResult = { project: ProjectConfig; pumps: Pump[]; resources: StationSpecificationResources; issues: Diagnostic[] };
export type SpecificationData = {
  status: "ready" | "empty"; message: string; project?: ProjectConfig; items: SpecItem[];
  readiness?: SpecificationReadiness; database?: ComponentsDatabase; manualRows: SpecificationManualRow[];
  noticePolicy?: import("./specification-notices").SpecificationNoticePolicy;
};
export type SpecificationBindings = { manual?: ParameterBinding; hydraulic?: ParameterBinding; dn?: ParameterBinding; frame?:ParameterBinding };
export const SPECIFICATION_GROUPS: Array<{ number: number; title: string; sections: Array<{ id: SpecSection; title?: string }> }> = [
  { number: 1, title: "Насосы", sections: [{ id: "pump" }] }, { number: 2, title: "Шкаф управления", sections: [{ id: "control" }] },
  { number: 3, title: "Рама", sections: [{ id: "frame" }] },
  { number: 4, title: "Сборочный комплект гидравлики", sections: [{ id: "suction", title: "Всасывающая линия" }, { id: "discharge", title: "Напорная линия" }] },
  { number: 5, title: "Сборочный комплект электрики", sections: [{ id: "electrical" }] },
  { number: 6, title: "Трудозатраты", sections: [{ id: "labor" }] },
  { number: 7, title: "Наценка", sections: [{ id: "markup" }] },
  { number: 8, title: "Прочие опции", sections: [{ id: "other" }] },
];
export const SPECIFICATION_OPERATIONS = ["spec.pumps", "spec.cabinet", "spec.frame", "spec.lines", "spec.linesAutomatic", "spec.options", "electrical.selectKit", "spec.finalize", "spec.readiness", "spec.notices", "spec.masses", "ui.componentMasses", "ui.specification", "spec.stationResults", "ui.stationResults"] as const;
const field = (key: string, name: string, meaning: string, kind: Field["kind"] = "object", direction: Field["direction"] = "input"): Field => makeField(key, name, kind, meaning, "", direction);
const output = (key: string, name: string, meaning: string) => field(key, name, meaning, "object", "output");
export function specificationNodeTypes(): NodeType[] {
  const types: NodeType[] = [];
  const add = (id: string, name: string, description: string, fields: Field[]) => types.push({ id, name, description, category: id.startsWith("ui.") ? "Интерфейс спецификации" : "Спецификация", operation: id, formulas: {}, fields });
  add("spec.pumps", "Насосы и ручные позиции спецификации", "Принимает результат конструктора, подтверждённые насосы и закреплённый каталог комплектующих. Рассчитывает закупочные цены и количества рабочих и резервных насосов. Ручные позиции не подменяют автоматически рассчитанные узлы.", [field("collectors", "Результат конструктора коллекторов", "stationCollectorResult"), field("resources", "Каталог комплектующих и шкафов", "stationCatalogResources"), field("manualRows", "Ручные позиции", "specManualRows", "array"), field("hydraulicOptions", "Настройки изделий гидравлики", "hydraulicOptions"), output("batch", "Насосы и состав", "stationPumpRows")]);
  add("spec.cabinet", "Подбор шкафа управления", "Подбирает шкаф по подтверждённым насосам, количеству и типу станции. Неизвестные цены и отсутствие исполнения остаются явными замечаниями.", [field("batch", "Насосы и состав", "stationPumpRows"), {...field("configured", "Конфигуратор ШУ", "stationCabinetResult"), required:false}, output("value", "Состав со шкафом", "stationCabinetRows")]);
  add("spec.frame", "Подбор рамы станции", "Применяет правила подбора рамы по выбранным насосам, массе и монтажным данным. Неполные сведения не заменяются предположениями.", [field("batch", "Состав со шкафом", "stationCabinetRows"), output("work", "Подготовленный состав станции", "stationSpecificationWork")]);
  add("spec.lines", "Арматура и сборочные линии", "Формирует всасывающие и напорные линии: DN, PN, соединения, вставки, КИП и проверка давления.", [field("work", "Состав станции", "stationSpecificationWork"), output("value", "Состав с гидравлическими линиями", "stationSpecificationWork")]);
  add("spec.linesAutomatic", "Сборочные линии с автоподбором вставок", "Подбирает расчётные вставки из закреплённого каталога по параметрам каждого узла. При отсутствии подходящего изделия сообщает причину.", [field("work", "Состав станции", "stationSpecificationWork"), output("value", "Состав с гидравлическими линиями", "stationSpecificationWork")]);
  add("spec.options", "Комплектация гидравлических узлов", "Собирает бак, преобразователи, заглушки и разделительные затворы с комплектами подключения и ценами. Сохраняет отдельный и комплектный учёт деталей.", [field("work", "Состав с гидравлическими линиями", "stationSpecificationWork"), output("value", "Состав с опциями", "stationSpecificationWork")]);
  add("electrical.selectKit", "Подбор сборочного комплекта электрики", "Подбирает силовые кабели по току каждого контура, считает кабели приборов, гофру и монтажные материалы.",
    [field("work", "Насосы и приборы станции", "stationSpecificationWork"), output("value", "Состав с электрокомплектом", "stationSpecificationWork")]);
  add("spec.finalize", "Согласованная спецификация", "Нормализует позиции, проверяет соответствие состава текущим входам и добавляет наценку на полную стоимость гидравлики и рамы по коэффициенту базовых значений. Устаревшие узлы не получают подтверждённую цену.", [field("work", "Полный состав", "stationSpecificationWork"), output("result", "Результат спецификации", "stationSpecificationResult")]);
  add("spec.readiness", "Проверка состава и стоимости", "Раздельно проверяет комплектность, техническую готовность и полноту цен. Вычисляет стоимость только достоверных позиций.", [field("result", "Результат спецификации", "stationSpecificationResult"), output("data", "Таблица и готовность", "stationSpecificationData"), field("issues", "Проверки", "diagnostics", "array", "output")]);
  add("spec.notices", "Проверка состава и показ предупреждений", "Проверяет состав и стоимость; управляет показом уточнения артикула крана бака DN20 и диаметров анкерных отверстий. Исходные размеры, статусы расчёта и цены сохраняются.", [field("result", "Результат спецификации", "stationSpecificationResult"), {...field("tankValveArticle", "Показывать уточнение артикула крана бака DN20", "boolean", "boolean"),initial:true}, {...field("frameAnchorDiameters", "Показывать уточнение диаметров анкеров рамы", "boolean", "boolean"),initial:true}, output("data", "Таблица с выбранными предупреждениями", "stationSpecificationData"), field("issues", "Показываемые проверки", "diagnostics", "array", "output")]);
  add("spec.masses", "Массы позиций спецификации", "Использует тот же состав и количество оборудования. Массы берутся из закреплённых каталогов и расчётного состава сборок. Неизвестные массы не заменяются нулём; сборки учитываются один раз.", [field("result", "Результат спецификации", "stationSpecificationResult"),output("data", "Массы комплектующих", "stationMassData")]);
  add("ui.componentMasses", "Таблица масс комплектующих", "Спецификация по разделам: масса единицы, масса позиции, вложенный состав и итог. Выгрузка CSV/XLSX содержит массы вместо цен.", [field("data", "Массы комплектующих", "stationMassData"),output("value", "Интерфейс", "view")]);
  add("ui.specification", "Таблица спецификации", "Привычная таблица по разделам, суммы, сообщения, выбор вставок и исполнений гидравлики, ручные позиции и выгрузка CSV/XLSX. Изменения выполняются только через подключённые параметры.", [field("data", "Таблица и готовность", "stationSpecificationData"), field("manualBinding", "Параметр ручных позиций", "parameterBinding"), field("hydraulicBinding", "Параметр гидравлических опций", "parameterBinding"), field("dnBinding", "Параметр настроек DN", "parameterBinding"), {...field("frameBinding", "Настройки размещения шкафа", "parameterBinding"),required:false}, output("value", "Интерфейс", "view")]);
  add("spec.stationResults", "Сводка установки", "Собирает характеристики активных контуров, цену, массу, размеры и опции выбранной установки.", [
    field("specification", "Состав установки", "stationSpecificationResult"), field("specificationUi", "Отображаемая спецификация", "view"),
    ...[["primaryChart", "График первого контура", "view"], ["secondaryChart", "График второго контура", "view"],
      ["dn", "Диаметры контуров", "stationDnResult"], ["mass", "Масса установки", "stationMassData"], ["model", "Сохранённая компоновка", "modelState"]]
      .map(([key, name, meaning]) => ({...field(key, name, meaning), required: false})), output("data", "Сводка установки", "stationResults")]);
  add("ui.stationResults", "Результаты расчёта", "Показывает сводку установки с выгрузкой спецификации и сохранением позиции в базе.", [field("data", "Сводка установки", "stationResults"), output("value", "Интерфейс", "view")]);
  return types;
}
