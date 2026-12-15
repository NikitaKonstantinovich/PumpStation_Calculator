import { makeField, type GraphNode } from "../engineering/schema";
import { addProductTool } from "./authoring";
import type { ToolDocument } from "./schema";
import { boundaryType, syncInstrument } from "./visualization-tools";

export const RESULTS_TITLE = "Результаты расчёта";
export function resultSpecifications(doc: ToolDocument) {
  const root = doc.diagrams.find(g => g.id === doc.product?.root);
  return root?.nodes.filter(n => n.tool?.enabled !== false && doc.types.find(t => t.id === n.type)?.fields.some(f =>
    f.direction === "output" && f.meaning === "stationSpecificationResult")) ?? [];
}

export function addStationResults(document: ToolDocument, specificationId: string) {
  const spec = resultSpecifications(document).find(n => n.id === specificationId);
  if (!spec) throw Error("Выберите источник спецификации установки.");
  const oldRoot = document.diagrams.find(g => g.id === document.product!.root)!;
  const existing = oldRoot.edges.filter(e => e.from === spec.id).map(e => oldRoot.nodes.find(n => n.id === e.to)).find(n =>
    document.diagrams.find(g => g.id === document.types.find(t => t.id === n?.type)?.instrument)?.nodes.some(v => v.type === "spec.stationResults"));
  if (existing) return { document, id: existing.id, diagram: document.types.find(t => t.id === existing.type)!.instrument! };

  const added = addProductTool(document, RESULTS_TITLE, "stationResults"), doc = added.document;
  const graph = doc.diagrams.find(g => g.id === added.diagram)!, root = doc.diagrams.find(g => g.id === doc.product!.root)!;
  const typeOf = (n?: GraphNode) => doc.types.find(t => t.id === n?.type);
  const port = (n: GraphNode | undefined, meaning: string) => typeOf(n)?.fields.find(f => f.direction === "output" && f.meaning === meaning);
  const upstream = (id: string, meaning: string, input?: string) => {
    const edge = root.edges.find(e => e.to === id && (!input || e.input === input) && typeOf(root.nodes.find(n => n.id === e.from))?.fields.some(f => f.key === e.out && f.meaning === meaning));
    return root.nodes.find(n => n.id === edge?.from && n.tool?.enabled !== false);
  };
  const downstream = (id: string, meaning: string) => root.nodes.filter(n =>
    n.tool?.enabled !== false && root.edges.some(e => e.from === id && e.to === n.id) && port(n, meaning));
  const source = boundaryType(doc, graph, "source"), result = boundaryType(doc, graph, "result");
  const rootTool = root.nodes.find(n => n.id === added.id)!;
  rootTool.tool = { ...rootTool.tool, category: "Вывод", workspaceVisible: true };
  graph.nodes = graph.nodes.filter(n => ["source", "form", "result"].includes(n.id));
  graph.edges = graph.edges.filter(e => e.from === "form" && e.to === "result");
  graph.nodes.find(n => n.id === "form")!.values.showOrigin = false;
  graph.nodes.push({ id: "summary", type: "spec.stationResults", name: "Сводка установки", x: 460, y: 130, values: {} },
    { id: "panel", type: "ui.stationResults", name: RESULTS_TITLE, x: 780, y: 130, values: {} });
  result.fields = result.fields.map(f => f.key === "value" ? { ...f, meaning: "stationResults", name: RESULTS_TITLE } : f);
  const wire = (from: string, out: string, to: string, input: string) => graph.edges.push({ from, out, to, input });
  function link(key: string, label: string, meaning: string, node?: GraphNode, output = port(node, meaning)?.key) {
    source.fields.push({ ...makeField(key, label, "object", meaning), direction: "output", required: false });
    wire("source", key, "summary", key);
    if (node && output) root.edges.push({ from: node.id, out: output, to: added.id, input: key });
  }
  link("specification", "Состав установки", "stationSpecificationResult", spec);
  link("specificationUi", "Отображаемая спецификация", "view", spec, "ui");
  const collectors = upstream(spec.id, "stationCollectorResult");
  const dn = collectors && upstream(collectors.id, "stationDnResult");
  link("dn", "Диаметры контуров", "stationDnResult", dn);
  for (const [key, input, label] of [["primaryChart", "item", "График первого контура"], ["secondaryChart", "secondaryItem", "График второго контура"]] as const) {
    const selection = dn && upstream(dn.id, "pumpCatalogItem", input);
    const charts = selection ? downstream(selection.id, "pumpChartPoint") : [];
    link(key, label, "view", charts.length === 1 ? charts[0] : undefined, "ui");
  }
  const masses = downstream(spec.id, "stationMassData")[0];
  if (masses) link("mass", "Масса установки", "stationMassData", masses);
  else {
    graph.nodes.push({ id: "masses", type: "spec.masses", name: "Масса установки", x: 200, y: 380, values: {} });
    wire("source", "specification", "masses", "result"); wire("masses", "data", "summary", "mass");
  }
  const geometry = root.nodes.find(n => n.tool?.enabled !== false && root.edges.some(e => e.from === spec.id && e.to === n.id) &&
    doc.diagrams.find(g => g.id === typeOf(n)?.instrument)?.nodes.some(v => typeOf(v)?.operation === "ui.stationGeometry"));
  if (geometry) {
    const inner = doc.diagrams.find(g => g.id === typeOf(geometry)!.instrument)!;
    const parameter = inner.nodes.find(n => typeOf(n)?.parameter?.field.meaning === "modelState");
    if (parameter && !port(geometry, "modelState")) {
      const boundary = boundaryType(doc, inner, "result");
      let key = "resultModel";
      while (typeOf(geometry)?.fields.some(f => f.key === key)) key += "_";
      boundary.fields.push({ ...makeField(key, "Сохранённая компоновка", "object", "modelState"), required: false });
      inner.edges.push({ from: parameter.id, out: "value", to: "result", input: key });
      syncInstrument(doc, inner);
    }
  }
  link("model", "Сохранённая компоновка", "modelState", geometry);
  wire("summary", "data", "panel", "data"); wire("summary", "data", "result", "value"); wire("panel", "value", "form", "child0");
  syncInstrument(doc, graph);
  doc.stationResultsSchema = 1;
  return added;
}

/** Apply once to an existing station definition. Later edits, including removal, belong to the author. */
export function stationResultsDocument(doc: ToolDocument) {
  if (doc.stationResultsSchema === 1) return doc;
  const specs = resultSpecifications(doc);
  return specs.length === 1 ? addStationResults(doc, specs[0].id).document : doc;
}
