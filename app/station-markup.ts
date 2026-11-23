import { assemblyMarkupCoefficient, validateAssemblyMarkupCoefficient } from "./markup-base-values";
import type { ProjectConfig, SettingsEntity, SpecEntity, SpecItem } from "./project-config";
import { coreVisibleSpecificationItems, specificationSection } from "./specification-presentation";
import { coreSpecificationHasPrice, coreSpecificationLineTotal, requiredSpecificationNodes } from "./specification-readiness";

export type StationMarkupResult = {
  version: 1; coefficient: number; status: "ready" | "incomplete"; hydraulicCostRub: number;
  frameCostRub: number; assemblyCostRub: number | null; costRub: number | null; issues: string[]; fingerprint: string;
};
const outsideAssembly = new Set(["controlCabinet", "primaryPump", "secondaryPump", "externalElectrical"]);
const n = (value: number) => value.toLocaleString("ru-RU", { maximumFractionDigits: 2 });
const isMarkup = (item: SpecItem) => item.option === "markup" || item.assemblyRole === "station-markup";

export function calculateStationMarkup(project: ProjectConfig): StationMarkupResult {
  const settings = project.entities["station-settings"] as SettingsEntity;
  const coefficient = assemblyMarkupCoefficient(settings.baseValues?.values.preferences.markupCoefficient);
  const items = coreVisibleSpecificationItems(project.entities["station-spec"] as SpecEntity, settings)
    .filter(item => !isMarkup(item) && ["frame", "suction", "discharge"].includes(specificationSection(item)));
  const issues = validateAssemblyMarkupCoefficient(coefficient);
  for (const node of requiredSpecificationNodes(project).filter(node => !outsideAssembly.has(node.id))) {
    const rows = items.filter(node.matches);
    if (!rows.length || rows.some(row => !Number.isFinite(row.quantity) || row.quantity <= 0) ||
      node.quantity !== undefined && rows.reduce((sum, row) => sum + row.quantity, 0) !== node.quantity ||
      node.equipmentId && rows.some(row => row.equipmentId !== node.equipmentId))
      issues.push(`${node.label}: полный состав для расчёта наценки не подтверждён.`);
  }
  for (const item of items) {
    if (!coreSpecificationHasPrice(item) || !Number.isFinite(item.quantity) || item.quantity <= 0)
      issues.push(`${item.name}: стоимость позиции для расчёта наценки не определена.`);
    if (item.frameAssembly && (!item.frameAssembly.parts.length || item.frameAssembly.parts.some(part => !Number.isFinite(part.quantity) || part.quantity < 0)))
      issues.push(`${item.name}: состав и количество заготовок рамы для расчёта наценки не определены.`);
    if (item.hydraulicPart && !items.some(parent => parent.hydraulicAssembly?.accounting === "parts" && parent.hydraulicAssembly.location === item.hydraulicPart!.location))
      issues.push(`${item.name}: отсутствует связанное изделие гидравлического узла для расчёта наценки.`);
    const assembly = item.hydraulicAssembly;
    if (assembly?.accounting === "parts") for (const role of assembly.requiredRoles) {
      const parts = assembly.parts.filter(part => part.assemblyRole === role), part = parts[0];
      const rows = role === "product" ? [item] : items.filter(row => row.hydraulicPart?.location === assembly.location && row.hydraulicPart.role === role);
      if (parts.length !== 1 || rows.length !== 1 || rows[0].quantity !== Number((part.quantity * item.quantity).toFixed(3)) || rows[0].equipmentId !== part.equipmentId)
        issues.push(`${item.name}: комплектность деталей гидравлического узла для расчёта наценки не подтверждена.`);
    }
  }
  const frameCostRub = items.filter(item => specificationSection(item) === "frame").reduce((sum, item) => sum + coreSpecificationLineTotal(item), 0);
  const hydraulicCostRub = items.filter(item => specificationSection(item) !== "frame").reduce((sum, item) => sum + coreSpecificationLineTotal(item), 0);
  const base = frameCostRub + hydraulicCostRub, amount = base * coefficient;
  if (!Number.isFinite(base) || !Number.isFinite(amount) || base > Number.MAX_SAFE_INTEGER / 100 || amount > Number.MAX_SAFE_INTEGER / 100)
    issues.push("Наценка: стоимость превышает допустимый числовой диапазон.");
  return { version: 1, coefficient, status: issues.length ? "incomplete" : "ready", frameCostRub, hydraulicCostRub,
    assemblyCostRub: issues.length ? null : base, costRub: issues.length ? null : Math.round((amount + Number.EPSILON) * 100) / 100,
    issues: [...new Set(issues)], fingerprint: JSON.stringify(["station-markup-v1", settings.baseValues?.versions.preferences ?? "legacy-v1", coefficient,
      items.map(item => [item.option, item.assemblyRole, item.equipmentId, specificationSection(item), item.quantity, item.price, coreSpecificationHasPrice(item), coreSpecificationLineTotal(item)]), issues]) };
}

export function applyStationMarkup(project: ProjectConfig): ProjectConfig {
  const calculation = calculateStationMarkup(project), spec = project.entities["station-spec"] as SpecEntity;
  const coefficientLabel = typeof calculation.coefficient === "number" && Number.isFinite(calculation.coefficient) ? calculation.coefficient.toLocaleString("ru-RU", { maximumFractionDigits: 12 }) : "не задан";
  const row: SpecItem = { position: "08", name: "Наценка", section: "markup", option: "markup", assemblyRole: "station-markup", generatedBy: "station",
    quantity: 1, unit: "компл.", price: calculation.costRub,
    details: calculation.status === "ready" ? `${n(calculation.assemblyCostRub!)} ₽ × ${coefficientLabel} = ${n(calculation.costRub!)} ₽` : "Ожидается полная стоимость гидравлики и рамы",
    description: `База расчёта: сборочный комплект гидравлики и рама. Коэффициент наценки: ${coefficientLabel}.` +
      (calculation.status === "ready" ? ` Гидравлика: ${n(calculation.hydraulicCostRub)} ₽; рама: ${n(calculation.frameCostRub)} ₽.` : ""),
    status: calculation.status === "ready" ? "selected" : "clarify", technicalStatus: calculation.status,
    technicalNotes: calculation.issues, sourceFingerprint: calculation.fingerprint };
  return { ...project, entities: { ...project.entities, "station-spec": { ...spec, markupCalculation: calculation,
    items: [...spec.items.filter(item => !isMarkup(item)), row] } } };
}
