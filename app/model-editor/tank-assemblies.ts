import models from "../../data/tank-models.json";
import channelModels from "../../data/tank-channel-models.json";
import { TANK_LAYOUT_REVISION, TANK_PUMP_GAP_MM, TANK_VALVE_20_ID, tankConnectionDn } from "../tank-connection";
import type { ProjectConfig, SettingsEntity, SpecEntity } from "../project-config";
import type { Assembly, Bounds, Component, Port, Vec3 } from "./model";
import { composeValvePose, relativePose } from "./valve-controls";
import { mountingRotation } from "./line-assembly";

type Volume = SettingsEntity["membraneTankVolume"];
export type TankMount = {
  version: 1; revision: string; parentId: string; portId: string; role: "valve" | "tank" | "hose";
  mode: "port" | "floor"; volume: Volume; specPosition: string; position: Vec3; rotation: Vec3; manual?: boolean; frameAnchor?: Vec3;
};
const vec = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(n => typeof n === "number" && Number.isFinite(n) && Math.abs(n) < 1e7);
const id = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 240;
export function parseTankMount(value: unknown): TankMount | undefined {
  if (!value || typeof value !== "object") return;
  const v=value as TankMount;
  if(v.version!==1||!id(v.revision)||!id(v.parentId)||!id(v.portId)||!id(v.specPosition)||![8,50,80,100].includes(v.volume)
    ||!["valve","tank","hose"].includes(v.role)||!["port","floor"].includes(v.mode)||!vec(v.position)||!vec(v.rotation))return;
  return {version:1,revision:v.revision,parentId:v.parentId,portId:v.portId,specPosition:v.specPosition,role:v.role,mode:v.mode,volume:v.volume,
    position:[...v.position],rotation:[...v.rotation],...(vec(v.frameAnchor)?{frameAnchor:[...v.frameAnchor] as Vec3}:{}),...(v.manual===true?{manual:true}:{})};
}
export function retainedTankMount(old: TankMount | undefined, next: TankMount): TankMount {
  if(old?.manual&&old.role===next.role&&old.volume===next.volume&&old.mode===next.mode&&["tank-dn20-valve-8l-v3","tank-dn20-body-only-v2","tank-end200-pump-gap200-v1"].includes(old.revision)){
    if(old.volume===8&&old.role==="tank"&&old.parentId!==next.parentId&&next.parentId==="tank-discharge-valve")
      return {...next,...relativePose(valveOutletPose(),old),manual:true};
    return {...next,position:old.position,rotation:old.rotation,manual:true};
  }
  return old?.manual&&old.revision===next.revision&&old.volume===next.volume&&old.mode===next.mode
    ? {...next,position:old.position,rotation:old.rotation,manual:true}:next;
}
const add=(a:Vec3,b:Vec3):Vec3=>a.map((v,i)=>v+b[i]) as Vec3;
const dot=(a:Vec3,b:Vec3)=>a.reduce((s,v,i)=>s+v*b[i],0);
const world=(c:Pick<Component,"position"|"rotation">,point:Vec3)=>composeValvePose(c,{position:point,rotation:[0,0,0]}).position;
function corners(c:Pick<Component,"position"|"rotation"|"bounds"|"parameters">):Vec3[]{
  const p=c.parameters,b=c.bounds??[-p.length/2,-p.width/2,-p.height/2,p.length/2,p.width/2,p.height/2];
  return [b[0],b[3]].flatMap(x=>[b[1],b[4]].flatMap(y=>[b[2],b[5]].map(z=>world(c,[x,y,z]))));
}
function portFrame(c:Component,p:Port){
  return composeValvePose(c,{position:p.point,rotation:mountingRotation([0,0,1],p.axis??[0,0,1],[1,0,0],[1,0,0])});
}
/** Exact 200 mm between projected CAD envelopes along the pump row. Pump
 * centers and tank centers are never used as a substitute for body clearance. */
