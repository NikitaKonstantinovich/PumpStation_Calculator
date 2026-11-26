import { assemblyMarkupCoefficient, validateAssemblyMarkupCoefficient } from "./markup-base-values";
import { hydraulicAssemblyPrice } from "./hydraulic-option-assembly";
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
const validPrice = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** Recipes and older projects can contain piece rows without a catalogue ID. */
function fastenerPiece(name: string, unit?: string, role?: string): boolean {
  if (unit && !/^шт\.?$/i.test(unit.trim())) return false;
  if (/^frame\/hardware\/[^/]+$/.test(role ?? "") || /(?:^|[-/])(?:fasteners|tank-mount)-(bolts|studs|nuts|washers)$/.test(role ?? "")) return true;
  // A union nut or other pipe fitting is itself hydraulic equipment.
  return /^(?:(?:рым-)?болт(?:ы)?|винт(?:ы)?|шпильк[аи]|шайб[аы]|гровер(?:ы)?|закл[её]пк[аи]|шплинт(?:ы)?|шуруп(?:ы)?|саморез(?:ы)?)(?=\s|$)/i.test(name.trim())
    || /^гайк[аи](?:$|[- ]закл[её]пк|\s+(?:[мm]\s*\d|DIN\s*\d|ISO\s*\d|ГОСТ\s*\d|шестигранн|самоконтр))/i.test(name.trim());
}

function markupLine(item: SpecItem) {
  const total = coreSpecificationLineTotal(item);
  if (coreSpecificationHasPrice(item)) return { total, priced:true };
  const unavailable = { total, priced:false };
  if (item.technicalStatus === "stale" || !Number.isFinite(item.quantity) || item.quantity <= 0 ||
      item.price != null && !validPrice(item.price) || item.insertionAssembly || item.elevationInsertion) return unavailable;
  const selectedKit = item.option === "mountingKit" && Boolean(item.equipmentId?.trim()) && item.status === "selected" && item.technicalStatus === "ready";
  if (item.frameAssembly) {
    const parts = item.frameAssembly.parts;
    // A missing assembly price alone does not establish that hardware was omitted.
    const priced = parts.some(p=>p.unitPriceRub==null) && (selectedKit || parts.some(p=>validPrice(p.unitPriceRub) && !fastenerPiece(p.name,p.unit)))
      && parts.every(p=>validPrice(p.unitPriceRub) || p.unitPriceRub==null && p.quantity>0 && fastenerPiece(p.name,p.unit));
    return { total, priced };
  }
  const assembly = item.hydraulicAssembly;
  if (assembly?.accounting === "assembly") {
    // Historical assemblies carry one price per complete kit. Reuse their
    // quantity, completeness and rounding rules for the priced components.
    const parts = assembly.parts.map(part=>part.price==null && part.assemblyRole!=="product" && !part.option && fastenerPiece(part.name,part.unit,part.assemblyRole)
      ? {...part,price:0} : part);
    if (parts.some((p,i)=>p!==assembly.parts[i]) && parts.filter(p=>p.assemblyRole==="product").length===1) {
      const unitPrice = hydraulicAssemblyPrice({...assembly,parts});
      if (unitPrice!==null && (item.price==null || item.price===unitPrice)) return {total:unitPrice*item.quantity,priced:true};
    }
    return unavailable;
  }
  return {total,priced:!assembly && item.price==null && (selectedKit || !item.option && fastenerPiece(item.name,item.unit,item.hydraulicPart?.role??item.assemblyRole))};
}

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
  const lines = items.map(item=>({item,...markupLine(item)}));
  for (const {item,priced} of lines) {
    if (!priced || !Number.isFinite(item.quantity) || item.quantity <= 0)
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
  const frameCostRub = lines.filter(({item}) => specificationSection(item) === "frame").reduce((sum, line) => sum + line.total, 0);
  const hydraulicCostRub = lines.filter(({item}) => specificationSection(item) !== "frame").reduce((sum, line) => sum + line.total, 0);
  const base = frameCostRub + hydraulicCostRub, amount = base * coefficient;
  if (!Number.isFinite(base) || !Number.isFinite(amount) || base > Number.MAX_SAFE_INTEGER / 100 || amount > Number.MAX_SAFE_INTEGER / 100)
    issues.push("Наценка: стоимость превышает допустимый числовой диапазон.");
  return { version: 1, coefficient, status: issues.length ? "incomplete" : "ready", frameCostRub, hydraulicCostRub,
    assemblyCostRub: issues.length ? null : base, costRub: issues.length ? null : Math.round((amount + Number.EPSILON) * 100) / 100,
    issues: [...new Set(issues)], fingerprint: JSON.stringify(["station-markup-v2", settings.baseValues?.versions.preferences ?? "legacy-v1", coefficient,
      lines.map(({item,priced,total}) => [item.option, item.assemblyRole, item.equipmentId, specificationSection(item), item.quantity, item.price, priced, total]), issues]) };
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
