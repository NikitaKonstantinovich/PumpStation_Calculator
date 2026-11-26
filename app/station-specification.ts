import { engineeringOperation, registerOperation } from "./engineering/runtime";
import {refreshSuctionSpecification} from "./station-hydraulic-calculation";
import { secondaryStationEnabled, validStationInput, specificationSourceFingerprint } from "./station-input-identity";
import { synchronizeHydraulicOptions } from "./hydraulic-option-assembly";
import { normalizeHydraulicOptions } from "./hydraulic-option-config";
import { bindProjectComponents } from "./base-values-components";
import type { InputEntity, ProjectConfig, SettingsEntity, SpecEntity, SpecItem, SpecOption } from "./project-config";
import type { ComponentsDatabase } from "./component-database-types";
import type { SmartCabinet } from "./smart-cabinet-types";
import { cataloguePurchasePriceRub, type Pump } from "./pump-catalog";
import { isVerticalPump, SECONDARY_VERTICAL_REQUIRED } from "./pump-orientation";
import { projectControlCabinetItem, type ControlCabinet } from "./control-cabinet-selection";
import { CABINET_SIZES, cabinetDimensionsLabel, effectiveCabinetSize, projectCabinetDimensions, readCabinetDimensions } from "./control-cabinet-dimensions";
import { synchronizeCollectors } from "./collector-project";
import { normalizeSpecificationItems, replaceSpecificationRole } from "./specification-items";
import { automaticFrameItem, frameSpecificationItem, projectFrameSelection } from "./frame-selection";
import { applyProjectManualOptions } from "./project-manual-options";
import { applyStationMarkup } from "./station-markup";
import { stationElevationInsertions } from "./station-elevation-insertions";

export { secondaryStationEnabled, validStationInput, specificationSourceFingerprint } from "./station-input-identity";

export function cabinetSourceFingerprint(project: ProjectConfig) {
  const settings = project.entities["station-settings"] as SettingsEntity;
  const inputs = [project.entities["system-input"] as InputEntity, ...(secondaryStationEnabled(settings) ? [project.entities["system-input-2"] as InputEntity] : [])];
  const size = effectiveCabinetSize(settings);
  return JSON.stringify([settings.stationType, settings.jockeyPump, ...inputs.map(input => [input.selectedPumpId, input.workingPumpCount, input.reservePumpCount]), ...(size ? [size] : [])]);
}

export type StationSpecificationResources = {
  pumps: Pump[] | null;
  cabinets: ControlCabinet[] | null;
  smartCabinets: SmartCabinet[] | null;
  components?: ComponentsDatabase;
};
type HydraulicRefresh = (project: ProjectConfig, database?: ComponentsDatabase, force?: boolean, pumps?: readonly Pump[] | null) => ProjectConfig;
const valveRoles = new Set<SpecOption>(["primarySuctionValve", "primaryDischargeValve", "primaryCheckValve", "secondarySuctionValve", "secondaryDischargeValve", "secondaryCheckValve"]);
const stale = (item: SpecItem, reason: string): SpecItem => ({ ...item, technicalStatus: "stale", technicalNotes: [reason], price: null });

