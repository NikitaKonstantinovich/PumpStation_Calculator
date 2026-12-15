import type { FrameWork } from "./project";
import { supportCount } from "./catalog";
import { frameSupportCandidates, supportFasteners, supportAssembly, pendingSupportParts } from "./supports";
import { chooseLoadHardware } from "./hardware";
import { requiredStationMass, stationMass } from "./mass";
import { positive, type Issue } from "./types";
import { channelGeometryStatus, hasSpecifiedAnchors } from "./channel-common";
import shapes from "../../data/fastener-shapes.json";

/** Same wet station mass and safety rules as the bent frame; no lifting eyes. */
export function loadChannelSupports(state:FrameWork):FrameWork{
 const r=state.result,channel=r.channel,g=channel?.geometry;
 if(!channel||!g||g.arrangement!=="vertical"&&hasSpecifiedAnchors(state.channelInputs))return state;
 const count=supportCount(g.lengthMm),holes=g.holes.filter(h=>h.owner==="foundation");
 const requested=state.channelInputs?.vibrationSupportId;
 const eligible=frameSupportCandidates(state.components).filter(s=>{
  if(requested&&s.id!==requested||holes.length!==count)return false;
  const shape=shapes.rows.find(d=>d.d===s.threadMm);
  if(!shape)return false;
  const radius=Math.max(shape.washerOuter/2,shape.flats/Math.sqrt(3));
  return holes.every((h,i)=>{
   const member=g.members.find(m=>m.axis==="x"&&(m.id==="front"||m.id==="rear")&&h.y>=m.cross&&h.y<=m.cross+g.profile.width);
   if(!member)return false;
   const offset=member.opening===1?h.y-member.cross:member.cross+g.profile.width-h.y;
   return h.x-radius>=member.start-.001&&h.x+radius<=member.end+.001
    &&offset-radius>=g.profile.web+g.profile.rootRadius-.001&&offset+radius<=g.profile.width-g.profile.toeRadius+.001
    &&holes.slice(i+1).every(other=>Math.hypot(h.x-other.x,h.y-other.y)>=2*radius-.001);
  });
 });
 const required=requiredStationMass(state.work.next);
 const chosen=chooseLoadHardware([...state.base,...r.parts],count,eligible,[],r.rules,(d,q)=>supportFasteners(d,q,state.components),required,r.mass?.waterKg??null);
 if(!chosen.support){
  const message=chosen.mass.loadKg===null?chosen.diagnostics[0]:requested?"Выбранная виброопора не подходит по нагрузке или месту крепления на швеллере":"Нет допустимой виброопоры по нагрузке и месту крепления на швеллере";
  const issue={code:"support-selection",message,blocking:true};
  r.issues.push(issue);channel.issues.push(issue);
  r.parts.push(...pendingSupportParts(count));
  r.mass=stationMass([...state.base,...r.parts],required,chosen.mass.waterKg);return state;
 }
 const support=chosen.support,hole=support.threadMm+(support.threadMm<=10?1:2);
 const shape=shapes.rows.find(s=>s.d===support.threadMm)!;
 for(const h of holes){h.diameterMm=hole;h.valid=true;h.clearanceMm=Math.max(shape.washerOuter/2,shape.flats/Math.sqrt(3));h.memberId=h.y<g.widthMm/2?"front":"rear";}
 const unresolved=(i:Issue)=>i.code!=="channel-anchors"&&!(i.code==="channel-hole"&&holes.some(h=>i.message.startsWith(h.id+":")));
 r.issues=r.issues.filter(unresolved);
 channel.issues=channel.issues.filter(unresolved);
 channel.geometryStatus=channelGeometryStatus(channel.issues,g.arrangement==="vertical");
 if(!channel.issues.some(i=>["channel-cabinet","channel-tank-mounting","channel-hole","channel-body","channel-upright"].includes(i.code))){
  channel.dataStatus=channel.issues.some(i=>i.code==="channel-spacing-conditional"||i.code==="channel-mounting-reference")?"conditional":"confirmed";
 }
 if(channel.stockMassKg!==null&&g.holes.every(h=>h.valid&&positive(h.diameterMm))){
  const drilled=channel.stockMassKg-g.holes.reduce((s,h)=>s+Math.PI*(h.diameterMm!/2)**2*g.profile.flange*7.85e-6,0);
  const body=r.parts.find(p=>p.role==="frame");
  if(body?.unitMassKg!=null){body.unitMassKg-=((channel.drilledMassKg??channel.stockMassKg) - drilled);body.source=body.source?.replace("Масса рассчитана до подтверждения всех отверстий.","Из массы металла вычтены подтверждённые отверстия, включая крепление виброопор.");}
  channel.drilledMassKg=drilled;
 }
 r.parts.push(...chosen.parts);
 r.mass=stationMass([...state.base,...r.parts],required,chosen.mass.waterKg);
 if(r.layout){
  r.layout.holes=g.holes;
  r.layout.issues=r.layout.issues.filter(unresolved);
  r.layout.supports=holes.map(h=>({id:h.id,kind:"support",x:h.x,y:h.y,equipmentId:support.id}));
 }
 r.vibrationSupports=supportAssembly(support,count,r.mass.loadKg!,chosen.parts,state.components);
 const load=r.mass.loadKg!/count;
 r.parts.find(p=>p.id==="frame/supports")!.source+=` Нагрузка с учётом воды и правил запаса ${r.mass.loadKg!.toFixed(3)} / ${count} = ${load.toFixed(3)} кг/опору; допускается ${support.capacityKg} кг. Два комплекта крепежа на каждую опору.`;
 return state;
}
