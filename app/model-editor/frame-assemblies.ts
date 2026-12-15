import { readPumpMountingCad } from "../frame-calculation/types";
import { bentFrameFootSeat } from "../frame-calculation/bent-foot-seats";
import { bentFrameTopHalfWidth } from "../frame-calculation/layout";
import { reviewedPumpFastenerPreview } from "../frame-calculation/reviewed-pump-fasteners";
import models from "../../data/frame-stand-models.json";
import fastenerPreviews from "../../data/pump-frame-fastener-previews.json";
import horizontalDrawingModels from "../../data/horizontal-pump-drawing-models.json";
import { CABINET_MOUNT_REVISION, bentCabinetProfileBoltLength, cabinetBodyForWidth, cabinetStandPair } from "../frame-calculation/cabinet-mountings";
import { readCabinetDimensions } from "../control-cabinet-dimensions";
import { smartCabinetBody } from "../smart-cabinet-mounting";
import { SMART_STAND_REVISION } from "../frame-calculation/smart-cabinet";
import { applySmartStandMount, smartStandAssets } from "./smart-stand-geometry";
import type { ProjectConfig, SpecEntity, SpecItem } from "../project-config";
import type { Assembly, Bounds, Component, Vec3 } from "./model";
import { frameBoltSeat, type FrameHardware } from "./frame-hardware";
import { composeValvePose, relativePose } from "./valve-controls";

const frameMountRevision=models.revision+"-shared-hardware-v2-"+CABINET_MOUNT_REVISION;
export const FRAME_STAND_REVISION=frameMountRevision+"-pump-grid-v1";
type PumpFastenerPreview={sourceHash:string;boltDiameterMm:number;clampHeightMm:number;pointsMm:Vec3[]};
const reviewedPreviews=fastenerPreviews as unknown as Readonly<Record<string,PumpFastenerPreview>>;
const drawingPreviews=horizontalDrawingModels.models as unknown as Readonly<Record<string,{
 profile:{sourceHash:string};fastenerPreview?:Omit<PumpFastenerPreview,"sourceHash">;
}>>;
export function pumpFrameFastenerPreview(equipmentId?:string){
 if(!equipmentId)return undefined;
 if(Object.hasOwn(reviewedPreviews,equipmentId))return reviewedPreviews[equipmentId];
 const drawing=Object.hasOwn(drawingPreviews,equipmentId)?drawingPreviews[equipmentId]:undefined;
 if(drawing?.fastenerPreview)return {...drawing.fastenerPreview,sourceHash:drawing.profile.sourceHash};
 return reviewedPumpFastenerPreview(equipmentId);
}
const roles=["stand-left","stand-right","cabinet","profile-upper","profile-lower","hardware","support"] as const;
export type FrameMount={version:1;parentId:string;role:typeof roles[number];revision:string;position:Vec3;rotation:Vec3;manual?:boolean};
const vec=(v:unknown):v is Vec3=>Array.isArray(v)&&v.length===3&&v.every(n=>typeof n==="number"&&Number.isFinite(n)&&Math.abs(n)<1e7);
export function parseFrameMount(value:unknown):FrameMount|undefined {
 if(!value||typeof value!=="object")return;
 const b=value as FrameMount;
 if(b.version!==1||typeof b.parentId!=="string"||!b.parentId||b.parentId.length>240||!roles.includes(b.role)||typeof b.revision!=="string"||b.revision.length>100||!vec(b.position)||!vec(b.rotation))return;
 return {version:1,parentId:b.parentId,role:b.role,revision:b.revision,position:[...b.position],rotation:[...b.rotation],...(b.manual?{manual:true}:{})};
}
export function retainedFrameMount(previous:Component,fresh:Component):FrameMount {
 const old=previous.frameMount,next=fresh.frameMount!;
 const samePart=previous.equipmentId===fresh.equipmentId&&!!previous.cadSource?.hash&&previous.cadSource.hash===fresh.cadSource?.hash;
 return old?.manual&&old.parentId===next.parentId&&old.role===next.role&&(old.revision===next.revision||samePart)?{...old,revision:next.revision}:next;
}
export function followFrameMounts(assembly:Assembly,editedId?:string):Assembly {
 const byId=new Map(assembly.components.map(c=>[c.id,c])),resolved=new Map<string,Component>(),visiting=new Set<string>();
 const resolve=(c:Component):Component=>{
  if(resolved.has(c.id))return resolved.get(c.id)!;
  if(!c.frameMount)return c;
  if(visiting.has(c.id))return {...c,orphaned:true};
  visiting.add(c.id);
  const original=byId.get(c.frameMount.parentId),parent=original?resolve(original):undefined;
  const binding=parent&&editedId===c.id?{...c.frameMount,...relativePose(parent,c),manual:true}:c.frameMount;
  const next=parent&&!parent.orphaned?{...c,...composeValvePose(parent,binding),frameMount:binding,orphaned:false}:{...c,orphaned:true};
  visiting.delete(c.id);resolved.set(c.id,next);return next;
 };
 return {...assembly,components:assembly.components.map(resolve)};
}
const plus=(a:Vec3,b:number[]):Vec3=>a.map((v,i)=>v+b[i]) as Vec3;
const minus=(a:Vec3,b:number[]):Vec3=>a.map((v,i)=>v-b[i]) as Vec3;
const dimensions=(b:Bounds)=>({length:b[3]-b[0],width:b[4]-b[1],height:b[5]-b[2],diameter:0,routeOffset:0});
export const legacyFrameStand=(c:Component)=>!c.frameMount&&c.id.startsWith("spec-")&&Object.values(models.assets).some(a=>a.componentId===c.equipmentId);

