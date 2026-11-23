import type { ProjectConfig, SettingsEntity } from "../project-config";
import { nonnegative, positive, type Part, type MassResult, type MassRole, type MassStatus } from "./types";

const componentLabels: Record<MassRole, string> = {
 primaryPump: "Насосы первого контура",
 secondaryPump: "Насосы второго контура",
 suctionCollector: "Всасывающий коллектор",
 dischargeCollector: "Напорный коллектор",
 insertion: "Вставки",
 frame: "Рама-основание",
};
export const MASS_STATUS_LABELS: Record<MassStatus, string> = {
 complete: "Полностью завершён",
 assumed: "Завершён с допущениями",
 incomplete: "Не завершён",
};

export function requiredStationMass(project: ProjectConfig): MassRole[] {
 const settings = project.entities["station-settings"] as SettingsEntity;
 const required: MassRole[] = ["primaryPump", "suctionCollector", "dischargeCollector", "frame"];
 if (settings.stationType === "combined" || settings.stationType === "fire" && settings.jockeyPump) required.push("secondaryPump");
 return required;
}

/** Exactly one accounting level per assembly; unknown mass is never zero. */
export function stationMass(parts:Part[],required:readonly MassRole[]=[],waterKg:number|null=0):MassResult {
 if(waterKg!==null&&!nonnegative(waterKg))throw Error("Некорректная масса воды в коллекторах");
 const rows:MassResult["rows"]=[],seen=new Set<string>(),present=new Set<MassRole>(),requiredMissing=new Set<string>();
 let requiredDryKg=0;
 function visit(p:Part,multiplier:number,insideRequiredPart:boolean):number|null{
  if(seen.has(p.id))throw Error("Повторный учёт массы: "+p.id);seen.add(p.id);
  if(!nonnegative(p.quantity))throw Error("Некорректное количество: "+p.name);
  const quantity=p.quantity*multiplier,role=p.massRole??(p.role==="frame"?"frame":undefined);
  if(!quantity){
   if(role==="insertion")requiredMissing.add(p.name);
   return 0;
  }
  const childrenCovered=insideRequiredPart||role!==undefined;
  let massKg:number|null;
  if(p.massAccounting==="children"&&p.children?.length){
   const masses=p.children.map(c=>visit(c,quantity,childrenCovered));
   massKg=masses.every(nonnegative)?masses.reduce((sum,mass)=>sum+mass,0):null;
  }else{
   massKg=nonnegative(p.unitMassKg)?p.unitMassKg*quantity:null;
   rows.push({id:p.id,name:p.name,quantity,massKg,source:p.source});
   if(massKg===null)p.children?.forEach(c=>visit(c,quantity,childrenCovered));
  }
  if(role){
   present.add(role);
   if(!positive(massKg))requiredMissing.add(p.name);
   else if(!insideRequiredPart)requiredDryKg+=massKg;
  }
  return massKg;
 }
 parts.forEach(p=>visit(p,1,false));
 for(const role of required)if(!present.has(role))requiredMissing.add(componentLabels[role]);
 const missing=[...new Set([...rows.filter(r=>r.massKg===null).map(r=>r.name),...requiredMissing])];
 const knownDryKg=rows.reduce((s,r)=>s+(r.massKg??0),0);
 const dryStatus:MassStatus=requiredMissing.size||!positive(knownDryKg)?"incomplete":
  missing.length===0?"complete":positive(requiredDryKg)?"assumed":"incomplete";
 const dryKg=dryStatus==="complete"?knownDryKg:null;
 const estimatedDryKg=dryStatus==="assumed"?requiredDryKg*1.3:null;
 if(waterKg===null){
  requiredMissing.add("Вода в коллекторах");
  missing.push("Вода в коллекторах");
 }
 const status=waterKg===null?"incomplete":dryStatus;
 const calculatedDryKg=dryKg??estimatedDryKg;
 const operatingKg=waterKg===null||calculatedDryKg===null?null:calculatedDryKg+waterKg;
 const loadKg=operatingKg===null?null:status==="complete"?operatingKg*1.05:operatingKg;
 return {status,dryKg,estimatedDryKg,waterKg,operatingKg,loadKg,liftingKg:loadKg,knownDryKg,requiredMissing:[...requiredMissing],missing,rows};
}
