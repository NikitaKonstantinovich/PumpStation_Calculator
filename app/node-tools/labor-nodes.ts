import { makeField, type NodeType } from "../engineering/schema";
import type { Step } from "../engineering/engine";
import { applyStationLabor } from "../station-labor";
import type { StationWork } from "../station-specification";
import type { SpecEntity } from "../project-config";
import type { Values } from "./schema";

export const LABOR_OPERATIONS = ["labor.calculate"] as const;
export function laborNodeTypes(): NodeType[] {
  return [{ id: "labor.calculate", operation: "labor.calculate", name: "Расчёт трудозатрат", category: "Трудозатраты", formulas: {},
    description: "Количество рабочих и резервных насосов каждого активного контура × коэффициент массы одного насоса × трудоёмкость × ставка. Правила из закреплённых базовых значений проекта.",
    fields: [makeField("work", "Состав до расчёта трудозатрат", "object", "stationSpecificationWork"),
      { ...makeField("value", "Состав с трудозатратами", "object", "stationSpecificationWork"), direction: "output" },
      { ...makeField("calculation", "Подробный расчёт трудозатрат", "object", "stationLaborCalculation"), direction: "output" }] }];
}
export function executeLaborOperation(step: Step, values: Values): Values | undefined {
  if (step.operation !== "labor.calculate") return;
  if (!values.work) return { value: null, calculation: null };
  const value = applyStationLabor(values.work as StationWork);
  return { value, calculation: (value.next.entities["station-spec"] as SpecEntity).laborCalculation };
}