/** One transaction for a confirmed selection, resource refresh, import or undo. No I/O. */
export function corePreparePumpRows(project: ProjectConfig, resources: StationSpecificationResources) {
  const priorSettings=project.entities["station-settings"] as SettingsEntity;
  if(priorSettings.hydraulicOptions){
    const hydraulicOptions=normalizeHydraulicOptions(priorSettings.hydraulicOptions);
    if(JSON.stringify(hydraulicOptions)!==JSON.stringify(priorSettings.hydraulicOptions))project={...project,entities:{...project.entities,"station-settings":{...priorSettings,hydraulicOptions}}};
  }
  if(resources.components)resources={...resources,components:bindProjectComponents(project,resources.components)};
  const settings = project.entities["station-settings"] as SettingsEntity;
  const spec = project.entities["station-spec"] as SpecEntity;
  const secondary = secondaryStationEnabled(settings);
  const primary = project.entities["system-input"] as InputEntity;
  let second = project.entities["system-input-2"] as InputEntity;
  const verticalSecondRequired = secondary && validStationInput(primary) && isVerticalPump(resources.pumps?.find(pump => pump.id === primary.selectedPumpId));
  const secondPump = verticalSecondRequired && resources.pumps?.find(pump => pump.id === second.selectedPumpId);
  if (secondPump && !isVerticalPump(secondPump)) {
    second = { ...second, selectedPumpId: undefined, selectedPumpModel: undefined };
    project = { ...project, station: { ...project.station, secondaryPumpId: undefined, secondaryPumpModel: undefined },
      entities: { ...project.entities, "system-input-2": second } };
  }
  const reasons: string[] = [];
  let items = secondary ? spec.items : spec.items.filter(item => !item.assemblyRole?.startsWith("secondary-") &&
    !["secondaryPump", "secondarySuctionValve", "secondaryDischargeValve", "secondaryCheckValve"].includes(item.option ?? ""));
  const station = { ...project.station };
  const entities = { ...project.entities };
  for (const [input, isSecond] of [[primary, false], [second, true]] as const) {
    const active = !isSecond || secondary, valid = active && validStationInput(input);
    const option = isSecond ? "secondaryPump" : "primaryPump";
    const pump = resources.pumps?.find(pump => pump.id === input.selectedPumpId);
    const total = valid ? input.workingPumpCount! + input.reservePumpCount! : undefined;
    const model = pump ? `${pump.manufacturer} ${pump.model}` : input.selectedPumpModel;
    Object.assign(station, isSecond ? {
      secondaryPumpId: active ? input.selectedPumpId : undefined, secondaryPumpModel: active ? model : undefined,
      secondaryWorkingPumpCount: valid ? input.workingPumpCount : undefined, secondaryReservePumpCount: valid ? input.reservePumpCount : undefined, secondaryTotalPumpCount: total,
    } : {
      selectedPumpId: input.selectedPumpId, selectedPumpModel: model, workingPumpCount: valid ? input.workingPumpCount : undefined,
      reservePumpCount: valid ? input.reservePumpCount : undefined, totalPumpCount: total,
    });
    if (!active) { items = replaceSpecificationRole(items, option); continue; }
    const issue = !valid ? `Контур ${isSecond ? 2 : 1}: задайте корректную рабочую точку и количество насосов.` : !input.selectedPumpId ? (isSecond && verticalSecondRequired ? SECONDARY_VERTICAL_REQUIRED : `Контур ${isSecond ? 2 : 1}: насос не выбран.`) :
      !resources.pumps ? "Каталог насосов недоступен; выбранное оборудование не проверено." : !pump ? `Контур ${isSecond ? 2 : 1}: выбранный насос отсутствует в каталоге.` : null;
    if (issue) reasons.push(issue);
    if (!input.selectedPumpId) { items = replaceSpecificationRole(items, option); continue; }
    const row: SpecItem = { position: isSecond ? "02" : "01", option, section: "pump", generatedBy: "station", equipmentId: input.selectedPumpId,
      name: pump ? `Насос ${model}` : `Насос контура ${isSecond ? 2 : 1}`, quantity: total ?? 0, unit: "шт.",
      details: pump ? `${pump.power ?? "Мощность не указана"} кВт · ${pump.series === "CHLF(T)" && pump.article ? pump.article : pump.series} · ${input.workingPumpCount ?? "?"} раб. + ${input.reservePumpCount ?? "?"} рез.` : "Исполнение не проверено",
      price: !issue && pump ? cataloguePurchasePriceRub(pump, settings) : null,
      listPrice: pump?.price, priceCurrency: pump?.priceCurrency, manufacturer: pump?.manufacturer,
      description: isSecond ? "Насос второго контура" : "Рабочие и резервные насосы", status: issue ? "clarify" : "selected",
      technicalStatus: issue ? "stale" : "ready", technicalNotes: issue ? [issue] : [] };
    items = replaceSpecificationRole(items, option, row);
  }

  return {project,resources,primary,second,secondary,settings,spec,station,entities,reasons,items};
}
type PumpRows = ReturnType<typeof corePreparePumpRows> & { eligibleSmartCabinets?: SmartCabinet[] };
export function coreStationCabinetRows(batch:PumpRows) {
  return applyCabinetSelection(batch,cabinetSelectionReady(batch),batch.settings.stationType==="smart"?batch.resources.smartCabinets!==null:batch.resources.cabinets!==null);
}
export function coreCabinetSelectionReady(batch:PumpRows){
  const {primary,second,secondary,resources}=batch;
  return !!(validStationInput(primary)&&resources.pumps?.some(p=>p.id===primary.selectedPumpId)&&(!secondary||validStationInput(second)&&resources.pumps?.some(p=>p.id===second.selectedPumpId)));
}
export function coreApplyCabinetSelection(batch:PumpRows,cabinetReady:boolean,catalogAvailable:boolean) {
  const {project,resources,primary,second,secondary,settings}=batch;
  const reasons=[...batch.reasons]; let items=batch.items;
  const pump = resources.pumps?.find(pump => pump.id === primary.selectedPumpId);
  const previousCabinet = items.find(item => item.option === "controlCabinet");
  const cabinetFingerprint = cabinetSourceFingerprint(project);
  const size = effectiveCabinetSize(settings);
  const requestedDimensions = size && CABINET_SIZES[size];
  const primaryCount = (primary.workingPumpCount ?? 0) + (primary.reservePumpCount ?? 0);
  const count = primaryCount + (secondary ? (second.workingPumpCount ?? 0) + (second.reservePumpCount ?? 0) : 0);
  const secondaryPower = secondary ? resources.pumps?.find(p => p.id === second.selectedPumpId)?.power : undefined;
  const power = secondary ? pump?.power != null && secondaryPower != null ? Math.max(pump.power, secondaryPower) : null : pump?.power ?? null;
  const placement = (id?: string) => projectCabinetDimensions(settings, count, power, id, resources);
  // Explicit manual selections survive. Their applicability must be rechecked after a motor/type change.
  if (previousCabinet && previousCabinet.generatedBy !== "station") {
    let manual = previousCabinet;
    if (cabinetReady && catalogAvailable && previousCabinet.quantity > 0 && (!readCabinetDimensions(manual.cabinetDimensions) || manual.cabinetPlacementNote)) {
      const choice = requestedDimensions ? { size:requestedDimensions, note:undefined } : placement(manual.equipmentId);
      manual = { ...manual, cabinetDimensions:choice.size, cabinetPlacementNote:[`Корпус ${cabinetDimensionsLabel(choice.size)}`, choice.note].filter(Boolean).join(" · ") };
    }
    if (!cabinetReady || previousCabinet.sourceFingerprint !== cabinetFingerprint) {
      manual = { ...stale(manual, "Ручной шкаф: проверьте применимость к текущим насосам и габаритам из опросного листа."), price: manual.price };
    }
    if (manual !== previousCabinet) items = replaceSpecificationRole(items, "controlCabinet", manual);
  } else if (cabinetReady && catalogAvailable && pump) {
    const row = projectControlCabinetItem(resources.cabinets ?? [], batch.eligibleSmartCabinets ?? resources.smartCabinets ?? [], settings, pump, primaryCount);
    const selection = placement(row.equipmentId);
    const needsConfirmation = requestedDimensions && (requestedDimensions.heightMm !== selection.size.heightMm || requestedDimensions.widthMm !== selection.size.widthMm);
    const cabinetDimensions = needsConfirmation ? requestedDimensions : selection.size;
    const placementNote = requestedDimensions ? undefined : selection.note;
    const jockeyUnchecked = settings.stationType === "fire" && settings.jockeyPump;
    items = replaceSpecificationRole(items, "controlCabinet", { ...row, option: "controlCabinet", generatedBy: "station", sourceFingerprint: cabinetFingerprint,
      cabinetDimensions, details: [row.details, `Корпус ${cabinetDimensions.heightMm}×${cabinetDimensions.widthMm} мм (В×Ш)`, placementNote].filter(Boolean).join(" · "),
      ...(needsConfirmation ? { name: "Шкаф управления", equipmentId: undefined, price: null, status: "clarify" as const,
        details: "Корпус " + cabinetDimensionsLabel(requestedDimensions) } : {}),
      technicalStatus: row.status === "selected" && !jockeyUnchecked && !needsConfirmation ? "ready" : "unverified",
      technicalNotes: [
        ...(needsConfirmation ? ["Требуется подтвердить комплектацию и стоимость шкафа с заданными габаритами."] : []),
        ...(jockeyUnchecked ? ["Шкаф FPJ: применимость к мощности и количеству жокей-насосов требует проверки; автоматический подбор учитывает только основные насосы."] : []),
      ] });
  } else {
    const reason = !cabinetReady ? "Шкаф требует пересчёта: не подтверждены насосы и количество активных контуров." : "Каталог шкафов недоступен; подбор требует пересчёта.";
    reasons.push(reason);
    items = replaceSpecificationRole(items, "controlCabinet", { position: "03", option: "controlCabinet", generatedBy: "station", section: "control", name: "Шкаф управления",
      details: requestedDimensions ? "Корпус " + cabinetDimensionsLabel(requestedDimensions) : "Не подобран", quantity: 0, unit: "шт.", price: null, status: "clarify", technicalStatus: "stale", technicalNotes: [reason] });
  }

  return {...batch,cabinetReady:Boolean(cabinetReady),items,reasons};
}
export function coreStationFrameRows(batch:ReturnType<typeof coreStationCabinetRows>) {
  return applyFrameSelection(batch,projectFrameSelection(batch.project,batch.resources.pumps));
}
export function coreApplyFrameSelection(batch:ReturnType<typeof coreStationCabinetRows>,frameSelection:ReturnType<typeof projectFrameSelection>){
  const {project,resources,spec,station,primary,second,cabinetReady,reasons}=batch;
  const entities={...batch.entities}; let items=batch.items;

  const frameRows = items.filter(item => item.option === "frame");
  if (frameRows.every(automaticFrameItem)) {
    items = replaceSpecificationRole(items, "frame", frameSpecificationItem(frameSelection, Boolean(cabinetReady)));
  } else {
    // Keep explicit manual frames and prices; changed pumps require an applicability review.
    items = items.map(item => item.option === "frame" && (!cabinetReady || item.sourceFingerprint !== frameSelection.sourceFingerprint)
      ? { ...item, technicalStatus: "stale", technicalNotes: ["Ручная рама: проверьте соответствие текущим насосам, массе и монтажным размерам."] } : item);
  }

  // Invalid inputs must not reach the assembly generators as a calculated circuit.
  for (const [key, input] of [["system-input", primary], ["system-input-2", second]] as const) {
    if (!validStationInput(input)) entities[key] = { ...input, calculated: false };
  }
  const next:ProjectConfig = { ...project, station, entities: { ...entities, "station-spec": { ...spec, items } } };
  return { original:project, next, resources, cabinetReady:Boolean(cabinetReady), reasons };
}
export function corePrepareStation(project:ProjectConfig, resources:StationSpecificationResources) {
  return stationFrameRows(stationCabinetRows(preparePumpRows(project,resources)));
}
export type StationWork=ReturnType<typeof prepareStation>;
export function coreStationCollectors(work:StationWork):StationWork {
  return {...work,next:synchronizeCollectors(work.next,work.resources.components?.collectorCatalog,work.resources.pumps)};
}
let refreshImplementation:HydraulicRefresh=refreshSuctionSpecification;
export function coreStationLines(work:StationWork):StationWork {
  const {components,pumps}=work.resources;
  if(!components)return {...work,reasons:[...work.reasons,"Каталог комплектующих недоступен; гидравлические узлы требуют пересчёта."]};
  return {...work,next:refreshImplementation(work.next,components,true,pumps)};
}
export function coreStationOptions(work:StationWork):StationWork {
  const {components,pumps}=work.resources;
  return components?{...work,next:synchronizeHydraulicOptions(work.next,{...components,pumps})}:work;
}
export function coreFinalizeStation(work:StationWork):ProjectConfig {
  const {original:project,cabinetReady,resources,reasons}=work;
  const primary=project.entities["system-input"] as InputEntity,second=project.entities["system-input-2"] as InputEntity;
  let next="frameResult" in work ? work.next : stationElevationInsertions(work.next,resources.pumps,resources.components);
  const nextSpec = next.entities["station-spec"] as SpecEntity;
  const items = nextSpec.items.map(item => {
    const hydraulic = item.generatedBy === "hydraulic-options" || ["membraneTank", "pressureTransducer", "collectorPlugs", "isolatingValves"].includes(item.option ?? "") || item.generatedBy === "suction-line" || item.generatedBy === "discharge-line" || valveRoles.has(item.option as SpecOption);
    const dependent = hydraulic || item.option === "suctionCollector" || item.option === "dischargeCollector";
    if (dependent && !resources.components) return stale(item, "Каталог комплектующих недоступен; состав и цены не проверены.");
    if (dependent && !cabinetReady) return stale(item, "Исходные данные или насосы активных контуров не подтверждены; узел требует пересчёта.");
    return item;
  });
  next = { ...next, entities: { ...next.entities, "system-input": primary, "system-input-2": second,
    "station-spec": { ...nextSpec, identityVersion: 1, items: normalizeSpecificationItems(items), synchronization: { fingerprint: specificationSourceFingerprint(project), reasons: [...new Set(reasons)] } } } };
  next = applyStationMarkup(applyProjectManualOptions(next));
  return JSON.stringify(next) === JSON.stringify(project) ? project : next;
}

