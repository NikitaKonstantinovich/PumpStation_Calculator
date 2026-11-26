import { CABINET_SIZES, cabinetSizeLabel, type CabinetSize } from "../control-cabinet-dimensions";
import { makeField, type Field } from "../engineering/schema";
import { parameterType } from "./compiler";
import { deriveTools } from "./product";
import type { ToolDocument } from "./schema";

export const QUESTIONNAIRE_TITLE = "Опросный лист";
const previousTitle = "Настройки проекта";
const sizes = Object.keys(CABINET_SIZES) as CabinetSize[];

export function cabinetSizeField() {
  return {
    ...makeField("cabinetSize", "Габариты ШУ (В × Ш, мм)", "enum", "cabinetSize"),
    initial: "standard",
    options: ["standard", ...sizes],
    optionNames: { standard: "Стандарт", ...Object.fromEntries(sizes.map(size => [size, cabinetSizeLabel(size)])) },
  };
}

// Adapt the built-in settings graph in memory, including pinned publications.
export function questionnaireDocument(original: ToolDocument, addPumpCableLength = true): ToolDocument {
  const tool = deriveTools(original).find(candidate => candidate.id === "settings" &&
    [previousTitle, QUESTIONNAIRE_TITLE].includes(candidate.name));
  if (!tool) return original;
  const doc = structuredClone(original);
  const entry = doc.diagrams.find(item => item.id === tool.diagram);
  const nested = doc.types.find(type => type.id === entry?.nodes.find(node => node.id === tool.id)?.type)?.instrument;
  const graph = nested ? doc.diagrams.find(item => item.id === nested) : entry;
  if (!graph) return original;
  const typeOf = (id?: string) => doc.types.find(type => type.id === graph.nodes.find(node => node.id === id)?.type);
  const form = graph.nodes.find(node => typeOf(node.id)?.operation === "form");
  const parameter = (key: string) => graph.nodes.find(node => typeOf(node.id)?.parameter?.key === key);
  const result = graph.edges.find(edge => edge.to === "result" && edge.input === "value");
  const record = typeOf(result?.from);
  if (!form || !result || record?.operation !== "object") return original;

  const addField = (field: Field, after: string, permission: "all" | "options", values: Record<string, string | boolean>, whenChecked = false) => {
    if (parameter(field.key)) return false;
    const anchor = parameter(after);
    const ui = graph.nodes.find(node => node.id === graph.edges.find(edge =>
      edge.from === anchor?.id && edge.out === "binding")?.to);
    const section = graph.edges.find(edge => edge.from === ui?.id && /^child\d+$/.test(edge.input));
    if (!anchor || !ui || !section) return false;

    const typeId = graph.id + ".param." + field.key;
    const uiId = "field_" + field.key;
    if (doc.types.some(type => type.id === typeId) || graph.nodes.some(node => node.id === field.key || node.id === uiId)) return false;

    doc.types.push(parameterType(typeId, field.name, field, permission));
    const y = Math.max(...graph.nodes.filter(node => node.x === anchor.x || node.x === ui.x).map(node => node.y)) + 220;
    graph.nodes.push({id:field.key,type:typeId,name:field.name,x:anchor.x,y,values:{}},
      {id:uiId,type:ui.type,name:field.name,x:ui.x,y,values});
    const index = Number(section.input.slice(5)) + 1;
    for (const edge of graph.edges) {
      if (edge.to === section.to && /^child\d+$/.test(edge.input) && Number(edge.input.slice(5)) >= index) {
        edge.input = "child" + (Number(edge.input.slice(5)) + 1);
      }
    }
    let control = uiId;
    if (whenChecked) {
      control = uiId + "_visible";
      graph.nodes.push({ id: control, type: "ui.condition", name: field.name, x: ui.x + 300, y, values: {} });
      graph.edges.push({ from: anchor.id, out: "value", to: control, input: "visible" },
        { from: anchor.id, out: "value", to: field.key, input: "active" },
        { from: uiId, out: "value", to: control, input: "child" });
    }
    graph.edges.push(...graph.edges.filter(edge => edge.to === anchor.id && ["values","defaults","role"].includes(edge.input)).map(edge => ({...edge,to:field.key})),
      {from:field.key,out:"binding",to:uiId,input:"binding"}, {from:control,out:"value",to:section.to,input:"child"+index},
      {from:field.key,out:"value",to:result.from,input:field.key});
    const recordField = whenChecked ? { ...field, required: false } : field;
    record.fields.push({...recordField,direction:"input"});
    record.fields.find(port => port.key === result.out)?.shape?.push(recordField);
    return true;
  };

  if (graph.name === previousTitle) graph.name = QUESTIONNAIRE_TITLE;
  if (form.values.title === previousTitle) form.values.title = QUESTIONNAIRE_TITLE;
  const root = doc.product ? doc.diagrams.find(item => item.id === doc.product?.root) : nested ? entry : undefined;
  const instance = root?.nodes.find(node => node.id === tool.id);
  if (instance) instance.name = QUESTIONNAIRE_TITLE;
  const legacy = doc.tools.find(item => item.id === tool.id);
  if (legacy) legacy.name = QUESTIONNAIRE_TITLE;
  const sizeAdded = addField(cabinetSizeField(), "stationType", "all", {widget:"select"});
  const cableAdded = addPumpCableLength && addField({
    ...makeField("pumpCableLengthM", "Длина кабеля", "float", "length", "м"), min: Number.MIN_VALUE,
    required: true, tooltip: "Длина кабеля для подключения одного насоса",
  }, "cabinetSeparate", "options", { widget: "number" }, true);
  const dendorAdded = addField({ ...makeField("dendorValves", "Арматура Дендор", "boolean", "flag"), initial: false },
    parameter("vibrationCompensators") ? "vibrationCompensators" : "membraneTank", "options",
    {widget:"toggle"});

  // Older publications can already contain the field with the original stock hint.
  const dendorControl = graph.nodes.find(node => node.id === "field_dendorValves");
  if (dendorControl?.values.hint === "В стандартной комплектации применяется РЕОН") {
    delete dendorControl.values.hint;
    return doc;
  }
  return sizeAdded || dendorAdded || cableAdded || tool.name === previousTitle ? doc : original;
}
