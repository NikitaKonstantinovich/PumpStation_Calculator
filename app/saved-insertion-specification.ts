import { installedInsertionPrice } from "./calculated-insertion";
import type { DnEntity, ProjectConfig, SpecEntity, SpecItem, InputEntity } from "./project-config";
import { adoptPumpMatingFlange } from "./pump-mating-flange";
import { insertionDesign, insertionOrientations, insertionOutletDescription, stationLineInsertionDesign, selectStationInsertion } from "./station-insertion-selection";
import type { AssemblyComponent } from "./suction-catalog";

// Earlier releases marked these rows stale solely because the source catalogue or labour rates changed.
const oldPriceWarning = (note: string) => note.startsWith("Расчёт вставки устарел относительно текущего каталога") ||
  note.startsWith("Актуальность расчёта вставки не проверена") || note.includes("Требуется расчёт вставки по выбранным тарифам");

export function refreshSavedSpecificationInsertions(project: ProjectConfig, catalog: AssemblyComponent[]): ProjectConfig {
  const spec = project.entities["station-spec"] as SpecEntity;
  const designs = (project.entities["station-dn"] as DnEntity).insertionDesigns;
  const insertions = catalog.filter(item => item.calculatedInsertion);
  let changed = false;
  const items = spec.items.map((row): SpecItem => {
    const savedRequirement = row.insertionRequirement, assembly = row.insertionAssembly;
    if (!savedRequirement || row.technicalStatus === "error") return row;
    if (row.technicalStatus === "stale" && !row.technicalNotes?.some(oldPriceWarning)) return row;
    const tank = savedRequirement.tankConnection === true;
    const legacyRelay = !tank && (savedRequirement.withSensorNipple === true || assembly?.sensorConnection === "fire-pressure-switch");
    const savedDesign = designs?.[savedRequirement.location] ?? savedRequirement.design ??
      ((legacyRelay || tank) && assembly ? insertionDesign(assembly.snapshot.calculation) : undefined);
    const design = stationLineInsertionDesign(savedRequirement.location, savedDesign, tank);
    if (!assembly && !design && !legacyRelay) return row;
    const requirement = legacyRelay ? { ...savedRequirement, withSensorNipple:false, design } : savedRequirement;
    const incompatible = assembly && !insertionOrientations({ calculatedInsertion:assembly.snapshot }, requirement).length;
    const selected = selectStationInsertion(insertions, { ...requirement, design });
    const item = selected.item;
    const details = legacyRelay || incompatible ? `Вставка ${insertionOutletDescription(requirement)} · DN${requirement.from.dn}–${requirement.to.dn} · PN${requirement.pn}` : row.details;
    if (!item?.calculatedInsertion) {
      if (!legacyRelay && !incompatible) return row;
      changed = true;
      return { ...row, name:details, details, insertionRequirement:requirement, insertionAssembly:undefined, equipmentId:undefined,
        price:null, status:"clarify", technicalStatus:"unverified", technicalNotes:selected.findings.map(finding => finding.message),
        description:selected.explanation, inletPressureCheck:undefined, dischargePressureCheck:undefined };
    }
    const updatedAssembly = { accounting:"assembly" as const, ...assembly, snapshot: item.calculatedInsertion, reversed: selected.reversed };
    if (updatedAssembly.sensorConnection === "fire-pressure-switch") delete updatedAssembly.sensorConnection;
    const price = installedInsertionPrice(updatedAssembly);
    const status = selected.technicalStatus === "ready" && price !== null ? "selected" : "clarify";
    const updated: SpecItem = { ...row, name: item.family, details, equipmentId: item.id, description: selected.explanation, insertionRequirement:requirement,
      insertionAssembly: updatedAssembly, price, technicalStatus: selected.technicalStatus,
      technicalNotes: selected.findings.map(finding => finding.message), status: row.status === "confirmation" ? "confirmation" : status };
    adoptPumpMatingFlange(updated, (project.entities[row.assemblyRole?.startsWith("secondary-") ? "system-input-2" : "system-input"] as InputEntity)?.selectedPumpId);
    if (row.inletPressureCheck) updated.inletPressureCheck = { ...row.inletPressureCheck, baseStatus: status };
    if (row.dischargePressureCheck) updated.dischargePressureCheck = { ...row.dischargePressureCheck, baseStatus: status };
    if (JSON.stringify(updated) === JSON.stringify(row)) return row;
    changed = true;
    return updated;
  });
  return changed ? { ...project, entities: { ...project.entities, "station-spec": { ...spec, items } } } : project;
}