export function coreStationComposition(project:ProjectConfig,resources:StationSpecificationResources):ProjectConfig {
  const prepared=prepareStation(project,resources);
  const collectors=stationCollectors(prepared);
  const lines=stationLines(collectors);
  return finalizeStation(stationOptions(lines));
}
/** Keep the original synchronous caller contract, including injected hydraulic refresh. */
export function synchronizeStationSpecification(project:ProjectConfig,resources:StationSpecificationResources,refresh:HydraulicRefresh=refreshSuctionSpecification):ProjectConfig {
  const previous=refreshImplementation;refreshImplementation=refresh;
  try{return stationComposition(project,resources);}finally{refreshImplementation=previous;}
}

export function stationComposition(...args: Parameters<typeof coreStationComposition>): ReturnType<typeof coreStationComposition> {
  return engineeringOperation("stationComposition", coreStationComposition, args);
}

registerOperation("stationComposition", ["project","resources"], coreStationComposition);

export function prepareStation(...args: Parameters<typeof corePrepareStation>): ReturnType<typeof corePrepareStation> {
  return engineeringOperation("prepareStation", corePrepareStation, args);
}

registerOperation("prepareStation", ["project","resources"], corePrepareStation);

export function stationCollectors(...args: Parameters<typeof coreStationCollectors>): ReturnType<typeof coreStationCollectors> {
  return engineeringOperation("stationCollectors", coreStationCollectors, args);
}