export function floorTankAnchor(assembly:Assembly,pump:Component,tank:Component){
  const channel=assembly.components.find(c=>c.kind==="frame"&&c.channelFrame?.tank?.equipmentId===tank.equipmentId);
  if(channel&&tank.tankMount?.frameAnchor&&channelModels.rows.some(a=>a.sourceHash===tank.cadSource?.hash))
    return composeValvePose(channel,{position:tank.tankMount.frameAnchor,rotation:[-90,0,0]});
  const pumps=assembly.components.filter(c=>c.kind==="pump"),first=pumps[0]??pump;
  const delta:Vec3=[pump.position[0]-first.position[0],pump.position[1]-first.position[1],0],length=Math.hypot(...delta);
  const axis:Vec3=length>1e-6?delta.map(v=>v/length) as Vec3:[0,1,0];
  const volume=tank.tankMount!.volume as 50|80|100,rotation=models.assets[`tank${volume}`].rotation as Vec3;
  const native=corners({...tank,position:[0,0,0],rotation}),body=corners(pump);
  const calculatedFrame=assembly.components.find(c=>c.kind==="frame"&&c.meshUrl);
  if(calculatedFrame&&tank.tankMount?.frameAnchor){
    const anchor=world(calculatedFrame,tank.tankMount.frameAnchor);
    const position:Vec3=[anchor[0]-(Math.min(...native.map(p=>p[0]))+Math.max(...native.map(p=>p[0])))/2,anchor[1]-(Math.min(...native.map(p=>p[1]))+Math.max(...native.map(p=>p[1])))/2,anchor[2]-Math.min(...native.map(p=>p[2]))];
    return {position,rotation};
  }
  const center=body.reduce((s,p)=>add(s,p),[0,0,0] as Vec3).map(v=>v/8) as Vec3;
  const target=Math.max(...body.map(p=>dot(p,axis)))+TANK_PUMP_GAP_MM-Math.min(...native.map(p=>dot(p,axis)));
  const position=add(center,axis.map(v=>v*(target-dot(center,axis))) as Vec3);
  const frame=assembly.components.find(c=>c.kind==="frame");
  const floor=frame?Math.max(...corners(frame).map(p=>p[2])):Math.min(...body.map(p=>p[2]));
  position[2]=floor-Math.min(...native.map(p=>p[2]));
  return {position,rotation};
}
function fitAutomaticFrame(assembly:Assembly):Assembly{
  const tanks=assembly.components.filter(c=>c.tankMount?.role==="tank"&&c.tankMount.mode==="floor");
  if(!tanks.length)return assembly;
  return {...assembly,components:assembly.components.map(c=>{
    if(c.kind!=="frame"||c.locked||!c.autoPose||JSON.stringify(c.position)!==JSON.stringify(c.autoPose.position)
      ||JSON.stringify(c.rotation)!=="[0,0,0]"||c.autoPose.parametersKey!==JSON.stringify(c.parameters))return c;
    const points=[...corners(c),...tanks.flatMap(corners)];
    const lo=[0,1].map(i=>Math.min(...points.map(p=>p[i]))),hi=[0,1].map(i=>Math.max(...points.map(p=>p[i])));
    const position:Vec3=[(lo[0]+hi[0])/2,(lo[1]+hi[1])/2,c.position[2]],parameters={...c.parameters,length:hi[0]-lo[0],width:hi[1]-lo[1]};
    return {...c,position,parameters,autoPose:{position:[...position],rotation:[...c.rotation],parametersKey:JSON.stringify(parameters)},
      sourceNote:c.sourceNote.includes("Рама охватывает бак")?c.sourceNote:`${c.sourceNote} Рама охватывает бак с зазором 200 мм от последнего насоса; показан компоновочный контур. Несущая способность, отверстия и стоимость расширения требуют подтверждения.`};
  })};
}
function valveOutletPose(){
  const valve=models.assets.valve20,outlet=valve.ports.find(p=>p.id==="outlet")!;
  return composeValvePose({position:valve.position as Vec3,rotation:valve.rotation as Vec3},
    {position:outlet.point as Vec3,rotation:mountingRotation([0,0,1],outlet.axis as Vec3,[1,0,0],[1,0,0])});
}

