import { stationProjectName, type StationNameSettings } from "../station-project-name";
import { isVerticalPump } from "../pump-orientation";
import { DEFAULT_ALGORITHM } from "./algorithm-schema";
import type { Evaluation, ToolContext, ToolProgram, WorkspaceData } from "./schema";
import type { SelectionProof, SelectionState } from "./pump-nodes";

export function stationNameSettingsTool(program: ToolProgram): string | undefined {
  if (program.algorithmId && program.algorithmId !== DEFAULT_ALGORITHM) return;
  const tools = program.tools.filter(tool => tool.enabled !== false && ["requestNumber", "stationType"].every(meaning =>
    program.plans[tool.id]?.steps.some(step => step.id.startsWith(tool.id + "/") && step.parameter?.field.meaning === meaning)));
  return tools.length === 1 ? tools[0].id : undefined;
}

/** Resolve the title from pinned identities. Verify the primary selection if an old pair has conflicting orientations. */
export function workspaceStationName(program: ToolProgram, data: WorkspaceData, resources: ToolContext["resources"], evaluate: (id: string) => Evaluation): {name?: string; needsCatalog: boolean} {
  const settingsId = stationNameSettingsTool(program);
  if (!settingsId) return {needsCatalog:false};
  const settings = evaluate(settingsId).value as StationNameSettings | null;
  if (!settings) return {needsCatalog:false};
  const proofs: Partial<Record<"main" | "secondary", SelectionProof>> = {};
  let mainToolId: string | undefined;
  for (const tool of program.tools.filter(t => t.enabled !== false)) {
    const own = program.plans[tool.id]?.steps.filter(step => step.id.startsWith(tool.id + "/")) ?? [];
    const request = own.find(step => step.operation === "pump.request");
    const parameter = own.find(step => step.parameter?.field.meaning === "pumpSelectionProof");
    if (!request || !parameter?.parameter) continue;
    const contour = request.values.contour === "secondary" ? "secondary" : "main";
    if (contour === "secondary" && settings.stationType !== "combined") continue;
    const value = data.tools[tool.id]?.values[parameter.parameter.key] as SelectionProof | undefined;
    if (value?.variantId && value.snapshotId === data.product?.sourceVersions?.pump_catalog_v2) {
      proofs[contour] = value;
      if (contour === "main") mainToolId = tool.id;
    }
  }
  const catalog = resources?.pump_catalog_v2;
  if (Object.keys(proofs).length && (!catalog || catalog.id !== data.product?.sourceVersions?.pump_catalog_v2)) return {needsCatalog:true};
  const pump = (contour: "main" | "secondary") => catalog?.items.find(item => item.variantId === proofs[contour]?.variantId)?.pump;
  const main = pump("main");
  let secondary = pump("secondary");
  if (mainToolId && isVerticalPump(main) && secondary && !isVerticalPump(secondary)) {
    const result = evaluate(mainToolId);
    const confirmed = program.plans[mainToolId].steps.some(step => {
      if (step.operation !== "pump.select") return false;
      const selection = result.trace[step.id]?.outputs.selection as SelectionState | undefined;
      return selection?.valid && selection.variantId === proofs.main?.variantId;
    });
    if (confirmed) secondary = undefined;
  }
  return {name:stationProjectName(settings,main,secondary),needsCatalog:false};
}