registerOperation("stationCollectors", ["work"], coreStationCollectors);

export function stationLines(...args: Parameters<typeof coreStationLines>): ReturnType<typeof coreStationLines> {
  return engineeringOperation("stationLines", coreStationLines, args);
}

registerOperation("stationLines", ["work"], coreStationLines);

export function stationOptions(...args: Parameters<typeof coreStationOptions>): ReturnType<typeof coreStationOptions> {
  return engineeringOperation("stationOptions", coreStationOptions, args);
}

registerOperation("stationOptions", ["work"], coreStationOptions);

export function finalizeStation(...args: Parameters<typeof coreFinalizeStation>): ReturnType<typeof coreFinalizeStation> {
  return engineeringOperation("finalizeStation", coreFinalizeStation, args);
}

registerOperation("finalizeStation", ["work"], coreFinalizeStation);

export function preparePumpRows(...args: Parameters<typeof corePreparePumpRows>): ReturnType<typeof corePreparePumpRows> {
  return engineeringOperation("preparePumpRows", corePreparePumpRows, args);
}
registerOperation("preparePumpRows", ["project","resources"], corePreparePumpRows);

export function stationCabinetRows(...args: Parameters<typeof coreStationCabinetRows>): ReturnType<typeof coreStationCabinetRows> {
  return engineeringOperation("stationCabinetRows", coreStationCabinetRows, args);
}
registerOperation("stationCabinetRows", ["batch"], coreStationCabinetRows);

