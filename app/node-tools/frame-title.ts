import type { ToolDocument, ToolProgram } from "./schema";

export const FRAME_TITLE = "Расчёт рамы";
const oldTitles = new Set(["Расчёт гнутой рамы", "Подбор и расчёт рамы"]);
const isOldTitle = (value: unknown) => typeof value === "string" && oldTitles.has(value);

// The caller owns the parsed snapshot. Keep its IDs, links and user-defined names.
export function renameFrameDocument(doc: ToolDocument) {
  const types = new Map(doc.types.map(type => [type.id, type]));
  const frameGraphs = new Set(doc.diagrams.filter(graph =>
    graph.nodes.some(node => types.get(node.type)?.operation === "frame.inputs")
  ).map(graph => graph.id));
  if (!frameGraphs.size) return;

  const frameTypes = new Set<string>();
  for (const type of doc.types) {
    if (!type.instrument || !frameGraphs.has(type.instrument)) continue;
    frameTypes.add(type.id);
    if (isOldTitle(type.name)) type.name = FRAME_TITLE;
    if (isOldTitle(type.description)) type.description = FRAME_TITLE;
  }
  for (const graph of doc.diagrams) {
    const isFrame = frameGraphs.has(graph.id);
    if (isFrame && isOldTitle(graph.name)) graph.name = FRAME_TITLE;
    for (const node of graph.nodes) {
      if (frameTypes.has(node.type) && isOldTitle(node.name)) node.name = FRAME_TITLE;
      if (isFrame && types.get(node.type)?.operation === "form" && isOldTitle(node.values.title)) {
        node.values.title = FRAME_TITLE;
      }
    }
  }
  for (const tool of doc.tools ?? []) {
    if (frameGraphs.has(tool.diagram) && isOldTitle(tool.name)) tool.name = FRAME_TITLE;
  }
}

// A pinned plan can contain steps from several tools. Use the owner of the frame
// operation so an identically named form in another tool keeps its own title.
export function renameFrameProgram(program: ToolProgram) {
  const plans = Object.entries(program.plans);
  const owner = (stepId: string, planId: string) => {
    const slash = stepId.indexOf("/");
    return slash === -1 ? planId : stepId.slice(0, slash);
  };
  const frames = new Set<string>();
  for (const [planId, plan] of plans) {
    for (const step of plan.steps) {
      if (step.operation === "frame.inputs") frames.add(owner(step.id, planId));
    }
  }
  if (!frames.size) return;
  for (const tool of program.tools) {
    if (frames.has(tool.id) && isOldTitle(tool.name)) tool.name = FRAME_TITLE;
  }
  for (const [planId, plan] of plans) {
    for (const step of plan.steps) {
      if (step.operation === "form" && frames.has(owner(step.id, planId)) && isOldTitle(step.values.title)) {
        step.values.title = FRAME_TITLE;
      }
    }
  }
}
