import { makeField, type NodeType } from "../engineering/schema";
import type { Step } from "../engineering/engine";
import { coreSmartCabinetSupportsPower, smartCabinetSpecificationPrice } from "../control-cabinet-selection";
import { isCalculated } from "../calculated-input";
import type { InputEntity, ProjectConfig, SettingsEntity } from "../project-config";
import type { SmartCabinet } from "../smart-cabinet-types";
import type { DnResult } from "./dn-nodes";
import type { StationCatalogResources } from "./station-catalog";
import type { Diagnostic, Values, View } from "./schema";

export type CabinetResult = {
  status: "ready" | "empty" | "unsupported" | "missing";
  message: string;
  fingerprint: string;
  pumpName: string;
  pumpCount: number | null;
  pumpPower: number | null;
  cabinet: SmartCabinet | null;
  price: number | null;
  issues: Diagnostic[];
};
export const CABINET_OPERATIONS = ["cabinet.selectSmart", "ui.cabinetConfigurator"] as const;
export function cabinetSourceKey(project: ProjectConfig): string {
  const settings = project.entities["station-settings"] as SettingsEntity;
  const input = project.entities["system-input"] as InputEntity;
  return JSON.stringify([settings.stationType, input.selectedPumpId ?? null, input.workingPumpCount, input.reservePumpCount, isCalculated(input)]);
}
export function cabinetNodeTypes(): NodeType[] {
  const field = (key: string, name: string, meaning: string, output = false) => ({ ...makeField(key, name, "object", meaning), direction: output ? "output" as const : "input" as const, required: false });
  return [
    { id: "cabinet.selectSmart", name: "Подбор ШУ SMART", category: "Шкаф управления", description: "Подбирает готовый шкаф для 2–3 подтверждённых насосов до 7,5 кВт по диапазонам мощности. Состав и цены берутся из закреплённого каталога проекта.", operation: "cabinet.selectSmart", formulas: {}, fields: [field("dn", "Параметры установки и подтверждённые насосы", "stationDnResult"), field("resources", "Каталог шкафов и комплектующих", "stationCatalogResources"), field("result", "Подобранный шкаф", "stationCabinetResult", true), { ...makeField("issues", "Проверки подбора", "array", "diagnostics"), direction: "output" }] },
    { id: "ui.cabinetConfigurator", name: "Конфигуратор ШУ", category: "Интерфейс", description: "Модель SMART, параметры, стоимость и динамические/статические комплектующие выбранного шкафа.", operation: "ui.cabinetConfigurator", formulas: {}, fields: [field("data", "Подобранный шкаф", "stationCabinetResult"), field("value", "Интерфейс", "view", true)] }
  ];
}
export function selectSmartCabinet(dn: DnResult | null, resources: StationCatalogResources | null, node: string): CabinetResult {
  const input = dn?.context.input, pump = dn?.pumps.find(p => p.id === input?.selectedPumpId);
  const count = input && isCalculated(input) ? input.workingPumpCount! + input.reservePumpCount! : null;
  const result: CabinetResult = { status: "empty", message: "Сначала задайте параметры установки и подтвердите насос в подборе насосов.", fingerprint: dn?.project ? cabinetSourceKey(dn.project) : "", pumpName: pump ? `${pump.manufacturer} ${pump.model}` : "Насос не выбран", pumpCount: count, pumpPower: pump?.power ?? null, cabinet: null, price: null, issues: [] };
  const missing = (message: string, status: CabinetResult["status"] = "missing"): CabinetResult => ({ ...result, status, message, issues: [{ node, key: "selection", severity: "warning", message }] });
  if (!dn) return missing(result.message, "empty");
  if (dn.context.settings.stationType !== "smart") return { ...result, status: "unsupported", message: "Подбор в конфигураторе реализован для НУ SMART. Выберите SMART в настройках проекта." };
  if (dn.context.status !== "ready" || !pump || count === null) return missing(result.message, "empty");
  if (pump.power == null || !Number.isFinite(pump.power) || pump.power <= 0) return missing("В каталоге не указана корректная мощность выбранного насоса.");
  if (pump.power > 7.5 + 1e-7) return missing("Для НУ SMART мощность одного насоса не может превышать 7,5 кВт.");
  if (!resources) return missing("Каталог шкафов не загружен. Обновите источники проекта.");
  const cabinet = resources.smartCabinets.find(c => c.pumpCount === count && coreSmartCabinetSupportsPower(c, pump.power!));
  if (!cabinet) return missing("Готовый шкаф не найден. В базе SMART есть шкафы для 2–3 насосов в заданных диапазонах мощности до 7,5 кВт.");
  const price = smartCabinetSpecificationPrice(cabinet);
  return { ...result, status: "ready", message: "", cabinet, price, issues: price === null ? [{ node, key: "price", severity: "warning", message: "Не у всех комплектующих ШУ указана стоимость. Полная цена шкафа требует уточнения." }] : [] };
}
export function executeCabinetOperation(step: Step, values: Values): Values | undefined {
  if (step.operation === "cabinet.selectSmart") {
    const result = selectSmartCabinet(values.dn as DnResult | null, values.resources as StationCatalogResources | null, step.id);
    return { result, issues: result.issues };
  }
  if (step.operation === "ui.cabinetConfigurator") return { value: { kind: "cabinet-configurator", node: step.id, label: "Конфигуратор ШУ", cabinet: values.data as CabinetResult | undefined } satisfies View };
}
