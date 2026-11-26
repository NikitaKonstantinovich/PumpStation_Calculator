import dimensions from "../../data/smart-cabinet-fasteners.json";
import frameFasteners from "../../data/frame-fasteners-import.json";
import standardStands from "../../data/frame-stand-models.json";
import type { ComponentItem } from "../component-database-types";
import { channelRivetData, pricedCabinetBolting, selectChannelBolting, selectChannelRivet } from "./channel-rivets";
import { sameSmartFastener, withSmartFastenerPrices } from "./smart-cabinet-prices";
import { componentField, componentMass, componentPrice } from "./components";
import { standHardware } from "./hardware";
import { smartStandPair, type SmartCabinetMount } from "./smart-cabinet";
import type { Part } from "./types";

const itemName = (item:ComponentItem)=>String(componentField(item,"Наименование")??componentField(item,"Название")??item.family);
const m6Rivet = frameFasteners.items.find(i=>i.id==="frame-hardware-rivkle-23301060055")!;
const profileRivetId="frame-hardware-rivkle-23301060030";

export function smartStandPart(role:string,componentId:string,items:ComponentItem[]): Part {
  const asset = smartStandPair.find(s=>s.componentId===componentId)!;
  const left = asset.componentId===smartStandPair[0].componentId;
  const item = items.find(i=>i.id===componentId);
  const standardStand = left ? standardStands.assets.left : standardStands.assets.right;
  const priceItem = items.find(i=>i.id===standardStand.componentId);
  return {id:`frame/${role}`, role, name:`Стойка под ШУ SMART ${left?"левая PSs2l":"правая PSs2r"} 1500×250 WDs, оцинкованная`,
    quantity:1,unit:"шт.",componentId,unitPriceRub:componentPrice(priceItem),unitMassKg:componentMass(item)??3.2,specified:true,
    source:`Чертёж «Стойка ${left?"левая":"правая"} 1500х250 WDs», лист 1: материал «Оцинк.», масса 3,20 кг. ${asset.source}`};
}

/** The purchased catalogue owns prices. Reference records only fill missing dimensions. */
export function smartCabinetJoints(mount:SmartCabinetMount,items:ComponentItem[]) {
  const supplements = dimensions.filter(ref=>!items.some(i=>sameSmartFastener(i,ref)));
  const source:ComponentItem[]=[...items,...supplements];
  if (!source.some(i=>i.id===m6Rivet.id)) source.push({...m6Rivet,prices:[]});
  const catalog=withSmartFastenerPrices(source);
  const clamp=mount.clampMm??NaN,profiles=mount.mode==="profiles";
  const rivetId=profiles?profileRivetId:m6Rivet.id;
  // The 18 mm cavity already clears the installed head; the cabinet bears
  // on the profile lips. Direct mounting bears on the head at the post.
  const sheet=profiles?2:3,stack=profiles?18+clamp:clamp;
  const sizes=catalog.flatMap(i=>{const r=channelRivetData(i);return r?.threadMm===6?[{i,r}]:[];});
  const usable=new Set(sizes.filter(({r})=>sheet>=r.gripMinMm&&sheet<=r.gripMaxMm&&r.holeDiameterMm===9&&
    r.headDiameterMm<=(mount.cabinetRivetHeadMaxMm??13)&&(!profiles||r.headThicknessMm<=18)).map(({i})=>i.id));
  const reason=mount.profileThroughOnly?"Круглая посадка Ø9 пересекает перфорацию профиля во всех допустимых положениях шкафа":
    sizes.length&&!usable.size?`Среди подтверждённых гаек-заклёпок М6 нет подходящей к посадке Ø9 мм в стенке ${sheet} мм с опорой под буртик Ø${mount.cabinetRivetHeadMaxMm??13} мм`:undefined;
  const unverified=profiles&&!mount.profileRivetBoreMm&&!mount.profileThroughOnly;
  let issue:string|undefined;
  let cabinet:ReturnType<typeof selectChannelRivet>|ReturnType<typeof selectChannelBolting>=null;
  if(unverified)issue="Пересчитайте положение шкафа и круглых отверстий для гаек-заклёпок по актуальной геометрии";
  else if(reason){
    if(!mount.cabinetThroughAccess)issue=reason+". Для обычной гайки не подтверждены место под шайбу и доступ инструмента с обратной стороны";
    else {
      const fallback=pricedCabinetBolting(catalog,6,stack,sheet,{washerOuterMm:18,holeMm:mount.profileThroughOnly?11:9});
      cabinet=fallback.kit;
      if(cabinet)cabinet.source=reason+". "+cabinet.source;
      else issue=reason+". "+fallback.issue;
    }
  }else{
    const select=(primary:boolean)=>selectChannelRivet(catalog.filter(i=>!componentField(i,"FRAME_RIVET")||usable.has(i.id)&&(!primary||i.id===rivetId)),6,stack,sheet,
      profiles?{diameterMm:20,depthMm:18}:undefined,undefined,{flats:10,washerOuter:12});
    cabinet=select(true)??select(false);
    if(!cabinet)issue="Для крепления ШУ не подтверждена комплектная посадка гайки-заклёпки М6 с подходящими болтом и шайбой";
  }
  const stand=profiles?selectChannelBolting(catalog,8,2,3,{holeMm:mount.newHoles.length?9:11.5}):null;
  mount.cabinetFastening=cabinet?.hardware;
  if(issue)mount.cabinetFasteningIssue=issue;else delete mount.cabinetFasteningIssue;
  mount.standFastening=stand?.hardware;
  return {cabinet,stand};
}

export function smartBentCabinetParts(mount:SmartCabinetMount|undefined,items:ComponentItem[]):Part[] {
  const parts=smartStandPair.map((s,i)=>smartStandPart(i?"stand-right":"stand-left",s.componentId,items));
  const base=standHardware(false,600,false).filter(p=>!p.role.startsWith("stand-"));
  parts.push(...base.filter(p=>p.role!=="cabinet-body-mount"||!mount));
  if (!mount) return parts;
  const joints=smartCabinetJoints(mount,items);
  if (mount.profileLengthMm) parts.push(standHardware(true,mount.profileLengthMm).find(p=>p.role==="profile")!);
  const kits=mount.mode==="profiles"?[joints.cabinet,joints.stand]:[joints.cabinet];
  for (const [index,kit] of kits.entries()) {
    if (!kit) {
      parts.push({id:`frame/smart-cabinet-fasteners-${index}`,role:"cabinet-fasteners",name:(!index&&mount.cabinetFasteningIssue)||"Крепление "+(index?"профиля к стойкам":"корпуса ШУ SMART")+" — уточнить крепёж",quantity:1,unit:"компл.",unitMassKg:null,unitPriceRub:null,specified:false});
      continue;
    }
    const members="rivet" in kit?[[kit.bolt,4],[kit.rivet,4],[kit.washer,4]] as const:
      [[kit.bolt,4],[kit.nut,4],[kit.washer,8]] as const;
    for (const [item,quantity] of members) parts.push({id:`frame/hardware/${item.id}`,role:"frame-fastener",componentId:item.id,
      name:itemName(item),quantity,unit:"шт.",unitMassKg:componentMass(item),unitPriceRub:componentPrice(item),specified:true,source:[kit.source,componentField(item,"Источник цены")].filter(Boolean).join("; ")});
  }
  return parts;
}
