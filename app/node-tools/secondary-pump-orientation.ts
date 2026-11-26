import { definitionPorts } from "../engineering/hierarchy";
import { makeField, type Diagram, type Edge, type GraphNode } from "../engineering/schema";
import { pumpNodeTypes } from "./pump-nodes";
import type { ToolDocument } from "./schema";

const operation = "pump.secondaryScope";
const primaryPort = "orientationPrimaryPump";

function addOrientationFilters(doc: ToolDocument, graph: Diagram) {
  const source = graph.nodes.find(node => node.id === "source")!;
  let sourceType = doc.types.find(type => type.id === source.type)!;
  if (!sourceType.fields.some(field => field.key === primaryPort)) {
    if (doc.diagrams.some(other => other.id !== graph.id && other.nodes.some(node => node.type === sourceType.id))) {
      const base = graph.id + ".orientationSource";
      let id = base;
      for (let i = 2; doc.types.some(type => type.id === id); i++) id = base + i;
      sourceType = { ...structuredClone(sourceType), id };
      doc.types.push(sourceType);
      source.type = id;
    }
    sourceType.fields.push({
      ...makeField(primaryPort, "Подтверждённый насос основного контура", "object", "pumpCatalogItem"),
      direction: "output", required: false
    });
  }
  // Scope both filter options and candidates before ranking. The hydraulic and price
  // fingerprints remain stable so compatible confirmations survive an orientation change.
  const scopes = new Map<string, string>();
  for (const edge of [...graph.edges]) {
    const target = graph.nodes.find(node => node.id === edge.to);
    if (!target) continue;
    const targetOp = doc.types.find(type => type.id === target.type)?.operation;
    const filters = targetOp === "pump.options" && edge.input === "catalog" || targetOp === "ui.select" && edge.input === "cascadeCatalog";
    const ranking = targetOp === "pump.rank" && edge.input === "candidates";
    if (!filters && !ranking) continue;
    const origin = edge.from + "/" + edge.out;
    let id = scopes.get(origin);
    if (!id) {
      const base = ranking ? "compatibleCandidates" : "compatibleFilters";
      id = base;
      for (let i = 2; graph.nodes.some(node => node.id === id); i++) id = base + i;
      scopes.set(origin, id);
      graph.nodes.push({ id, type: operation, name: "Исполнение насосов второго контура", x: target.x - 230, y: target.y - 160, values: {} });
      graph.edges.push(
        { from: edge.from, out: edge.out, to: id, input: "candidates" },
        { from: source.id, out: primaryPort, to: id, input: "primaryPump" }
      );
    }
    edge.from = id;
    edge.out = "value";
  }
  for (const type of doc.types.filter(type => type.instrument === graph.id)) type.fields = definitionPorts(graph, doc.types);
}

/** Follow the confirmed pump outputs already wired to the same station's DN calculation. */
export function secondaryOrientationDocument(original: ToolDocument): ToolDocument {
  const root = original.diagrams?.find(graph => graph.id === original.product?.root);
  if (!root) return original;
  const typeOf = (node?: GraphNode) => original.types.find(type => type.id === node?.type);
  const diagramOf = (node?: GraphNode) => original.diagrams.find(graph => graph.id === typeOf(node)?.instrument);
  const targets = new Map<string, { primary: Edge; graphId: string }>();
  for (const tool of root.nodes) {
    const dn = diagramOf(tool);
    const context = dn?.nodes.find(node => typeOf(node)?.operation === "station.dnContext");
    if (!dn || !context) continue;
    const input = (key: string) => {
      const wire = dn.edges.find(edge => edge.from === "source" && edge.to === context.id && edge.input === key);
      return wire && root.edges.find(edge => edge.to === tool.id && edge.input === wire.out);
    };
    const primary = input("item"), secondary = input("secondaryItem");
    if (!primary || !secondary || primary.from === secondary.from) continue;
    const graph = diagramOf(root.nodes.find(node => node.id === secondary.from));
    if (!graph?.nodes.some(node => typeOf(node)?.operation === "pump.request" && node.values.contour === "secondary")) continue;
    if (graph.nodes.some(node => typeOf(node)?.operation === operation) && root.edges.some(edge => edge.to === secondary.from && edge.input === primaryPort && edge.from === primary.from && edge.out === primary.out)) continue;
    targets.set(secondary.from, { primary, graphId: graph.id });
  }
  if (!targets.size) return original;
  const doc = structuredClone(original);
  const product = doc.diagrams.find(graph => graph.id === root.id)!;
  if (!doc.types.some(type => type.id === operation)) doc.types.push(pumpNodeTypes().find(type => type.id === operation)!);
  for (const [selection, { primary, graphId }] of targets) {
    const graph = doc.diagrams.find(graph => graph.id === graphId)!;
    if (!graph.nodes.some(node => node.type === operation)) addOrientationFilters(doc, graph);
    product.edges = product.edges.filter(edge => edge.to !== selection || edge.input !== primaryPort);
    product.edges.push({ from: primary.from, out: primary.out, to: selection, input: primaryPort });
  }
  return doc;
}