/** All frame attachments share the calculated mounting rows and selected BOM.
 * Native models retain their own axes, mounting holes and full-size geometry. */
export function addFrameStands(assembly:Assembly,project:ProjectConfig,turnCabinet:boolean):Assembly {
 const spec=project.entities["station-spec"] as SpecEntity,calculation=spec.frameCalculation;
 const frame=assembly.components.find(c=>c.id==="frame"&&c.kind==="frame"&&c.meshUrl),layout=calculation?.layout;
 if(!frame?.bounds||!calculation?.variant||!layout?.lengthMm||!Array.isArray(layout.holes)||!Array.isArray(layout.stands)||!Array.isArray(calculation.parts))return assembly;
 const top=frame.bounds[4],length=layout.lengthMm,sheet=calculation.variant.thicknessMm;
 const [firstStand,secondStand]=layout.stands;
 // Turn the cabinet and its mounts around the midpoint of the two base rows.
 // The symmetric drilling stays under the feet of the swapped stands.
 const cabinetTurn=turnCabinet&&firstStand&&secondStand?{
  position:[firstStand.y+secondStand.y,0,length-firstStand.x-secondStand.x] as Vec3,
  rotation:[0,180,0] as Vec3,
 }:undefined;
 const children:Component[]=[],row=(role:string)=>spec.items.find(r=>r.assemblyRole===`frame/${role}`);
 function component(id:string,name:string,role:FrameMount["role"],parent:Component,position:Vec3,rotation:Vec3,bounds:Bounds,source?:SpecItem):Component {
  const pose=parent===frame&&cabinetTurn?composeValvePose(cabinetTurn,{position,rotation}):{position,rotation};
  const frameMount:FrameMount={version:1,parentId:parent.id,role,revision:frameMountRevision+(layout!.smartStands?"-"+SMART_STAND_REVISION:""),...pose};
  const c:Component={id,name,kind:"equipment",sourceKey:id,equipmentId:source?.equipmentId,...composeValvePose(parent,frameMount),hidden:false,locked:false,opacity:1,frameMount,bounds,parameters:dimensions(bounds),ports:[],sourceNote:"Монтаж по расчёту рамы."};
  children.push(c);return c;
 }
 function hardware(id:string,name:string,parent:Component,position:Vec3,rotation:Vec3,data:Omit<FrameHardware,"version"|"centers">,centers:Vec3[]=[[0,0,0]]){
  const seat=frameBoltSeat(data),max=seat+10,min=Math.min(-data.sheet-data.tail,seat-data.length),r=Math.max(data.headDiameter,data.washerOuterMm??0)/2;
  const bounds:Bounds=[min,Math.min(...centers.map(p=>p[1]))-r,Math.min(...centers.map(p=>p[2]))-r,max,Math.max(...centers.map(p=>p[1]))+r,Math.max(...centers.map(p=>p[2]))+r];
  const c=component(id,name,"hardware",parent,position,rotation,bounds);
  const circuit=parent.kind==="pump"?/^pump-(\d+)-/.exec(parent.id)?.[1]:undefined;
  const ref=(key:string)=>{const p=calculation!.parts.find(p=>p.id===`frame/${key}`);return p?{id:p.componentId,name:p.name}:undefined;};
  const parts=Object.fromEntries(Object.entries({bolt:ref(circuit?`pump-${circuit}-bolts`:`bolt-m${data.diameter}-${data.length}`),
   washer:data.washer?ref(`washer-m${data.diameter}`):undefined,rivet:ref(circuit?`pump-${circuit}-rivets`:`rivet-m${data.diameter}`)}).filter((entry):entry is [string,{id:string|undefined;name:string}]=>!!entry[1]));
  c.frameHardware={version:1,...data,centers,parts:data.parts??parts};
  c.sourceNote=data.joint==="through"?"Сквозной болт с гайкой и двумя шайбами по выбранной комплектации."
   :"Болт, шайба (если предусмотрена) и гайка-заклёпка по выбранной комплектации. Резьба показана номинальным цилиндром; деформация заклёпки условная.";
  return c;
 }
 const standard={diameter:8,length:25,clamp:3,sheet,washer:2,hole:11,head:1.5,headDiameter:16,tail:11};
 const partByOwner = new Map(layout.pumps.flatMap(placement=>{
  if (!placement.cad) return [];
  const [, circuit, index] = placement.id.split("-");
  const pump = assembly.components.find(c=>c.id===`pump-${circuit}-${placement.equipmentId}-${index}`&&c.kind==="pump");
  const ports = pump?.ports.filter(p=>p.id.startsWith("frame-foot-"));
  const cad = readPumpMountingCad(placement.cad);
  return [[placement.id, !!cad && !!ports && pump?.cadSource?.hash===cad.sourceHash && ports.length===cad.pointsMm.length]] as const;
 }));
 const flatHalf=bentFrameTopHalfWidth(calculation.variant.widthMm,sheet),foot=bentFrameFootSeat(calculation.variant);
 const outsideSheet=(h:Pick<typeof layout.holes[number],"x"|"y"|"face"|"diameterMm">)=>{
  const radius=(h.diameterMm??0)/2;
  if(h.face==="foot")return !foot||Math.abs(h.y)-radius<foot.inner||Math.abs(h.y)+radius>foot.outer||h.x<radius||h.x+radius>length;
  return Math.abs(h.y)+radius>flatHalf||h.x<radius||h.x+radius>length;
 };
 const incompatibleOwners=new Set(layout.holes.filter(h=>partByOwner.has(h.owner)&&outsideSheet(h)).map(h=>h.owner));
 const pointFor = (h:typeof layout.holes[number]):Vec3 => [h.y,h.face==="foot"&&foot?foot.top:top,length/2-h.x];
 // Axes of the calculated mounting grid are also available before a rivet nut is selected.
 frame.ports = layout.holes.flatMap(h=>partByOwner.get(h.owner)?[
  {id:h.id,point:pointFor(h),axis:[0,1,0] as Vec3}
 ]:[]);
 frame.frameDrilling={version:1,top,thickness:sheet,holes:layout.holes.flatMap(h=>{
  const circuit=/^pump-(\d+)-/.exec(h.owner)?.[1];
  if(partByOwner.get(h.owner)===false||incompatibleOwners.has(h.owner))return [];
  if(circuit&&!calculation.parts.find(p=>p.id===`frame/pump-${circuit}-bolts`)?.fastening)return [];
  if(outsideSheet(h))return [];
  return h.diameterMm?[{id:h.id,owner:h.owner,point:pointFor(h),diameter:h.diameterMm}]:[];
 })};
 frame.sourceNote="Каталожная гнутая рама со сквозными монтажными отверстиями по расчёту. Диаметры под гайки-заклёпки отличаются от отверстий в лапах. "+calculation.issues.map(i=>i.message).join("; ");
 if([...partByOwner.values()].some(ok=>!ok))frame.sourceNote+=" Есть насос без совпадающей CAD-модели. Его отверстия в раме требуют пересчёта.";
 for(const placement of layout.pumps){
  const circuit=/^pump-(\d+)-/.exec(placement.id)?.[1],index=placement.id.split("-").at(-1);
  const pump=assembly.components.find(c=>c.kind==="pump"&&c.id.startsWith(`pump-${circuit}-`)&&c.id.endsWith(`-${index}`));
  const f=calculation.parts.find(p=>p.id===`frame/pump-${circuit}-bolts`)?.fastening;
  if(!pump)continue;
  const grid=layout.holes.filter(h=>h.owner===placement.id);
  const drawingDatum=placement.datumFromInletMm!==undefined&&placement.equipmentId===pump.equipmentId;
  if(!f){
   if(drawingDatum&&grid.every(h=>h.diameterMm===null&&!outsideSheet(h)))frame.ports.push(...grid.map(h=>({
    id:h.id,point:pointFor(h),axis:[0,1,0] as Vec3,provisional:true,
    source:"Монтажная ось по размерному листу насоса. Размеры крепежа требуют подтверждения.",
   })));
   continue;
  }
  let points=frame.frameDrilling.holes.filter(h=>h.owner===placement.id).map(h=>h.point);
  let previewSource:string|undefined;
  const id=`frame-hardware-${placement.id}`,name=`Крепление насоса · ${pump.name}`;
  if(!points.length){
   if(!grid.length||grid.some(h=>h.diameterMm!==null)||placement.equipmentId!==pump.equipmentId)continue;
   const preview=pumpFrameFastenerPreview(placement.equipmentId);
   if(preview&&pump.cadSource?.hash===preview.sourceHash){
    if(f.diameter!==preview.boltDiameterMm||f.clamp!==preview.clampHeightMm||grid.length!==preview.pointsMm.length)continue;
    const pads=preview.pointsMm.map(position=>relativePose(frame,composeValvePose(pump,{position,rotation:[0,0,0]})).position);
    // The nominal rivet seat is on the sheet. Small STEP protrusions below an
    // ECH foot move the displayed pad by up to 0.8 mm from that seat.
    const padHeight=top+(f.supportLift??f.head);
    if(pads.some(([x,y,z])=>Math.abs(y-padHeight)>1||outsideSheet({x:length/2-z,y:x,diameterMm:f.headDiameter})))continue;
    points=pads.map(([x,,z])=>[x,top,z]);
    previewSource="по пазам STEP";
   }else{
    if(!drawingDatum||placement.cad||grid.some(h=>outsideSheet({...h,diameterMm:f.headDiameter})))continue;
    points=grid.map(pointFor);
    previewSource="по монтажной сетке размерного листа";
   }
  }
  const pose=relativePose(pump,composeValvePose(frame,{position:points[0],rotation:[0,0,90]}));
  const centers=points.map(p=>[0,-(p[0]-points[0][0]),p[2]-points[0][2]] as Vec3);
  const group=hardware(id,previewSource?name+" (компоновка)":name,pump,pose.position,pose.rotation,
   {...f,sheet,washer:0,...(previewSource?{previewOnly:true}:{})},centers);
  if(previewSource)group.sourceNote=`Крепёж показан ${previewSource}. Привязка сверления рамы требует подтверждения.`;
 }
 const cabinetRow=spec.items.find(r=>r.option==="controlCabinet"&&r.quantity>0);
 if(layout.stands.length===2&&(layout.smartStands||Math.abs(calculation.rules.standPitchMm-350)<.001)){
  const tall=row("stand-left")?.equipmentId===models.assets.left1800.componentId;
  const smart=layout.smartStands,plan=layout.cabinetMount;
  const width=tall?800:600,planned=readCabinetDimensions(cabinetRow?.cabinetDimensions)??plan?.cabinetSize;
  const body=cabinetBodyForWidth(planned?.widthMm??width,planned?.heightMm,planned?.depthMm);
  const asset=smart?(plan&&planned?smartCabinetBody(planned.widthMm,planned.heightMm,planned.depthMm):undefined):body.native;
  const pair=smart?[smartStandAssets.left,smartStandAssets.right]:cabinetStandPair(width,body.heightMm);
  const centerZ=length/2-(layout.stands[0].x+layout.stands[1].x)/2;
  const placed:Component[]=[],mounts:Vec3[][]=[],localMounts:Vec3[][]=[];
  for(const [index,side] of (["left","right"] as const).entries()){
   const role=`stand-${side}` as const,asset=pair[index],source=row(role);
   if(!source||source.quantity!==1||source.equipmentId!==asset.componentId)continue;
   const anchor:Vec3=[layout.stands[index].y,top+standard.head,length/2-layout.stands[index].x];
   const position=minus(anchor,asset.mountingCenter);
   const c=component(`frame-${role}`,source.name,role,frame,position,[0,0,0],asset.bounds as Bounds,source);
   if(!smart)c.frameColor=frame.frameColor;
   c.meshUrl=asset.meshUrl;c.cadSource={path:asset.source,hash:asset.sourceHash};
   c.ports=[...asset.mountingPoints.map((p,i)=>({id:`base-${i}`,point:p as Vec3,axis:[0,-1,0] as Vec3,provisional:false})),...asset.cabinetPoints.map((p,i)=>({id:`cabinet-${i}`,point:p as Vec3,axis:[-1,0,0] as Vec3,provisional:false}))];
   c.sourceNote=`Стойка ${asset.heightMm} мм из выбранного STEP без масштабирования. Основание опирается на головки гаек-заклёпок высотой 1,5 мм.`;
   const points=smart?applySmartStandMount(c,smartStandAssets[side],side,plan,column=>centerZ-column-position[2]):asset.cabinetPoints as Vec3[];
   placed.push(c);mounts.push(points.map(p=>plus(position,p)));localMounts.push(points);
   if(c.frameDrilling)c.sourceNote+=" Дополнительные сквозные отверстия по схеме выбранного корпуса.";
   const base=asset.mountingPoints[0] as Vec3;
   hardware(`frame-hardware-${role}`,`Крепление ${source.name}`,c,[base[0],base[1]-standard.head,base[2]],[0,0,90],standard,asset.mountingPoints.map(p=>[0,-(p[0]-base[0]),p[2]-base[2]] as Vec3));
  }
  if(placed.length===2&&cabinetRow){
   const cabinetZ=plan?centerZ-(plan.cabinetColumnsMm[0]+plan.cabinetColumnsMm[1])/2:(mounts[0][0][2]+mounts[1][0][2])/2;
   const centerY=plan?top+standard.head+plan.cabinetCenterHeightMm:(mounts[0][0][1]+mounts[0][1][1])/2;
   const profiles=plan?plan.mode==="profiles":!smart&&layout.profiles;
   const mountingBolt=profiles?plan?.standFastening:plan?.cabinetFastening;
   const standFace=mounts[0][0][0],head=mountingBolt?.supportLift??mountingBolt?.head??standard.head;
   const cabinetFace=standFace-head-(profiles?20:0);
   const bounds=smart&&!asset&&planned?[-planned.widthMm/2,-planned.heightMm/2,0,planned.widthMm/2,planned.heightMm/2,planned.depthMm??body.depthMm]:body.bounds;
   const cab=component("frame-cabinet",cabinetRow.name,"cabinet",frame,[cabinetFace,centerY,cabinetZ],[0,-90,0],(asset?.bounds??bounds) as Bounds,cabinetRow);
   const label=`Корпус ШУ ${body.heightMm}×${body.widthMm} мм (В×Ш).`;
   if(asset){
    cab.meshUrl=asset.meshUrl;cab.cadSource={path:asset.source,hash:asset.sourceHash};
    cab.ports=asset.mountingPoints.map((p,i)=>({id:`mount-${i}`,point:p as Vec3,axis:[0,0,-1] as Vec3,provisional:false}));
    cab.sourceNote=label+" Геометрия по CAD корпуса.";
   }else{
    cab.sourceKey="cabinet-envelope";cab.opacity=.55;
    cab.sourceNote=label+" Габаритное представление корпуса."+(planned?.depthMm?" Глубина по каталогу ШУ.":" Глубина по типовому корпусу.")+" Для крепления к стойкам требуется монтажная схема.";
   }
   const mountingPoints=plan?.cabinetPointsMm??asset?.mountingPoints;
   if(!asset&&plan)cab.ports=plan.cabinetPointsMm.map((p,i)=>({id:`mount-${i}`,point:p as Vec3,axis:[0,0,-1],provisional:false}));
   if(mountingPoints && profiles){
    const profileLength=plan?.profileLengthMm??width,start=(plan?centerZ:cabinetZ)-profileLength/2,source=row("profile");
    for(const [i,role] of (["profile-lower","profile-upper"] as const).entries()){
     const y=mounts[0][i][1],profile=component(`frame-${role}`,`${source?.name??"С-профиль"} · ${i?"верхний":"нижний"}`,role,frame,[standFace-head,y,start],[0,0,180],[0,-20,0,20,20,profileLength],source);
     const cabZ=plan?plan.cabinetColumnsMm.map(x=>centerZ-x):mountingPoints.filter(p=>p[1]===mountingPoints[0][1]).map(p=>cabinetZ+p[0]);
     const rivetBore=plan?.profileRivetBoreMm;
     profile.frameProfile={version:1,length:profileLength,holes:[...mounts.map(p=>p[i][2]),...(rivetBore?[]:cabZ)].map(z=>z-start),
      ...(rivetBore?{roundHoles:cabZ.map(z=>({centerMm:z-start,diameterMm:rivetBore}))}:{})};
     profile.sourceNote=rivetBore?"С-профиль 20×40×2. Круглые отверстия Ø9 мм в перемычках для крепления корпуса ШУ.":"С-профиль 20×40×2 по сечению CAD L600; длина по ШУ. Перфорация дополнена под фактические оси крепления стоек и шкафа.";
     if(!smart||plan?.standFastening)for(let side=0;side<2;side++){
      const stand=placed[side],p=localMounts[side][i];
      hardware(`frame-hardware-${role}-${side}`,"Крепление профиля к стойке",stand,p,[0,0,180],plan?.standFastening??{...standard,sheet:3,clamp:2});
     }
     const stack=asset?.mountingStackMm??1;
     if(!smart||plan?.cabinetFastening)hardware(`frame-hardware-cabinet-${i}`,"Крепление ШУ к профилю",profile,[2,0,0],[0,0,0],plan?.cabinetFastening??{...standard,length:bentCabinetProfileBoltLength(stack),sheet:2,clamp:16.5+stack},cabZ.map(z=>[0,0,z-start] as Vec3));
    }
   }else if((!smart&&asset)||plan?.cabinetFastening){
    for(let side=0;side<2;side++){
     const stand=placed[side],points=localMounts[side];
     hardware(`frame-hardware-cabinet-${side}`,"Крепление ШУ к стойке",stand,points[0],[0,0,180],plan?.cabinetFastening??{...standard,sheet:3,clamp:asset?.mountingStackMm??1},points.map(p=>[0,-(p[1]-points[0][1]),p[2]-points[0][2]] as Vec3));
    }
   }
  }
 }
 const components=assembly.components.filter(c=>!c.frameMount&&!legacyFrameStand(c)&&!children.some(n=>n.equipmentId&&n.equipmentId===c.equipmentId&&c.id.startsWith("spec-")));
 return followFrameMounts({...assembly,components:[...components,...children]});
}