const hasDirectTankValve=(mount:TankMount)=>mount.volume===8&&[TANK_LAYOUT_REVISION,"tank-dn20-valve-8l-v3"].includes(mount.revision);
export function followTankConnections(assembly:Assembly,editedId?:string):Assembly{
  const components=assembly.components.filter(c=>!c.tankMount||c.tankMount.role==="tank"||c.tankMount.role==="valve"&&hasDirectTankValve(c.tankMount)&&assembly.components.some(t=>t.tankMount?.role==="tank"&&t.tankMount.volume===8));
  const placed=new Map(components.map(c=>[c.id,c]));
  function place(c:Component):Component {
    let binding=c.tankMount;if(!binding)return c;
    if(binding.volume===8&&binding.parentId==="tank-discharge-valve"&&!placed.has(binding.parentId)){
      const collector=components.find(p=>p.id==="collector-discharge"),port=collector?.ports.find(p=>p.id==="instrument-tank-0");
      if(!collector||!port)return {...c,orphaned:true};
      const fresh={...binding,...composeValvePose(valveOutletPose(),{position:[0,0,-12],rotation:[0,0,0]}),parentId:collector.id,portId:port.id,revision:"tank-dn20-body-only-v2"};
      binding=binding.manual?{...fresh,...relativePose(portFrame(collector,port),c),manual:true}:fresh;
    }
    const parent=placed.get(binding.parentId);if(!parent||parent.orphaned)return {...c,orphaned:true};
    const port=parent.ports.find(p=>p.id===binding.portId);
    if(binding.mode==="port"&&!port)return {...c,orphaned:true};
    const pump=binding.mode==="floor"&&parent.line ? placed.get(parent.line.pumpId) : parent;
    if(!pump || binding.mode==="floor"&&parent.line&&(!port||port.dn!==25||port.occupiedBy!=="tank"))return {...c,orphaned:true};
    const anchor=binding.mode==="floor"?floorTankAnchor({...assembly,components},pump,c):portFrame(parent,port!);
    const updated=editedId===c.id?{...binding,...relativePose(anchor,c),manual:true}:binding;
    return {...c,...composeValvePose(anchor,updated),tankMount:updated,orphaned:false};
  }
  for(const role of ["valve","tank"])for(const c of components)if(c.tankMount?.role===role)placed.set(c.id,place(c));
  const next=[...placed.values()],lineJoints=assembly.lineJoints?.filter(j=>!j.id.startsWith("tank-joint-"));
  for(const c of next)if(lineJoints&&c.tankMount&&hasDirectTankValve(c.tankMount)&&!c.orphaned&&
      (c.tankMount.role==="valve"||c.tankMount.parentId==="tank-discharge-valve")){
    lineJoints.push({id:`tank-joint-${c.tankMount.role}`,a:{componentId:c.tankMount.parentId,portId:c.tankMount.portId},b:{componentId:c.id,portId:"inlet"},kind:"thread",overlap:c.tankMount.role==="valve"?10:12,provisional:true});
  }
  return fitAutomaticFrame({...assembly,components:next,...(lineJoints?{lineJoints}:{})});
}

