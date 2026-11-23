import { makeField } from "../engineering/schema";
import { parameterType } from "./compiler";
import { deriveTools } from "./product";
import type { ToolDocument } from "./schema";

const key = "bentFrameThickness", name = "Толщина листа гнутой рамы", uiId = "field_" + key;
export const bentFrameSettingField = () => ({
  ...makeField(key, name, "enum", "bentFrameThickness", "", "input"),
  options: ["auto", "3"], optionNames: { auto: "Автоматически", "3": "3 мм" }, initial: "auto",
});

/** Update the editable settings instrument. Saved publications retain their graphs. */
export function addBentFrameProjectSetting(document: ToolDocument, settingsId: string): ToolDocument {
  const tool = deriveTools(document).find(item => item.id === settingsId);
  const doc = structuredClone(document);
  const graph = doc.diagrams.find(item => item.id === tool?.diagram);
  if (!graph) throw Error("Не найден инструмент настроек проекта");
  const parameter = (id: string) => graph.nodes.find(node => doc.types.find(type => type.id === node.type)?.parameter?.key === id);
  if (parameter(key)) return document;

  const tank = parameter("membraneTank");
  const tankField = graph.nodes.find(node => node.id === graph.edges.find(edge => edge.from === tank?.id && edge.out === "binding")?.to);
  const section = graph.edges.find(edge => edge.from === tankField?.id && /^child\d+$/.test(edge.input))?.to;
  const result = graph.edges.find(edge => edge.to === "result" && edge.input === "value");
  const record = graph.nodes.find(node => node.id === result?.from);
  const recordType = doc.types.find(type => type.id === record?.type);
  if (!tank || !tankField || !section || !result || !record || recordType?.operation !== "object") throw Error("Не найдены комплектация и выход настроек проекта");

  const typeId = graph.id + ".param." + key;
  if (doc.types.some(type => type.id === typeId) || graph.nodes.some(node => node.id === key || node.id === uiId)) throw Error("Идентификатор толщины рамы уже используется");
  const field = bentFrameSettingField();
  doc.types.push(parameterType(typeId, name, field, "options"));
  const position = Math.max(tank.y, ...graph.nodes.filter(node => node.x === tank.x || node.x === tankField.x).map(node => node.y)) + 220;
  graph.nodes.push({ id: key, type: typeId, name, x: tank.x, y: position, values: {} },
    { id: uiId, type: tankField.type, name, x: tankField.x, y: position, values: { widget: "select" } });
  const children = graph.edges.filter(edge => edge.to === section && /^child\d+$/.test(edge.input));
  const manualOptions = children.find(edge => edge.from === "field_manualOptions");
  const nextChild = manualOptions ? Number(manualOptions.input.slice(5)) : Math.max(-1, ...children.map(edge => Number(edge.input.slice(5)))) + 1;
  for (const edge of children) {
    const index = Number(edge.input.slice(5));
    if (index >= nextChild) edge.input = "child" + (index + 1);
  }
  graph.edges.push(...graph.edges.filter(edge => edge.to === tank.id && ["values", "defaults", "role"].includes(edge.input)).map(edge => ({ ...edge, to: key })),
    { from: key, out: "binding", to: uiId, input: "binding" }, { from: uiId, out: "value", to: section, input: "child" + nextChild },
    { from: key, out: "value", to: record.id, input: key });
  recordType.fields.push({ ...field, direction: "input", required: false });
  recordType.fields.find(port => port.key === result.out)?.shape?.push(field);
  return doc;
}
