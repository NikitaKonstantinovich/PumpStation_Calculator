import { makeField } from "../engineering/schema";
import { addProductTool } from "./authoring";
import { questionnaireDocument } from "./questionnaire";
import { secondaryOrientationDocument } from "./secondary-pump-orientation";
import { specificationNodeTypes } from "./specification-nodes";
import { boundaryType, syncInstrument } from "./visualization-tools";
import type { ToolDocument } from "./schema";

const stages = {
  labor: { title: "Расчёт трудозатрат", operation: "labor.calculate", input: "Состав до расчёта трудозатрат", output: "Состав с трудозатратами" },
  electrical: { title: "Сборочный комплект электрики", operation: "electrical.selectKit", input: "Состав до подбора электрики", output: "Состав с электрокомплектом" },
} as const;

/** Connect a hidden root instrument before finalization, preserving the existing chain of work stages. */
function addWorkTool(document: ToolDocument, specificationId: string, kind: keyof typeof stages) {
  const stage = stages[kind], outgoing = kind + "Input", returning = kind + "Result";
  const input = structuredClone(document);
  const root = input.diagrams.find(g => g.id === input.product?.root);
  const spec = root?.nodes.find(n => n.id === specificationId);
  const graph = input.diagrams.find(g => g.id === input.types.find(t => t.id === spec?.type)?.instrument);
  if (!root || !spec || !graph) throw Error("Не найден инструмент спецификации");
  const existing = root.edges.find(e => e.from === specificationId && e.out === outgoing);
  const back = root.edges.find(e => e.to === specificationId && e.input === returning);
  if (back && (back.from !== existing?.to || back.out !== "value")) throw Error("Вход «" + stage.output + "» уже занят");
  if (existing) {
    const target = root.nodes.find(n => n.id === existing.to);
    const inner = input.diagrams.find(g => g.id === input.types.find(t => t.id === target?.type)?.instrument);
    if (inner?.nodes.some(n => input.types.find(t => t.id === n.type)?.operation === stage.operation)) {
      target!.tool = { ...target!.tool, workspaceVisible: false };
      if (!back) root.edges.push({ from: target!.id, out: "value", to: specificationId, input: returning });
      return { document: input, id: target!.id, diagram: inner.id };
    }
    throw Error("Выход «" + stage.input + "» уже используется другим инструментом");
  }
  const finalizers = graph.nodes.filter(n => input.types.find(t => t.id === n.type)?.operation === "spec.finalize");
  if (finalizers.length !== 1) throw Error("Требуется один узел согласования спецификации");
  const incoming = graph.edges.filter(e => e.to === finalizers[0].id && e.input === "work");
  if (incoming.length !== 1) throw Error("Не найден однозначный источник состава спецификации");
  const toolId = kind === "electrical" ? "electrical_" + specificationId.slice(0, 64) : undefined;
  const added = addProductTool(input, stage.title, toolId), doc = added.document;
  const nextRoot = doc.diagrams.find(g => g.id === root.id)!;
  const specGraph = doc.diagrams.find(g => g.id === graph.id)!, workGraph = doc.diagrams.find(g => g.id === added.diagram)!;
  const sharedPorts = specGraph.edges.some(edge => edge.to === "result" && edge.input === outgoing) &&
    specGraph.edges.some(edge => edge.from === "source" && edge.out === returning);
  if (!sharedPorts) {
    for (const [side, key, name] of [["source", returning, stage.output], ["result", outgoing, stage.input]] as const) {
      const boundary = boundaryType(doc, specGraph, side);
      if (boundary.fields.some(f => f.key === key)) throw Error("Порт уже существует: " + name);
      boundary.fields.push({ ...makeField(key, name, "object", "stationSpecificationWork"), direction: side === "source" ? "output" : "input", required: false });
    }
    specGraph.edges = specGraph.edges.filter(e => !(e.to === finalizers[0].id && e.input === "work"));
    specGraph.edges.push({ ...incoming[0], to: "result", input: outgoing }, { from: "source", out: returning, to: finalizers[0].id, input: "work" });
    syncInstrument(doc, specGraph);
  }
  const node = nextRoot.nodes.find(n => n.id === added.id)!;
  node.tool = { ...node.tool, category: "Обработка и отображение", workspaceVisible: false };
  boundaryType(doc, workGraph, "source").fields.push({ ...makeField("work", stage.input, "object", "stationSpecificationWork"), direction: "output", required: false });
  const result = boundaryType(doc, workGraph, "result");
  result.fields = result.fields.map(f => f.key === "value" ? { ...f, meaning: "stationSpecificationWork", name: stage.output } : f);
  workGraph.nodes = workGraph.nodes.filter(n => ["source", "result", "form"].includes(n.id));
  workGraph.edges = workGraph.edges.filter(e => e.from === "form" && e.to === "result");
  workGraph.nodes.push({ id: "calculate", type: stage.operation, name: stage.title, x: 350, y: 260, values: {} });
  workGraph.edges.push({ from: "source", out: "work", to: "calculate", input: "work" }, { from: "calculate", out: "value", to: "result", input: "value" });
  syncInstrument(doc, workGraph);
  nextRoot.edges.push({ from: specificationId, out: outgoing, to: added.id, input: "work" }, { from: added.id, out: "value", to: specificationId, input: returning });
  return { document: doc, id: added.id, diagram: workGraph.id };
}