export function addTankConnections(assembly:Assembly,project:ProjectConfig):Assembly{
  const settings=project.entities["station-settings"] as SettingsEntity,rows=(project.entities["station-spec"] as SpecEntity).items;
  const row=rows.find(r=>r.assemblyRole==="discharge:tank"&&r.hydraulicAssembly&&r.quantity===1);
  const base={...assembly,components:assembly.components.filter(c=>!c.tankMount),lineJoints:assembly.lineJoints?.filter(j=>!j.id.startsWith("tank-joint-"))};
  if(!settings.membraneTank||!row)return base;
  const volume=settings.membraneTankVolume,expected=({8:"мембранный-бак-001-r0004",50:"мембранный-бак-001-r0005",80:"мембранный-бак-001-r0006",100:"мембранный-бак-001-r0007"} as const)[volume];
  if(row.equipmentId!==expected)return base;
  const binding=(parentId:string,portId:string,mode:TankMount["mode"],position:Vec3,rotation:Vec3):TankMount=>({version:1,revision:TANK_LAYOUT_REVISION,parentId,portId,role:"tank",mode,volume,specPosition:row.position,position,rotation});
  const make=(name:string,bounds:Bounds,mount:TankMount,ports:Port[],sourceNote:string):Component=>({id:"tank-discharge",name,kind:"equipment",equipmentId:row.equipmentId,sourceKey:`equipment:${row.equipmentId}`,sourceNote,
    position:[0,0,0],rotation:[0,0,0],hidden:false,locked:false,opacity:1,bounds,ports,tankMount:mount,
    parameters:{length:bounds[3]-bounds[0],width:bounds[4]-bounds[1],height:bounds[5]-bounds[2],diameter:1,routeOffset:0}});
  if(volume===8){
    const collector=base.components.find(c=>c.id==="collector-discharge"),port=collector?.ports.find(p=>p.id==="instrument-tank-0");
    if(!collector||port?.dn!==tankConnectionDn()||port.occupiedBy!=="tank"||port.gender!=="male")return base;
    const d=models.tank8.diameterMm/2,bounds:Bounds=[-d,-d,0,d,d,models.tank8.heightMm];
    const selected=row.hydraulicAssembly?.parts.find(p=>p.assemblyRole==="tank-valve"&&p.equipmentId===TANK_VALVE_20_ID&&p.quantity===1);
    const valve=models.assets.valve20;
    if(selected){
      const c=make(selected.name,valve.bounds as Bounds,{...binding(collector.id,port.id,"port",valve.position as Vec3,valve.rotation as Vec3),role:"valve",specPosition:selected.position||row.position},structuredClone(valve.ports) as Port[],"Кран LD Pride DN20 G3/4 ВР–ВР. Исходная CAD-модель; глубины навинчивания предварительные.");
      base.components.push({...c,id:"tank-discharge-valve",equipmentId:selected.equipmentId,sourceKey:`equipment:${selected.equipmentId}`,meshUrl:valve.meshUrl,cadSource:{path:valve.source,hash:valve.sourceHash}});
    }
    const pose=composeValvePose(valveOutletPose(),{position:[0,0,-12],rotation:[0,0,0]});
    const mount=selected?binding("tank-discharge-valve","outlet","port",[0,0,-12],[0,0,0]):binding(collector.id,port.id,"port",pose.position,pose.rotation);
    base.components.push(make("Мембранный бак WAV 8 · на коллекторе",bounds,mount,
      [{id:"inlet",point:[0,0,0],axis:[0,0,-1],dn:20,connection:"threaded",thread:"G3/4",gender:"male",provisional:true}],`${models.tank8.source}. ${models.tank8.note}. ${selected?"Установлен на кране DN20.":"Для выбранной позиции крана нет подтверждённой модели."}`));
  }else{
    const required=rows.find(r=>r.section==="discharge"&&r.pumpPlacement==="last"&&r.insertionRequirement?.tankConnection);
    const circuit=required?.assemblyRole?.startsWith("primary-")?1:required?.assemblyRole?.startsWith("secondary-")?2:undefined;
    const last=base.components.filter(c=>c.kind==="pump"&&(!circuit||c.id.startsWith(`pump-${circuit}-`))).at(-1);if(!last)return base;
    const insertion=base.components.find(c=>c.line?.pumpId===last.id&&c.line.side==="discharge"&&c.ports.some(p=>p.id==="tank"&&p.dn===25&&p.occupiedBy==="tank"));
    const omitted=insertion ? "Бак подключается через кран и подводку к боковому сгону DN25 напорной вставки. Кран и подводка учтены в спецификации."
      : "Требуется подобрать напорную вставку с боковым сгоном DN25 для подключения бака.";
    const frameResult=(project.entities["station-spec"] as SpecEntity).frameCalculation,geometry=frameResult?.channel?.geometry;
    const channelAsset=geometry?.tank?.equipmentId===row.equipmentId?channelModels.rows.find(a=>a.volumeL===volume&&a.equipmentId===row.equipmentId):undefined;
    const asset=channelAsset??models.assets[`tank${volume}`],tank=make(`Мембранный бак WAV ${volume} · у последнего насоса`,asset.bounds as Bounds,
      binding(insertion?.id??last.id,insertion?"tank":"floor","floor",[0,0,0],[0,0,0]),structuredClone(asset.ports) as Port[],`Исходная CAD-сетка Wester без масштабирования. Зазор между габаритами последнего насоса и бака 200 мм; опорная плоскость — верх рамы. Отличия габаритов CAD от паспорта требуют проверки. ${omitted}`);
    if(channelAsset&&geometry?.tank){
      const hardware=frameResult?.channel?.hardwareGroups?.find(g=>g.owner==="tank")?.hardware;
      const lift=hardware?(hardware.supportLift??hardware.head):0;
      tank.tankMount={...tank.tankMount!,revision:geometry.revision,frameAnchor:[geometry.tank.y,geometry.heightMm+lift,-geometry.tank.x]};
      tank.sourceNote="Исходный STEP Wester; три отверстия совмещены с расчётной сеткой рамы. Одна ножка к насосам, две к торцу; отступы из правил гнутой рамы. "+omitted;
    }else if(frameResult?.variant&&frameResult.layout?.tank&&frameResult.variant.boundsMm){
      tank.tankMount={...tank.tankMount!,revision:frameResult.version,frameAnchor:[0,frameResult.variant.boundsMm[4],frameResult.variant.lengthMm/2-frameResult.layout.tank.x]};
      tank.sourceNote="Положение бака из расчёта рамы; зазор 40 мм проверен по исходным габаритам. CAD-привязка ножек требует проверки. "+omitted;
    }
    tank.meshUrl=asset.meshUrl;tank.cadSource={path:asset.source,hash:asset.sourceHash};base.components.push(tank);
  }
  base.components=base.components.filter(c=>!(c.id.startsWith(`spec-${row.position}-equipment:${row.equipmentId}-`)&&!c.tankMount));
  return followTankConnections(base);
}
