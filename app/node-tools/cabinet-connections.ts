import { makeField } from "../engineering/schema";
import { boundaryType, syncInstrument } from "./visualization-tools";
import type { ToolDocument } from "./schema";

/** Explicit template action. Only join tools that share the same DN source. */
export function connectCabinetTools(doc: ToolDocument) {
  const root = doc.diagrams.find(g => g.id === doc.product?.root);
  if (!root) return;
  const typeOf = (id: string) => doc.types.find(t => t.id === root.nodes.find(n => n.id === id)?.type);
  const port = (id: string, meaning: string) => typeOf(id)?.fields.find(f => f.direction === "output" && f.meaning === meaning);
  const upstreamDn = (id: string, seen = new Set<string>()): string | undefined => {
    if (seen.has(id)) return;
    seen.add(id);
    if (port(id, "stationDnResult")) return id;
    for (const e of root.edges.filter(e => e.to === id)) {
      const found = upstreamDn(e.from, seen);
      if (found) return found;
    }
  };
  for (const cabinet of root.nodes.filter(n => port(n.id, "stationCabinetResult"))) {
    const dn = upstreamDn(cabinet.id);
    if (!dn) continue;
    for (const spec of root.nodes.filter(n => port(n.id, "stationSpecificationResult") && upstreamDn(n.id) === dn)) {
      const graph = doc.diagrams.find(g => g.id === typeOf(spec.id)?.instrument);
      const selection = graph?.nodes.find(n => doc.types.find(t => t.id === n.type)?.operation === "spec.cabinet");
      if (!graph || !selection || graph.edges.some(e => e.to === selection.id && e.input === "configured")) continue;
      const source = boundaryType(doc, graph, "source");
      if (source.fields.some(f => f.key === "configuredCabinet")) throw Error("Вход configuredCabinet уже занят в спецификации.");
      source.fields.push({ ...makeField("configuredCabinet", "Конфигуратор ШУ", "object", "stationCabinetResult"), direction: "output", required: false });
      graph.edges.push({ from: "source", out: "configuredCabinet", to: selection.id, input: "configured" });
      syncInstrument(doc, graph);
      root.edges.push({ from: cabinet.id, out: port(cabinet.id, "stationCabinetResult")!.key, to: spec.id, input: "configuredCabinet" });
    }
  }
}
