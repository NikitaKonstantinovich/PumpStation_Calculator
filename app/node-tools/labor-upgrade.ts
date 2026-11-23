import { makeField } from "../engineering/schema";
import { addProductTool } from "./authoring";
import { boundaryType, syncInstrument } from "./visualization-tools";
import type { ToolDocument } from "./schema";

/** Explicit and idempotent: publications already pinned to projects stay unchanged. */
export function addLaborCalculation(document: ToolDocument, specificationId: string) {
  const input = structuredClone(document);
  const root = input.diagrams.find(g => g.id === input.product?.root);
  const spec = root?.nodes.find(n => n.id === specificationId);
  const graph = input.diagrams.find(g => g.id === input.types.find(t => t.id === spec?.type)?.instrument);
  if (!root || !spec || !graph) throw Error("Не найден инструмент спецификации");
  const existing = root.edges.find(e => e.from === specificationId && e.out === "laborInput");
  if (existing) {
    const target = root.nodes.find(n => n.id === existing.to);
    const inner = input.diagrams.find(g => g.id === input.types.find(t => t.id === target?.type)?.instrument);
    if (inner?.nodes.some(n => input.types.find(t => t.id === n.type)?.operation === "labor.calculate")) {
      target!.tool = { ...target!.tool, workspaceVisible: false };
      return { document: input, id: target!.id, diagram: inner.id };
    }
    throw Error("Выход расчёта трудозатрат уже используется другим инструментом");
  }
  const finalizers = graph.nodes.filter(n => input.types.find(t => t.id === n.type)?.operation === "spec.finalize");
  if (finalizers.length !== 1) throw Error("Требуется один узел согласования спецификации");
  const incoming = graph.edges.filter(e => e.to === finalizers[0].id && e.input === "work");
  if (incoming.length !== 1) throw Error("Не найден однозначный источник состава спецификации");
  const added = addProductTool(input, "Расчёт трудозатрат"), doc = added.document;
  const nextRoot = doc.diagrams.find(g => g.id === root.id)!;
  const sg = doc.diagrams.find(g => g.id === graph.id)!, lg = doc.diagrams.find(g => g.id === added.diagram)!;
  for (const [side, key, name] of [["source", "laborResult", "Состав с трудозатратами"], ["result", "laborInput", "Состав до расчёта трудозатрат"]] as const) {
    const boundary = boundaryType(doc, sg, side);
    if (boundary.fields.some(f => f.key === key)) throw Error("Порт уже существует: " + name);
    boundary.fields.push({ ...makeField(key, name, "object", "stationSpecificationWork"), direction: side === "source" ? "output" : "input", required: false });
  }
  sg.edges = sg.edges.filter(e => !(e.to === finalizers[0].id && e.input === "work"));
  sg.edges.push({ ...incoming[0], to: "result", input: "laborInput" }, { from: "source", out: "laborResult", to: finalizers[0].id, input: "work" });
  syncInstrument(doc, sg);
  const node = nextRoot.nodes.find(n => n.id === added.id)!;
  node.tool = { ...node.tool, category: "Обработка и отображение", workspaceVisible: false };
  boundaryType(doc, lg, "source").fields.push({ ...makeField("work", "Состав до расчёта трудозатрат", "object", "stationSpecificationWork"), direction: "output", required: false });
  const result = boundaryType(doc, lg, "result");
  result.fields = result.fields.map(f => f.key === "value" ? { ...f, meaning: "stationSpecificationWork", name: "Состав с трудозатратами" } : f);
  lg.nodes = lg.nodes.filter(n => ["source", "result", "form"].includes(n.id));
  lg.edges = lg.edges.filter(e => e.from === "form" && e.to === "result");
  lg.nodes.push({ id: "calculate", type: "labor.calculate", name: "Расчёт трудозатрат", x: 350, y: 260, values: {} });
  lg.edges.push({ from: "source", out: "work", to: "calculate", input: "work" }, { from: "calculate", out: "value", to: "result", input: "value" });
  syncInstrument(doc, lg);
  nextRoot.edges.push({ from: specificationId, out: "laborInput", to: added.id, input: "work" }, { from: added.id, out: "value", to: specificationId, input: "laborResult" });
  return { document: doc, id: added.id, diagram: lg.id };
}
