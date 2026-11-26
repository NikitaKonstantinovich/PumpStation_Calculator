import { buildHydraulicOptions } from "./hydraulic-option-assembly";
import { addFirePumpInstruments, FIRE_PUMP_INSTRUMENTS_REVISION } from "./fire-pump-instruments";
import { acceptInstrumentFitting } from "./instrument-connection";
import { dischargeInstrumentPressure } from "./instrument-pressure";
import { selectDischargeInstruments } from "./suction-instruments";
import { lineSpecParts, price } from "./line-spec-parts";
import { normalizeSpecificationItems } from "./specification-items";
import { pressureChecksEnabled, withoutPressureChecks } from "./pressure-check-policy";
import type { InputEntity, ProjectConfig, SettingsEntity, SpecEntity, SpecItem } from "./project-config";
import type { CollectorsEntity } from "./collector-project";

const transducerRow=(row:SpecItem)=>row.generatedBy==="hydraulic-options"&&
  (row.assemblyRole==="discharge:transducer"||row.hydraulicPart?.location==="discharge:transducer");
const partRole=(row:SpecItem)=>row.hydraulicPart?.role??(row.assemblyRole==="discharge:transducer"?"product":row.assemblyRole);
const fireRelayPart = (row: SpecItem) => row.generatedBy === "discharge-line" &&
  /^(primary|secondary)-sensor-(valve|bush|relay|seals)$/.test(row.assemblyRole ?? "");

/** Repair only the already-generated KIP in an opened station snapshot. Keep
 * collector/insertion calculations, other purchased prices and manual rows.
 * Historical revisions remain immutable in storage. */
export function repairSavedInstrumentSpecification(project:ProjectConfig,resources:Parameters<typeof buildHydraulicOptions>[1]):ProjectConfig {
  const spec=project.entities["station-spec"] as SpecEntity;
  if(!resources.pumps?.length)return project;
  const checkPressure = pressureChecksEnabled(project.entities["station-settings"] as SettingsEntity);
  const collector = (project.entities["station-collectors"] as CollectorsEntity).discharge.configuration;
  const savedLine = spec.items.find(row => row.generatedBy === "discharge-line");
  const canRepairFireKit = (project.entities["system-input"] as InputEntity).calculated && collector && savedLine;
  const fireParts:SpecItem[] = [];
  if (canRepairFireKit) {
    const parts = lineSpecParts(fireParts,"discharge",savedLine.sourceFingerprint ?? FIRE_PUMP_INSTRUMENTS_REVISION,collector,resources,resources.collectorCatalog);
    addFirePumpInstruments(parts,resources.items,project,resources.pumps);
  }
  const remainingFireParts = new Map(fireParts.map(row => [row.assemblyRole, row]));
  const old=spec.items.filter(transducerRow),main=old.find(row=>row.assemblyRole==="discharge:transducer");
  let replacement:SpecItem[]=[];
  if(main){
    replacement=buildHydraulicOptions(project,resources).filter(transducerRow).map((fresh,index)=>{
      const role=partRole(fresh),previous=old.find(row=>partRole(row)===role);
      const recipe=main.hydraulicAssembly?.parts.find(row=>row.assemblyRole===role);
      const knownPrice=previous?.price??recipe?.price;
      return {...fresh,position:previous?.position??`${main.position}.${String(index).padStart(2,"0")}`,
        ...(role!=="product"&&typeof knownPrice==="number"?{price:knownPrice}:{})};
    });
    const nextMain=replacement.find(row=>row.assemblyRole==="discharge:transducer");
    if(nextMain?.hydraulicAssembly){
      const assembly=nextMain.hydraulicAssembly;
      nextMain.hydraulicAssembly={...assembly,parts:assembly.parts.map(part=>{
        const row=replacement.find(row=>partRole(row)===part.assemblyRole);
        return row?{...part,price:row.price}:part;
      })};
    }
  }
  let inserted=false;
  let removedFirePart=false;
  const items=spec.items.flatMap<SpecItem>(row=>{
    if(replacement.length&&transducerRow(row)){
      if(inserted)return [];
      inserted=true;return replacement;
    }
    if (!checkPressure && row.generatedBy === "discharge-line" && row.assemblyRole === "gauge") {
      const rating = dischargeInstrumentPressure(project,resources.pumps);
      const gauge = selectDischargeInstruments(resources.items,rating.headM,rating,false).find(part => part.role === "gauge")!;
      const amount = price(gauge.item);
      return [{...withoutPressureChecks(row),name:gauge.name,equipmentId:gauge.item?.id,price:amount,
        details:gauge.details,description:gauge.description,status:amount===null?"clarify":"selected",
        technicalStatus:gauge.item?"ready":"unverified",technicalNotes:row.technicalNotes ? [] : undefined}];
    }
    if(canRepairFireKit && fireRelayPart(row)){
      const fresh=remainingFireParts.get(row.assemblyRole);
      if(!fresh){removedFirePart=true;return [];}
      remainingFireParts.delete(row.assemblyRole);
      const retainPrice=row.assemblyRole!=="primary-sensor-relay" && row.equipmentId===fresh.equipmentId && typeof row.price==="number";
      return [acceptInstrumentFitting({...withoutPressureChecks(row),...fresh,position:row.position,
        ...(retainPrice?{price:row.price}:{}),technicalNotes:row.technicalNotes ? [] : undefined})];
    }
    return [acceptInstrumentFitting(row)];
  });
  const normalized=replacement.length===old.length && !removedFirePart && !remainingFireParts.size ? items :
    normalizeSpecificationItems([...items,...Array.from(remainingFireParts.values(),acceptInstrumentFitting)]);
  return JSON.stringify(normalized)===JSON.stringify(spec.items)?project:
    {...project,entities:{...project.entities,"station-spec":{...spec,items:normalized}}};
}
