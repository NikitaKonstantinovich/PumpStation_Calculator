import type { SpecificationResult } from "./specification-nodes";
import type { SpecEntity,SettingsEntity,SpecSection } from "../project-config";
import { coreVisibleSpecificationItems,specificationSection } from "../specification-presentation";
import { specificationMassParts } from "../frame-calculation/specification-mass";
import { MASS_STATUS_LABELS, requiredStationMass, stationMass } from "../frame-calculation/mass";
import { stationCollectorWaterKg } from "../frame-calculation/collector-water";
import { nonnegative,type MassResult,type Part } from "../frame-calculation/types";
import { SPECIFICATION_GROUPS } from "./specification-nodes";
import type { SpecificationExportRow } from "../specification-export";

export type ComponentMassRow={id:string;position:string;name:string;section:SpecSection;details:string;quantity:number;unit:string;unitMassKg:number|null;totalMassKg:number|null;knownMassKg:number;source:string;children:ComponentMassRow[]};
export type ComponentMassData={status:"ready"|"empty";message:string;rows:ComponentMassRow[];totalMassKg:number|null;knownMassKg:number;missingCount:number;mass:Omit<MassResult,"rows">|null};
export const COMPONENT_MASS_GROUPS=SPECIFICATION_GROUPS.filter(group=>group.sections.some(section=>!["labor","markup","other"].includes(section.id)));
export function componentMassData(result:SpecificationResult|null|undefined):ComponentMassData{
 if(!result?.project)return{status:"empty",message:"Подключите результат спецификации.",rows:[],totalMassKg:null,knownMassKg:0,missingCount:0,mass:null};
 const project=result.project,spec=project.entities["station-spec"] as SpecEntity;
 const items=coreVisibleSpecificationItems(spec,project.entities["station-settings"] as SettingsEntity).filter(r=>!["labor","markup","other"].includes(r.section??"")&&!["labor","markup","other"].includes(r.option??""));
 const parts=specificationMassParts({original:project,next:project,resources:result.resources,cabinetReady:true,reasons:[]},{includeFrame:true});
 function row(p:Part,position:string,section:SpecSection,details=""):ComponentMassRow{
  const children=(p.children??[]).map((c,i)=>row(c,position+"."+(i+1),section));
  const own=nonnegative(p.unitMassKg)?p.unitMassKg:null;
  const fromChildren=p.massAccounting==="children"&&children.length>0;
  const unitMassKg=fromChildren?(children.every(c=>c.totalMassKg!==null)?children.reduce((n,c)=>n+c.totalMassKg!,0):null):own;
  const totalMassKg=p.quantity===0?0:unitMassKg===null?null:unitMassKg*p.quantity;
  // For an incomplete frame show its documented stock/parts subtotal without
  // declaring it the finished frame mass or counting parent and children twice.
  const knownMassKg=totalMassKg??children.reduce((n,c)=>n+c.knownMassKg,0)*p.quantity;
  const provenance=p.massSource??p.source;
  const source=children.length?"Расчёт по составу; вложенные детали учтены один раз"+(provenance?". "+provenance:""):provenance??(p.id.startsWith("frame/")||p.role==="frame-member"?"Расчёт рамы":p.componentId?"Каталог оборудования и комплектующих":"Масса не задана");
  return{id:p.id,position,name:p.name,section,details,quantity:p.quantity,unit:p.unit??"шт.",unitMassKg,totalMassKg,knownMassKg,source,children};
 }
 const rows=parts.map((p,i)=>row(p,items[i].position,specificationSection(items[i]),items[i].details));
 const waterKg=stationCollectorWaterKg(project,result.resources.components?.collectorCatalog);
 // Per-part rows are already presented above; omit the duplicate mass ledger.
 // eslint-disable-next-line @typescript-eslint/no-unused-vars
 const {rows:_,...mass}=stationMass(parts,requiredStationMass(project),waterKg);
 const message=mass.status==="complete"?"Для подбора креплений к эксплуатационной массе добавлен запас 5%.":
  mass.status==="assumed"?"Сухая масса рассчитана по сумме масс коллекторов, насосов, вставок и рамы-основания с запасом 30%.":
  "Для расчёта нужны массы насосов, коллекторов, требуемых вставок, рамы и воды в коллекторах.";
 return{status:"ready",message,rows,totalMassKg:mass.dryKg,knownMassKg:mass.knownDryKg,missingCount:rows.filter(r=>r.totalMassKg===null).length,mass};
}
export function componentMassExportRows(data:ComponentMassData):SpecificationExportRow[]{
 const rows:SpecificationExportRow[]=[{kind:"header",cells:["№","Наименование","Кол-во","Ед.","Масса ед., кг","Масса всего, кг","Характеристики","Источник массы"]}];
 const append=(r:ComponentMassRow)=>{rows.push({kind:"item",cells:[r.position,r.name,r.quantity,r.unit,r.unitMassKg,r.totalMassKg,r.details,r.source+(r.totalMassKg===null?`; масса неполная, учтено ${r.knownMassKg.toFixed(3)} кг`:"")]});for(const c of r.children)append({...c,source:"В составе родительской позиции, повторно не суммируется. "+c.source});};
 for(const group of COMPONENT_MASS_GROUPS){
  rows.push({kind:"group",cells:[null,group.title,null,null,null,null,null,null]});
  for(const section of group.sections){if(section.title)rows.push({kind:"subgroup",cells:[null,section.title,null,null,null,null,null,null]});data.rows.filter(r=>r.section===section.id).forEach(append);}
 }
 if(data.mass){
  const m=data.mass;
  rows.push({kind:"total",cells:[null,MASS_STATUS_LABELS[m.status],null,null,null,m.operatingKg,null,
   data.message+(m.requiredMissing.length?` Требуется масса: ${m.requiredMissing.join(", ")}.`:"")]});
 }
 rows.push({kind:"total",cells:[null,data.totalMassKg===null?"Известная часть сухой массы":"Сухая масса станции",null,null,null,data.knownMassKg,null,data.missingCount?`Позиций с неполной массой: ${data.missingCount}`:""]});
 if(data.mass?.estimatedDryKg!=null)rows.push({kind:"total",cells:[null,"Оценка сухой массы",null,null,null,data.mass.estimatedDryKg,null,"С запасом 30%"]});
 if(data.mass?.waterKg!=null)rows.push({kind:"total",cells:[null,"Вода в коллекторах",null,null,null,data.mass.waterKg,null,"Полное заполнение"]});
 if(data.mass?.operatingKg!=null)rows.push({kind:"total",cells:[null,"Эксплуатационная масса",null,null,null,data.mass.operatingKg,null,"С водой в коллекторах"]});
 if(data.mass?.loadKg!=null)rows.push({kind:"total",cells:[null,"Масса для подбора виброопор и рым-болтов",null,null,null,data.mass.loadKg,null,"С водой в коллекторах и запасом"]});
 return rows;
}