export const addLaborCalculation = (doc: ToolDocument, specId: string) => addWorkTool(doc, specId, "labor");
export const addElectricalKit = (doc: ToolDocument, specId: string) => addWorkTool(questionnaireDocument(doc), specId, "electrical");

function legacySpecifications(document: ToolDocument) {
  const root = document.diagrams.find(g => g.id === document.product?.root);
  if (!root || document.electricalKitSchema === 1) return [];
  return root.nodes.flatMap(tool => {
    const type = document.types.find(t => t.id === tool.type);
    if (!type?.fields.some(f => f.direction === "output" && f.meaning === "stationSpecificationResult") ||
      type.fields.some(f => f.key === "electricalInput" || f.key === "electricalResult")) return [];
    const graph = document.diagrams.find(g => g.id === type?.instrument);
    if (!graph || graph.nodes.some(n => document.types.find(t => t.id === n.type)?.operation === stages.electrical.operation)) return [];
    const finalizers = graph.nodes.filter(n => document.types.find(t => t.id === n.type)?.operation === "spec.finalize");
    if (finalizers.length !== 1) return [];
    const incoming = graph.edges.filter(e => e.to === finalizers[0].id && e.input === "work");
    return incoming.length === 1 ? [{ tool, graph, finalizer: finalizers[0], incoming: incoming[0] }] : [];
  });
}

export function electricalKitDraft(document: ToolDocument): ToolDocument {
  let draft = document;
  for (const { tool } of legacySpecifications(document)) {
    draft = addElectricalKit(draft, tool.id).document;
  }
  return draft === document ? document : { ...draft, electricalKitSchema: 1 };
}

/** Older projects have no saved state for a separate kit instrument. Run its
 * calculation inside their existing specification, keeping the published tool IDs and pins. */
export function stationPublicationDocument(original: ToolDocument): ToolDocument {
  const targets = legacySpecifications(original);
  const document = secondaryOrientationDocument(questionnaireDocument(original, targets.length > 0));
  if (!targets.length) return document;
  const stage = stages.electrical;
  const calculation = document.types.find(t => t.operation === stage.operation) ??
    specificationNodeTypes().find(t => t.id === stage.operation)!;
  return { ...document,
    types: document.types.includes(calculation) ? document.types : [...document.types, calculation],
    diagrams: document.diagrams.map(graph => {
      const target = targets.find(t => t.graph.id === graph.id);
      if (!target) return graph;
      const { finalizer, incoming } = target;
      let id = "electricalKit";
      for (let n = 2; graph.nodes.some(node => node.id === id); n++) id = "electricalKit" + n;
      return { ...graph,
        nodes: [...graph.nodes, { id, type: calculation.id, name: stage.title, x: finalizer.x - 160, y: finalizer.y + 240, values: {} }],
        edges: [...graph.edges.filter(e => e.to !== finalizer.id || e.input !== "work"),
          { ...incoming, to: id }, { from: id, out: "value", to: finalizer.id, input: "work" }],
      };
    }),
  };
}
