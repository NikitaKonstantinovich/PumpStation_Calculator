import type { FrameWork } from "./project";
import { supportCount } from "./catalog";
import { frameSupportCandidates, supportFasteners, supportAssembly, pendingSupportParts } from "./supports";
import { chooseLoadHardware } from "./hardware";
import { requiredStationMass, stationMass } from "./mass";
import { positive } from "./types";
import shapes from "../../data/fastener-shapes.json";

/** Same wet station mass and safety rules as the bent frame; no lifting eyes. */
export function loadVerticalChannelSupports(state:FrameWork):FrameWork{
 const r=state.result,g=r.channel?.geometry;
 if(!g||g.arrangement!=="vertical")return state;
 const count=supportCount(g.lengthMm),holes=g.holes.filter(h=>h.owner==="foundation");
 const eligible=frameSupportCandidates(state.components).filter(s=>{
  const shape=shapes.rows.find(d=>d.d===s.threadMm);
  if(!shape)return false;
  const radius=Math.max(shape.washerOuter/2,shape.flats/Math.sqrt(3));
  return holes.every(h=>{
   const member=g.members.find(m=>m.axis==="x"&&(m.id==="front"||m.id==="rear")&&h.y>=m.cross&&h.y<=m.cross+g.profile.width);
   if(!member)return false;
   const offset=member.opening===1?h.y-member.cross:member.cross+g.profile.width-h.y;
   return offset-radius>=g.profile.web+g.profile.rootRadius-.001&&offset+radius<=g.profile.width-g.profile.toeRadius+.001;
  });
 });
 const chosen=chooseLoadHardware([...state.base,...r.parts],count,eligible,[],r.rules,(d,q)=>supportFasteners(d,q,state.components),requiredStationMass(state.work.next),r.mass?.waterKg??null);
 if(!chosen.support){
  r.issues.push({code:"support-selection",message:chosen.diagnostics.find(m=>/виброопор|масса станции/.test(m))??"Нет допустимой виброопоры по нагрузке и ширине полки швеллера",blocking:true});
  r.parts.push(...pendingSupportParts(count));
  r.mass=stationMass([...state.base,...r.parts],requiredStationMass(state.work.next),r.mass?.waterKg??null);return state;
 }
 const support=chosen.support,hole=support.threadMm+(support.threadMm<=10?1:2);
 for(const h of holes){h.diameterMm=hole;h.valid=true;h.clearanceMm=shapes.rows.find(s=>s.d===support.threadMm)!.washerOuter/2;h.memberId=h.y<g.widthMm/2?"front":"rear";}
 r.issues=r.issues.filter(i=>i.code!=="channel-anchors"&&!(i.code==="channel-hole"&&holes.some(h=>i.message.startsWith(h.id+":"))));
 r.channel!.issues=r.channel!.issues.filter(i=>i.code!=="channel-anchors"&&!(i.code==="channel-hole"&&holes.some(h=>i.message.startsWith(h.id+":"))));
 r.channel!.geometryStatus=r.channel!.issues.some(i=>i.blocking&&i.code!=="channel-spacing-conditional")?"incomplete":"ready";
 if(!r.channel!.issues.some(i=>["channel-cabinet","channel-tank-mounting","channel-hole"].includes(i.code)))r.channel!.dataStatus=g.spacings.some(s=>s.status==="conditional")?"conditional":"confirmed";
 if(g.holes.every(h=>h.valid&&positive(h.diameterMm))){
  const drilled=r.channel!.stockMassKg!-g.holes.reduce((s,h)=>s+Math.PI*(h.diameterMm!/2)**2*g.profile.flange*7.85e-6,0);
  const body=r.parts.find(p=>p.role==="frame");
  if(body?.unitMassKg!=null){body.unitMassKg-=((r.channel!.drilledMassKg??r.channel!.stockMassKg!) - drilled);body.source=body.source?.replace("Масса рассчитана до подтверждения всех отверстий.","Из массы металла вычтены подтверждённые отверстия, включая крепление виброопор.");}
  r.channel!.drilledMassKg=drilled;
 }
 r.parts.push(...chosen.parts);
 r.mass=stationMass([...state.base,...r.parts],requiredStationMass(state.work.next),chosen.mass.waterKg);
 if(r.layout)r.layout.supports=holes.map(h=>({id:h.id,kind:"support",x:h.x,y:h.y,equipmentId:support.id}));
 r.vibrationSupports=supportAssembly(support,count,r.mass.loadKg!,chosen.parts,state.components);
 const load=r.mass.loadKg!/count;
 r.parts.find(p=>p.id==="frame/supports")!.source+=` Нагрузка с учётом воды и правил запаса ${r.mass.loadKg!.toFixed(3)} / ${count} = ${load.toFixed(3)} кг/опору; допускается ${support.capacityKg} кг. Два комплекта крепежа на каждую опору.`;
 return state;
}
