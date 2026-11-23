import { makeField } from "../engineering/schema";
import { parameterType } from "./compiler";
import { deriveTools } from "./product";
import type { ToolDocument } from "./schema";

/** Publish explicitly; previously pinned documents remain immutable. */
export function addManualProjectOptions(document: ToolDocument, settingsId: string): ToolDocument {
  const doc = structuredClone(document), tool = deriveTools(doc).find(item => item.id === settingsId);
  const graph = doc.diagrams.find(item => item.id === tool?.diagram);
  if (!graph) throw Error("Не найден инструмент настроек проекта");
  if (graph.nodes.some(node => doc.types.find(type => type.id === node.type)?.parameter?.key === "manualOptions")) return doc;
  const tank = graph.nodes.find(node => doc.types.find(type => type.id === node.type)?.parameter?.key === "membraneTank");
  const ui = graph.nodes.find(node => node.id === graph.edges.find(edge => edge.from === tank?.id && edge.out === "binding")?.to);
  const sectionEdge = graph.edges.find(edge => edge.from === ui?.id && /^child\d+$/.test(edge.input));
  const resultEdge = graph.edges.find(edge => edge.to === "result" && edge.input === "value");
  const record = graph.nodes.find(node => node.id === resultEdge?.from), recordType = doc.types.find(type => type.id === record?.type);
  if (!tank || !ui || !sectionEdge || !record || recordType?.operation !== "object" || !resultEdge) throw Error("Не найдены комплектация и выход настроек проекта");
  const key = "manualOptions", name = "Прочие опции", typeId = graph.id + ".param." + key, uiId = "field_" + key;
  if (doc.types.some(type => type.id === typeId) || graph.nodes.some(node => node.id === key || node.id === uiId)) throw Error("Идентификатор ручных опций уже используется");
  const field = { ...makeField(key, name, "array", "projectManualOptions"), initial: [] };
  doc.types.push(parameterType(typeId, name, field, "options"));
  graph.nodes.push({ id: key, type: typeId, name, x: tank.x, y: tank.y + 1500, values: {} }, { id: uiId, type: ui.type, name, x: ui.x, y: ui.y + 1500, values: { widget: "auto", showOrigin: false } });
  const index = Math.max(-1, ...graph.edges.filter(edge => edge.to === sectionEdge.to && /^child\d+$/.test(edge.input)).map(edge => Number(edge.input.slice(5)))) + 1;
  graph.edges.push(...graph.edges.filter(edge => edge.to === tank.id && ["values", "defaults", "role"].includes(edge.input)).map(edge => ({ ...edge, to: key })),
    { from: key, out: "binding", to: uiId, input: "binding" }, { from: uiId, out: "value", to: sectionEdge.to, input: "child" + index }, { from: key, out: "value", to: record.id, input: key });
  recordType.fields.push({ ...field, direction: "input" });
  const output = recordType.fields.find(item => item.key === resultEdge.out); if (output?.shape) output.shape.push(field);
  return doc;
}
