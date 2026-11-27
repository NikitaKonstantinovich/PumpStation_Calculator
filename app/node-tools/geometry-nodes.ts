import { makeField, type NodeType } from "../engineering/schema";
import type { Step } from "../engineering/engine";
import type { ModelEntity, ProjectConfig, SettingsEntity, SpecEntity } from "../project-config";
import { removeLegacyFireRelayModels } from "../model-editor/instrument-assemblies";
import { editorWithoutSeparateCabinet } from "../model-editor/separate-cabinet";
import { removeNonFireReonControls } from "../model-editor/valve-controls";
import type { Pump } from "../pump-catalog";
import { canUseGeometry } from "../user-types";
import type { ParameterBinding, ToolContext, Values, View } from "./schema";
export type GeometryViewData = {project:ProjectConfig;pumps:Pump[];model:ModelEntity};
export const GEOMETRY_OPERATION="ui.stationGeometry";
export function geometryNodeTypes():NodeType[] {
  return [{id:GEOMETRY_OPERATION,name:"3D-геометрия установки",description:"Строит модель только при включённой геометрии. Получает состав установки по графу, сохраняет ручную компоновку в параметр.",category:"Геометрия",operation:GEOMETRY_OPERATION,formulas:{},fields:[
    {...makeField("enabled","Расчёт геометрии","boolean","flag"),initial:false},makeField("data","Состав установки","object","stationSpecificationResult"),makeField("binding","Настройки модели","object","parameterBinding"),{...makeField("value","Интерфейс","object","view"),direction:"output"}
  ]}];
}
export function executeGeometry(step:Step,v:Values,context:ToolContext):Values|undefined {
  if(step.operation!==GEOMETRY_OPERATION)return;
  const binding=v.binding as ParameterBinding|undefined;
  const enabled=v.enabled===true && canUseGeometry(context.role);
  const data=v.data as {project?:ProjectConfig;pumps?:Pump[]}|undefined;
  const view:View={kind:"station-geometry",node:step.id,label:"3D-модель установки",enabled,binding};
  if (enabled && data?.project && Array.isArray(data.pumps)) {
    let model: ModelEntity = binding?.value && typeof binding.value === "object"
      ? binding.value as ModelEntity : { kind: "model", view: { rotation: 0, zoom: 1 } };
    // Workspace 2 saves the editor in a graph parameter, outside the station-model
    // entity decoded by parseProjectConfig. Clean the bound scene before first display.
    const editor = model.editor;
    if (editor?.assembly) {
      const spec = (data.project.entities["station-spec"] as SpecEntity | undefined)?.items;
      const settings = data.project.entities["station-settings"] as SettingsEntity | undefined;
      const assembly = removeNonFireReonControls(removeLegacyFireRelayModels(editor.assembly, spec), settings?.stationType, spec);
      let cleaned = editor;
      if (assembly !== editor.assembly) {
        const selectedId = assembly.components.some(c => c.id === editor.selectedId) ? editor.selectedId : null;
        cleaned = { ...editor, assembly, selectedId };
      }
      cleaned = editorWithoutSeparateCabinet(cleaned, settings?.cabinetSeparate === true, spec);
      // The graph validates the original parameter binding; the editor consumes the cleaned model.
      if (cleaned !== editor) model = { ...model, editor: cleaned };
    }
    view.geometry = { project: data.project, pumps: data.pumps, model };
  }
  return {value:view};
}
