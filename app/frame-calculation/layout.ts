import { FRAME_LENGTHS } from "./catalog";
import { frameBaseValues } from "../frame-base-values";
import { bentFrameFootSeat } from "./bent-foot-seats";
import type { FrameVariant } from "./types";
import { positive, STAND_HALF_LENGTH_MM, type Bounds, type Hole, type Layout, type PumpInput, type Rules, type TankInput, type Placement } from "./types";
import { smartCabinetMount, smartStandPitch, SMART_STAND_BASE_PITCH, SMART_STAND_MIN_SPAN } from "./smart-cabinet";
import type { CabinetDimensions } from "../control-cabinet-dimensions";
const moveBounds=(b:Bounds,x:number,y=0):Bounds=>({minX:b.minX+x,maxX:b.maxX+x,minY:b.minY+y,maxY:b.maxY+y});
const translated=(holes:Hole[],id:string,x:number,y=0):Hole[]=>holes.map((h,i)=>({...h,id:`${id}/hole-${i}`,owner:id,x:h.x+x,y:h.y+y}));
const distance=(a:Hole,b:Hole)=>Math.hypot(a.x-b.x,a.y-b.y);
export const bentFrameTopHalfWidth=(widthMm:number,thicknessMm:number)=>widthMm/2-thicknessMm-2;
export function bentPumpDepth(p: PumpInput, rules: Rules): number {
  if (p.centerOnFrame && p.mounting?.holes.length) {
    const ys=p.mounting.holes.map(h=>h.y);
    return -(Math.min(...ys)+Math.max(...ys))/2;
  }
  return p.type==="vertical_multistage"?-frameBaseValues(rules.channel).verticalPumpSuctionOffsetMm:0;
}
export function holesOverlap(a:Hole,b:Hole,webMm=3){return (a.face??"top")===(b.face??"top")&&distance(a,b)<(a.clearanceMm??a.diameterMm??0)/2+(b.clearanceMm??b.diameterMm??0)/2+webMm;}
function standFits(x:number,l:Layout,r:Rules,offset=0):boolean {
 const holes=l.holes.filter(h=>h.owner.startsWith("pump-"));
 return holes.every(h=>Math.abs(x-h.x-offset)+1e-6>=r.minStandGap)
  &&[...l.pumps,...(l.tank?[l.tank]:[])].every(p=>!p.bounds||x+STAND_HALF_LENGTH_MM<=p.bounds.minX+offset+1e-6||x-STAND_HALF_LENGTH_MM>=p.bounds.maxX+offset-1e-6);
}
function secondStandFits(x:number,l:Layout,r:Rules,betweenSecondAndThird:boolean,offset=0):boolean {
 if(!standFits(x,l,r,offset))return false;
 if(betweenSecondAndThird){
  const second=l.pumps[1].bounds!,third=l.pumps[2].bounds!;
  return x-STAND_HALF_LENGTH_MM>=second.maxX+offset-1e-6&&x+STAND_HALF_LENGTH_MM<=third.minX+offset+1e-6;
 }
 const holes=l.holes.filter(h=>h.owner.startsWith("pump-"));
 const after=l.pumps.filter(p=>x>Math.max(...holes.filter(h=>h.owner===p.id).map(h=>h.x+offset))).length;
 return after>=1&&after<=2;
}
function secondStand(l:Layout,r:Rules,target:number,betweenSecondAndThird:boolean):number|undefined {
 const holes=l.holes.filter(h=>h.owner.startsWith("pump-")),bodies=[...l.pumps,...(l.tank?[l.tank]:[])].flatMap(p=>p.bounds?[p.bounds]:[]);
 const candidates=[target,...holes.flatMap(h=>[h.x-r.minStandGap,h.x+r.minStandGap]),...bodies.flatMap(b=>[b.minX-STAND_HALF_LENGTH_MM,b.maxX+STAND_HALF_LENGTH_MM])]
  .filter(x=>x>r.firstStandX+2*STAND_HALF_LENGTH_MM&&x<=target).sort((a,b)=>b-a);
 return candidates.find(x=>secondStandFits(x,l,r,betweenSecondAndThird));
}
function shiftStation(l:Layout,offset:number){
 for(const p of [...l.pumps,...(l.tank?[l.tank]:[])]){p.x+=offset;if(p.bounds)p.bounds=moveBounds(p.bounds,offset);}
 l.holes=l.holes.map(h=>({...h,x:h.x+offset}));l.stationOffsetMm=offset;
}
export function layoutFrame(pumps:PumpInput[],cabinetWidth:number|null,tank:TankInput|null,r:Rules,cabinetSeparate=false,smart?:CabinetDimensions):Layout {
 const result:Layout={lengthMm:null,pumps:[],stands:[],standDistanceMm:null,profiles:false,holes:[],issues:[]};
 const fail=(code:string,message:string)=>result.issues.push({code,message,blocking:true});
 if(!pumps.length){fail("pumps","Не выбраны насосы для рамы");return result;}
 for(const p of pumps){
  if(!Number.isInteger(p.count)||p.count<1||p.count>20)fail("pump-count",`${p.name}: некорректное количество`);
  if(!p.mounting||!p.mounting.holes.length||!p.mounting.source)fail("mounting",`${p.name}: нужны подтверждённые монтажные отверстия и габариты`);
  if(p.count>1&&!positive(p.spacingMm))fail("spacing",`${p.name}: отсутствует межосевое расстояние`);
 }
 if(result.issues.length)return result;
 for(const p of pumps)if(!p.mounting!.verified)fail("mounting-unverified",`${p.name}: компоновка предварительная — привязка монтажной сетки и корпуса не подтверждена`);
 for(const p of pumps){
  const m=p.mounting!;
  if(m.layoutNote||m.drillingRequiresReview)
   fail("mounting-reference",`${p.name}: ${m.layoutNote??"Перед сверлением требуется подтвердить привязку монтажной сетки."}`);
 }
 let previous:Placement|undefined,previousStep=0;
 for(const p of pumps)for(let i=0;i<p.count;i++){
  const m=p.mounting!,id=`pump-${p.circuit}-${i}`;
  const x=previous?previous.x+Math.max(previousStep,p.spacingMm??0):r.firstStandX+r.firstPumpGap-Math.min(...m.holes.map(h=>h.x));
  const y=bentPumpDepth(p,r);
  const placed:Placement={id,kind:"pump",x,y,bounds:moveBounds(m.bounds,x,y),...(m.cad?{cad:m.cad,equipmentId:p.id}:{}),
   ...(m.datumFromInletMm!==undefined?{datumFromInletMm:m.datumFromInletMm,equipmentId:p.id}:{}),
   ...(m.foundationPlate?{foundationPlate:m.foundationPlate,equipmentId:p.id}:{})};
  if(previous?.bounds&&placed.bounds!.minX<previous.bounds.maxX)fail("pump-collision",`Пересечение насосов ${previous.id} и ${id}; проверьте межосевой шаг`);
  const holes=translated(m.holes,id,x,y);
  if(holes.some(h=>Math.abs(h.y)+(h.diameterMm??0)/2>=r.widthMm/2))fail("pump-width",`${p.name}: крепёж выходит за основание 410 мм`);
  result.pumps.push(placed);result.holes.push(...holes);previous=placed;previousStep=p.spacingMm??0;
 }
 let needed=Math.max(...result.pumps.map(p=>p.bounds!.maxX))+r.endMarginMm;
 if(tank&&[50,80,100].includes(tank.volumeL)){
  const m=tank.mounting;
  if(!m?.verified||m.holes.length!==3){fail("tank-mounting","Нужны три подтверждённых отверстия и габариты бака");return result;}
  if(m.holes.some(h=>Math.abs(h.y)+(h.diameterMm??0)/2>=r.widthMm/2)){
   fail("tank-width","Крепёж бака выходит за основание 410 мм; нужна отдельная площадка или другая рама");return result;
  }
  const min=Math.min(...m.holes.map(h=>h.x)),max=Math.max(...m.holes.map(h=>h.x));
  if(m.holes.filter(h=>Math.abs(h.x-max)<0.1).length!==2){fail("tank-orientation","Две ножки бака должны быть обращены к концу рамы");return result;}
  const pumpEnd=Math.max(...result.holes.map(h=>h.x));
  let x=pumpEnd+r.tankFootGapMm-min;
  const lastBody=Math.max(...result.pumps.map(p=>p.bounds!.maxX));
  x+=Math.max(0,Math.ceil((lastBody+r.tankBodyGapMm-(x+m.bounds.minX))/r.tankStepMm))*r.tankStepMm;
  result.tank={id:"tank",kind:"tank",x,y:0,bounds:moveBounds(m.bounds,x)};
  result.holes.push(...translated(m.holes,"tank",x));
  needed=Math.max(needed,x+max+50,x+m.bounds.maxX+r.endMarginMm);
 }
 if(cabinetSeparate){
  const bodies=[...result.pumps.map(p=>p.bounds!),...(result.tank?.bounds?[result.tank.bounds]:[])];
  const min=Math.min(...bodies.map(b=>b.minX)),max=Math.max(...bodies.map(b=>b.maxX));
  result.lengthMm=FRAME_LENGTHS.find(length=>length>=Math.max(needed,max-min+2*r.endMarginMm))??null;
  if(!result.lengthMm){fail("frame-length","Требуется другой тип рамы: компоновка длиннее 2000 мм");return result;}
  shiftStation(result,(result.lengthMm-min-max)/2);result.stationAlignment="centered";
  return result;
 }
 if(smart)result.smartStands=true;
 if(!smart&&cabinetWidth!==600&&cabinetWidth!==800){fail("cabinet-width","Подтвердите ширину шкафа: поддерживаются 600 и 800 мм");return result;}
 // Native 1800 mm stands offset each cabinet hole by 4 mm from its base row.
 // A 758 mm cabinet pitch therefore requires 766 mm between the base rows.
 const optimal=smart?smartStandPitch(smart,"bent"):cabinetWidth===800?766:560,target=r.firstStandX+optimal;
 const betweenSecondAndThird=pumps[0].type==="horizontal_multistage"&&result.pumps.length>=3;
 // Choose the blank for the station first. Cabinet mounting then uses its
 // spare length; it must not silently select a larger frame to fit the cabinet.
 const bodies=[...result.pumps.map(p=>p.bounds!),...(result.tank?.bounds?[result.tank.bounds]:[])];
 const min=Math.min(...bodies.map(b=>b.minX)),max=Math.max(...bodies.map(b=>b.maxX));
 const stationNeeded=needed;
 needed=Math.max(needed,max-min+2*r.endMarginMm,smart?r.firstStandX+SMART_STAND_MIN_SPAN+STAND_HALF_LENGTH_MM:0);
 result.lengthMm=FRAME_LENGTHS.find(length=>length>=needed)??null;
 if(!result.lengthMm){fail("frame-length","Требуется другой тип рамы: компоновка длиннее 2000 мм");return result;}
 const available=result.lengthMm-stationNeeded;
 const minOffset=betweenSecondAndThird?r.endMarginMm-min:Math.max(0,-min);
 const mountRows=result.holes.filter(h=>h.owner.startsWith("pump-"));
 // Feasibility changes only at body edges or mounting clearances. Evaluate
 // those exact boundaries rather than scanning mm by mm on each graph update.
 const offsets=[minOffset,0,available,...[r.firstStandX,target].flatMap(x=>[
  ...bodies.flatMap(b=>[x+STAND_HALF_LENGTH_MM-b.minX,x-STAND_HALF_LENGTH_MM-b.maxX]),
  ...mountRows.flatMap(h=>[x-h.x-r.minStandGap,x-h.x+r.minStandGap])])]
  .filter(d=>d>=minOffset&&d<=available+1e-6).sort((a,b)=>Math.abs(a)-Math.abs(b)||b-a);
 const offset=target+STAND_HALF_LENGTH_MM<=result.lengthMm
  ?offsets.find(d=>standFits(r.firstStandX,result,r,d)&&secondStandFits(target,result,r,betweenSecondAndThird,d)):undefined;
 let stand2:number|undefined;
 if(offset!==undefined){shiftStation(result,offset);stand2=target;result.stationAlignment="cabinet";}
 else {
  // Center the complete pump/tank envelope, keeping every inter-part distance.
  shiftStation(result,(result.lengthMm-min-max)/2);result.stationAlignment="centered";
  if(smart) {
   const end=result.lengthMm-STAND_HALF_LENGTH_MM;
   const candidates=[target,end,...result.pumps.flatMap(p=>[p.bounds!.minX-STAND_HALF_LENGTH_MM,p.bounds!.maxX+STAND_HALF_LENGTH_MM]),
    ...result.holes.flatMap(h=>[h.x-r.minStandGap,h.x+r.minStandGap]),...(result.tank?.bounds?[result.tank.bounds.minX-STAND_HALF_LENGTH_MM,result.tank.bounds.maxX+STAND_HALF_LENGTH_MM]:[])];
   stand2=candidates.filter(x=>x>=r.firstStandX+SMART_STAND_MIN_SPAN&&x<=end&&secondStandFits(x,result,r,betweenSecondAndThird)).sort((a,b)=>Math.abs(a-target)-Math.abs(b-target))[0];
  } else stand2=secondStand(result,r,Math.min(target,result.lengthMm-STAND_HALF_LENGTH_MM),betweenSecondAndThird);
 }
 if(betweenSecondAndThird&&stand2===undefined){fail("stand-placement",`На выбранной раме вторую стойку ШУ не удаётся разместить между вторым и третьим насосами при опорной лапе ${STAND_HALF_LENGTH_MM*2} мм, зазоре между осями креплений ≥${r.minStandGap} мм и шаге стоек до ${optimal} мм.`);return result;}
 if(r.firstStandX<STAND_HALF_LENGTH_MM||!standFits(r.firstStandX,result,r)||stand2===undefined){fail("stand-placement",`На выбранной раме нет места для стоек с опорной лапой ${STAND_HALF_LENGTH_MM*2} мм и зазором между осями креплений ≥${r.minStandGap} мм. Насосная установка центрирована; требуется согласовать размещение шкафа.`);return result;}
 if(!smart&&Math.abs(r.standPitchMm-350)>.001){fail("stand-pitch","Поперечный шаг выбранных стоек 1500 мм составляет 350 мм; монтажные отверстия рамы не совпадают с CAD стоек.");return result;}
 result.standDistanceMm=stand2-r.firstStandX;result.profiles=Math.abs(result.standDistanceMm-optimal)>0.1;
 if(smart){result.cabinetMount=smartCabinetMount(smart,result.standDistanceMm,"bent");result.profiles=result.cabinetMount?.mode==="profiles";}
 result.stands=[r.firstStandX,stand2].map((x,i)=>({id:`stand-${i+1}`,kind:"stand",x,y:0}));
 const basePitch=smart?SMART_STAND_BASE_PITCH:r.standPitchMm;
 for(const s of result.stands)for(const y of [-basePitch/2,basePitch/2])result.holes.push({id:`${s.id}/${y}`,owner:s.id,x:s.x,y,diameterMm:9});
 return result;
}
/** Four corner regions, moved inwards only; no hard-coded overlap with the first stand. */
export function eyeletHoles(layout:Layout,r:Rules,diameterMm:number,baseDiameterMm:number):Hole[]|null {
 if(!layout.lengthMm||!positive(diameterMm)||!positive(baseDiameterMm))return null;
 const found:Hole[]=[];
 for(const end of [0,1])for(const side of [-1,1]){
  let selected:Hole|undefined;
  for(let offset=r.eyeletMarginMm;offset<layout.lengthMm/2;offset+=10){
   const h:Hole={id:`eyelet-${end}-${side}`,owner:"eyelets",x:end?layout.lengthMm-offset:offset,y:side*(r.widthMm/2-r.eyeletMarginMm),diameterMm,clearanceMm:baseDiameterMm};
   if(Math.abs(h.y)+baseDiameterMm/2>r.widthMm/2||h.x<baseDiameterMm/2||layout.lengthMm-h.x<baseDiameterMm/2)continue;
   if([...layout.holes,...found].every(other=>!holesOverlap(h,other))&&!layout.pumps.some(p=>p.bounds&&h.x+baseDiameterMm/2>p.bounds.minX&&h.x-baseDiameterMm/2<p.bounds.maxX&&h.y+baseDiameterMm/2>p.bounds.minY&&h.y-baseDiameterMm/2<p.bounds.maxY)){selected=h;break;}
  }
  if(!selected)return null;found.push(selected);
 }
 return found;
}
export function supportHoles(layout:Layout,count:number,diameterMm:number,variant:FrameVariant):Hole[]|null {
 if(!layout.lengthMm||!Number.isInteger(count)||count<4||count%2||count>1000||!positive(diameterMm))return null;
 const seat=bentFrameFootSeat(variant);
 if(!seat||seat.outer-seat.inner<diameterMm)return null;
 const found:Hole[]=[],rows=count/2;
 for(let i=0;i<rows;i++)for(const side of [-1,1]){
  const target=30+i*(layout.lengthMm-60)/(rows-1);
  let selected:Hole|undefined;
  for(const delta of [0,10,-10,20,-20,30,-30,40,-40,50,-50]){
   const h:Hole={id:`support-${i}-${side}`,owner:"supports",x:target+delta,y:side*seat.center,diameterMm,clearanceMm:diameterMm*2.5,face:"foot"};
   if(h.x<30||h.x>layout.lengthMm-30)continue;
   if([...layout.holes,...found].every(other=>!holesOverlap(h,other))){selected=h;break;}
  }
  if(!selected)return null;found.push(selected);
 }
 return found;
}