export function stationFrameRows(...args: Parameters<typeof coreStationFrameRows>): ReturnType<typeof coreStationFrameRows> {
  return engineeringOperation("stationFrameRows", coreStationFrameRows, args);
}
registerOperation("stationFrameRows", ["batch"], coreStationFrameRows);

export function cabinetSelectionReady(...args:Parameters<typeof coreCabinetSelectionReady>):ReturnType<typeof coreCabinetSelectionReady>{return engineeringOperation("cabinetSelectionReady",coreCabinetSelectionReady,args);}
registerOperation("cabinetSelectionReady",["batch"],coreCabinetSelectionReady);

export function applyCabinetSelection(...args:Parameters<typeof coreApplyCabinetSelection>):ReturnType<typeof coreApplyCabinetSelection>{return engineeringOperation("applyCabinetSelection",coreApplyCabinetSelection,args);}
registerOperation("applyCabinetSelection",["batch","cabinetReady","catalogAvailable"],coreApplyCabinetSelection);

export function applyFrameSelection(...args:Parameters<typeof coreApplyFrameSelection>):ReturnType<typeof coreApplyFrameSelection>{return engineeringOperation("applyFrameSelection",coreApplyFrameSelection,args);}
registerOperation("applyFrameSelection",["batch","frame"],coreApplyFrameSelection);
