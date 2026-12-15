import { positive, nonnegative, type Part, type Support, type Eyelet, type Rules, type MassRole } from "./types";
import { stationMass } from "./mass";
import { validSupportCount } from "./catalog";
export function cabinetProfile(lengthMm:number):Part {
 return {id:"frame/profile",role:"profile",name:`Профиль С-образный 40×40×20, L=${lengthMm} мм`,lengthMm,quantity:2,unit:"шт.",
  unitMassKg:null,unitPriceRub:null,specified:true,source:"Цена за штуку не зависит от длины профиля."};
}
export function standHardware(profiles:boolean,cabinetWidth:number,bodyMountKnown=true,profileBoltLength=35):Part[] {
 const make=(id:string,name:string,quantity:number):Part=>({id:`frame/${id}`,role:id,name,quantity,unitMassKg:null,unitPriceRub:null,specified:true,source:"Задано правилом комплектации рамы"});
 const suffix=cabinetWidth===800?" 1800 мм":"";
 if(!bodyMountKnown)return [
  make("stand-left","Стойка шкафа управления левая"+suffix,1),make("stand-right","Стойка шкафа управления правая"+suffix,1),
  make("bolt-m8-25","Болт М8×25",4),make("washer-m8","Шайба М8",4),make("rivet-m8","Гайка-заклёпка М8",4),
  {id:"frame/cabinet-body-mount",role:"cabinet-body-mount",name:"Крепление корпуса ШУ к стойкам — уточнить",quantity:1,unitMassKg:null,unitPriceRub:null},
 ];
 return [make("stand-left","Стойка шкафа управления левая"+suffix,1),make("stand-right","Стойка шкафа управления правая"+suffix,1),make("bolt-m8-25","Болт М8×25",8),make("washer-m8","Шайба М8",profiles?12:8),make("rivet-m8","Гайка-заклёпка М8",profiles?12:8),...(profiles?[make("bolt-m8-"+profileBoltLength,"Болт М8×"+profileBoltLength,4),cabinetProfile(cabinetWidth)]:[])];
}
/** Enumerate complete pairs: their own weight can change feasibility. Never iterate stale outputs. */
export function chooseLoadHardware(base:Part[],count:number,supports:Support[],eyes:Eyelet[],r:Rules,fasteners:(diameter:number,quantity:number,kind:"support"|"eyelet")=>Part[],required:readonly MassRole[]=[],waterKg:number|null=0) {
 const diagnostics:string[]=[];
 const initial=stationMass(base,required,waterKg);
 if(initial.loadKg===null)return {support:null,eyelet:null,mass:initial,parts:[] as Part[],liftingApproved:false,diagnostics:["Не определена расчётная масса станции"+(initial.requiredMissing.length?": "+initial.requiredMissing.join(", "):"")]};
 if(!validSupportCount(count))return {support:null,eyelet:null,mass:initial,parts:[] as Part[],liftingApproved:false,diagnostics:["Не определено количество опор"]};
 const eligible=supports.filter(s=>s.verified&&s.mounting==="two-studs"&&positive(s.capacityKg)&&nonnegative(s.massKg));
 const lifting=positive(r.liftingEffectiveLegs)&&r.liftingEffectiveLegs<=4;
 const eyecandidates=lifting?eyes.filter(e=>e.verified&&positive(e.capacity45Kg)&&nonnegative(e.massKg)):[];
 const combinations=[];
 for(const support of eligible)for(const eyelet of [...eyecandidates,null]){
  const parts:Part[]=[{id:"frame/supports",role:"supports",name:support.name,quantity:count,unitMassKg:support.massKg,unitPriceRub:support.priceRub,componentId:support.id,source:support.source,specified:true},...fasteners(support.threadMm,count*2,"support")];
  if(eyelet)parts.push({id:"frame/eyelets",role:"eyelets",name:eyelet.name,quantity:4,unitMassKg:eyelet.massKg,unitPriceRub:eyelet.priceRub,componentId:eyelet.id,source:eyelet.source},...fasteners(eyelet.threadMm,4,"eyelet"));
  const mass=stationMass([...base,...parts],required,waterKg);
  if(mass.loadKg===null||mass.loadKg/count>support.capacityKg!+1e-9)continue;
  if(eyelet&&mass.loadKg/r.liftingEffectiveLegs!>eyelet.capacity45Kg+1e-9)continue;
  const price=parts.every(p=>nonnegative(p.unitPriceRub))?parts.reduce((s,p)=>s+p.quantity*p.unitPriceRub!,0):null;
  combinations.push({support,eyelet,mass,parts,price,liftingApproved:!!eyelet&&r.liftingAttachmentVerified});
 }
 combinations.sort((a,b)=>Number(!!b.eyelet)-Number(!!a.eyelet)||(a.price??Infinity)-(b.price??Infinity)||a.support.capacityKg!-b.support.capacityKg!||a.support.id.localeCompare(b.support.id));
 if(!lifting)diagnostics.push("Не подтверждены схема подъёма и число несущих ветвей; деление массы на четыре не применяется");
 if(!r.liftingAttachmentVerified)diagnostics.push("Крепление рым-болтов к листу требует подтверждения; подъём не разрешён расчётом");
 const selected=combinations[0];
 if(!selected)diagnostics.push("Нет подтверждённых виброопор по расчётной массе с запасом");
 if(lifting&&!selected?.eyelet)diagnostics.push("Нет подтверждённых рым-болтов по расчётной массе с запасом");
 return selected?{...selected,diagnostics}:{support:null,eyelet:null,mass:initial,parts:[] as Part[],liftingApproved:false,diagnostics};
}
