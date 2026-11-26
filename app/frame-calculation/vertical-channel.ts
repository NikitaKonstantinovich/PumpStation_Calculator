import { coreFrameConstructionForPumpMass } from "../frame-selection";
import { CHANNEL_PROFILES } from "./channel-profiles";
import { channelBounds, channelMounting, channelCabinet, memberBounds, resolveChannelRules } from "./channel-common";
import { channelFastenerRadius } from "./channel-fasteners";
import { supportRows } from "./catalog";
import { DEFAULT_FRAME_RULES, positive, type Bounds, type Placement } from "./types";
import type { ChannelInputs, ChannelPump, ChannelRules, ChannelResult, ChannelGeometry, ChannelHole, ChannelMember, ChannelPumpMount } from "./channel-types";
import { fitVerticalCabinet } from "./vertical-channel-cabinet";
import { SMART_STAND_MIN_SPAN } from "./smart-cabinet";
import { cabinetMountPoint } from "./cabinet-pose";
import { verticalFramePump } from "../pump-orientation";

export const VERTICAL_CHANNEL_REVISION = "vertical-channel-frame-v5";
export { verticalFramePump };
export const VERTICAL_FRAME_MIN_WIDTH_MM = 500;
export const roundVerticalFrameWidth = (value: number) => Math.ceil((value - 1e-8) / 50) * 50;
const MIN_TERMINAL_GAP = 90;
const MIN_CABINET_MOTOR_GAP = 100;
const EPS = .001;
const mm = (value: number) => Number(value.toFixed(6));
type Range = [number, number];
type Cross = { id: string; label: string; start: number; opening: 1 | -1 };
type Row = { placement: Placement; body: Bounds; motor: Bounds; holes: ChannelHole[]; columns: number[]; centerY?: number };
const unique = (values: number[]) => [...new Set(values.map(value => Math.round(value * 1000) / 1000))].sort((a,b) => a-b);
const move = (b: Bounds, x: number, y: number): Bounds => ({minX:b.minX+x,maxX:b.maxX+x,minY:b.minY+y,maxY:b.maxY+y});
const overlaps = (a: Bounds, b: Bounds) => a.minX<b.maxX-EPS && b.minX<a.maxX-EPS && a.minY<b.maxY-EPS && b.minY<a.maxY-EPS;
const midpoint = ([a,b]: Range) => (a+b)/2;
const clamp = (value: number, [low,high]: Range) => Math.max(low,Math.min(high,value));
const intersects = ([low,high]: Range) => low <= high + 1e-8;
const intersection = (a: Range, b: Range): Range => [Math.max(a[0],b[0]),Math.min(a[1],b[1])];
const seatClearance = (hole: {diameterMm: number|null; clearanceMm?: number}, bolt?: number|null) =>
  Math.max((hole.diameterMm ?? 0)/2, hole.clearanceMm ?? 0, channelFastenerRadius(bolt ?? undefined) ?? 0);

function standPositions(first: Range, second: Range, pitch: number): Range {
  const direct = intersection(first,[second[0]-pitch,second[1]-pitch]);
  if (intersects(direct)) {
    const start = clamp((midpoint(first)+midpoint(second)-pitch)/2,direct);
    return [start,start+pitch];
  }
  return first[1]+pitch<second[0] ? [first[1],second[0]] : [first[0],second[1]];
}

/** Row direction X and flow direction Y. The same member and hole coordinates feed the drawing, 3D and BOM. */
export function calculateVerticalChannelFrame(pumps: ChannelPump[], inputs: ChannelInputs = {}, saved: Partial<ChannelRules> = {}): ChannelResult {
  const rules = resolveChannelRules(saved);
  const result: ChannelResult = {geometry:null,profile:null,issues:[],geometryStatus:"incomplete",dataStatus:"confirmed",strengthStatus:"not-checked",fastenersStatus:"incomplete",stockLengthMm:0,stockMassKg:null,drilledMassKg:null,massNote:"Теоретическая масса заготовок рамы."};
  const issue = (code: string, message: string, blocking = true) => result.issues.push({code:"channel-"+code,message,blocking});
  if (!pumps.length || pumps.some(p => !positive(p.massKg))) {
    issue("mass","Нет массы каждого учитываемого насоса");
    result.dataStatus = "missing";
    return result;
  }
  const prepared = pumps.map(p => ({...p,mounting:inputs.pumpMountings?.[p.id] ?? p.mounting}));
  const cabinetData = !inputs.cabinetSeparate && channelCabinet(inputs.cabinet) ? inputs.cabinet : null;
  const tankInput = inputs.tank && inputs.tank.volumeL >= 50 ? inputs.tank : null;
  const tankMount = tankInput && channelMounting(tankInput.mounting) ? tankInput.mounting : null;
  const construction = coreFrameConstructionForPumpMass(Math.max(100,...pumps.map(p => p.massKg!)))!;
  const originalProfile = CHANNEL_PROFILES[construction.code];
  const maximumSeat = Math.max(0,...prepared.flatMap(p => {
    const mounting=p.mounting?.mounting;
    return channelMounting(mounting)?mounting.holes.map(h=>seatClearance(h,mounting.boltDiameterMm)):[];
  }),
    ...[cabinetData?.mounting,tankMount].flatMap(m => m?.holes.map(h => seatClearance(h,m.boltDiameterMm)) ?? []));
  const profile = Object.values(CHANNEL_PROFILES).find(p => p.height >= originalProfile.height &&
    p.width-p.toeRadius-p.web-p.rootRadius >= 2*maximumSeat-EPS);
  result.profile = {...(profile ?? originalProfile)};
  if (!profile) {
    issue("washer-width","Шайбы и гайки не помещаются на полке доступных швеллеров.");
    return result;
  }
  if (profile !== originalProfile) issue("washer-width", "Выбран швеллер "+profile.name+" с полкой под сквозной крепёж.",false);
  for (const p of prepared) {
    if (!verticalFramePump(p) || !Number.isInteger(p.count) || p.count<1 || p.count>32)
      issue("scope",p.name+": некорректное исполнение или количество насосов");
    if (!p.mounting?.verified || !channelMounting(p.mounting.mounting) || !channelBounds(p.mounting.bodyBounds) || !Number.isFinite(p.mounting.axisX)) {
      issue("mounting",p.name+": нет подтверждённой монтажной сетки и габаритов");
      continue;
    }
    const rows = unique(p.mounting.mounting.holes.map(h => h.y));
    if (rows.length !== 2)
      issue("mounting-grid",p.name+": нужна сетка креплений с двумя рядами со стороны всасывания и напора");
  }
  if (result.issues.some(i => i.blocking)) {
    result.dataStatus = "missing";
    return result;
  }

  const {width:b,height,web,rootRadius,toeRadius} = profile;
  const flat = (web+rootRadius+b-toeRadius)/2;
  // Extreme crossmembers face outwards, so measure their seats from the open edge.
  const outerFlat = b-flat;
  const outerSeat = (radius: number): Range => [toeRadius+radius,b-web-rootRadius-radius];
  const rows: Row[] = [];
  const spacings: ChannelGeometry["spacings"] = [];
  let axis = 0;
  let motorApproximate = false;
  for (const p of prepared) for (let index=0; index<p.count; index++) {
    if (rows.length) {
      const spacing = inputs.spacings?.[rows.length-1] ?? (index>0 ? p.spacing : null);
      if (!spacing || !positive(spacing.mm) || !spacing.source || !["confirmed","conditional"].includes(spacing.status)) {
        issue("spacing",p.name+": нет актуального межосевого расстояния");
        return result;
      }
      axis += spacing.mm;
      spacings.push(structuredClone(spacing));
      if (spacing.status === "conditional") {
        issue("spacing-conditional",spacing.source,false);
        result.dataStatus = "conditional";
      }
    }
    const data = p.mounting as ChannelPumpMount;
    const m = data.mounting;
    const id = "pump-"+p.circuit+"-"+index;
    const x = axis-data.axisX;
    const suction = Math.min(...m.holes.map(h => h.y));
    const y = b-flat-suction;
    const holes = m.holes.map((h,j): ChannelHole => ({...h,id:id+"-hole-"+j,owner:id,x:x+h.x,y:y+h.y,face:"top",valid:false,
      clearanceMm:seatClearance(h,m.boltDiameterMm)}));
    const centerY = p.centerOnFrame ? (Math.min(...holes.map(h=>h.y))+Math.max(...holes.map(h=>h.y)))/2 : undefined;
    const columns = unique(holes.filter(h => centerY!==undefined || h.y>b-flat+EPS).map(h => h.x));
    const motor = channelBounds(data.motorBounds) ? data.motorBounds : null;
    motorApproximate ||= motor===null;
    rows.push({placement:{id,kind:"pump",equipmentId:p.id,x,y,axisXMm:axis,bounds:move(m.bounds,x,y),
      ...(m.cad?{cad:structuredClone(m.cad)}:{}),...(m.foundationPlate?{foundationPlate:m.foundationPlate}:{}),
      ...(m.datumFromInletMm!==undefined?{datumFromInletMm:m.datumFromInletMm}:{})},
    body:move(data.bodyBounds!,x,y),motor:move(motor??data.bodyBounds!,x,y),holes,columns,centerY});
  }

  const first = rows[0], last = rows.at(-1)!;
  const firstColumn = first.columns[0], lastColumn = last.columns.at(-1)!;
  const columnSeat = (row: Row, column: number) => outerSeat(Math.max(...row.holes.filter(h => Math.abs(h.x-column)<EPS && (row.centerY!==undefined || h.y>b-flat+EPS)).map(h => h.clearanceMm!)));
  const frontSeat = columnSeat(first,firstColumn);
  const backSeat = columnSeat(last,lastColumn);
  // The suction-side bolts must clear the open end of the longitudinal rail.
  const minSuctionX = Math.min(...first.holes.filter(h => h.y<=b-flat+EPS).map(h => h.x-h.clearanceMm!));
  if(first.centerY===undefined) frontSeat[0] = Math.max(frontSeat[0],firstColumn-minSuctionX);
  const minTrailing = Math.max(...last.holes.filter(h => h.y<=b-flat+EPS).map(h => h.x+h.clearanceMm!))-lastColumn;
  if(last.centerY===undefined) backSeat[0] = Math.max(backSeat[0],minTrailing);
  const tankColumns = tankMount ? unique(tankMount.holes.map(h => h.x)) : [];
  const acceptedTank = tankInput && tankMount && tankColumns.length===2 && tankMount.holes.length===3 &&
    tankMount.holes.filter(h => Math.abs(h.x-tankColumns[1])<EPS).length===2 ? tankMount : null;
  if (tankInput && !acceptedTank) {
    issue("tank-mounting","Для бака нужны подтверждённые крепления: одна ножка к насосу, две к торцу рамы.");
    result.dataStatus = "missing";
  }

  const standColumns = cabinetData ? unique(cabinetData.mounting.holes.map(h => h.x)) : [];
  const standRows = cabinetData ? unique(cabinetData.mounting.holes.map(h => h.y)) : [];
  const usableCabinet = cabinetData && standColumns.length===2 && standRows.length===2 ? cabinetData : null;
  const singleSupport = rows.length===1 && first.columns.length===1;
  const terminalForStand = !!usableCabinet && !acceptedTank && (rows.length===2 || singleSupport || usableCabinet.smartStands && rows.length===1);
  const endsAtPump = !acceptedTank && !terminalForStand;
  const singlePumpEnd = singleSupport && endsAtPump;
  if (!singlePumpEnd && !intersects(frontSeat)) {
    issue("first-corner","Крепления первого насоса выходят за торец продольного швеллера.");
    return result;
  }
  let firstSeat = clamp(outerFlat,frontSeat);
  let lastEdge = 0;
  if (endsAtPump) {
    if (!intersects(backSeat)) {
      issue("last-corner","Крепления последнего насоса выходят за торец продольного швеллера.");
      return result;
    }
    const lastSeat = clamp(outerFlat,backSeat);
    if (singlePumpEnd) {
      // A single bolt column cannot define two opposite frame ends. Support the
      // near edge of its base, and put the drilled crossmember at the far end.
      const baseEdge = Math.min(first.placement.bounds!.minX,minSuctionX);
      const anchorSpan = 2*rules.anchorEndMm+(positive(inputs.foundationHoleMm) ? inputs.foundationHoleMm : EPS);
      lastEdge = Math.max(2*b,anchorSpan,firstColumn-baseEdge+lastSeat);
      firstSeat = lastEdge-lastSeat;
    } else {
      const span = lastColumn-firstColumn;
      lastEdge = Math.max(2*b,span+firstSeat+lastSeat);
      const available = intersection(frontSeat,[lastEdge-span-backSeat[1],lastEdge-span-backSeat[0]]);
      if (!intersects(available)) {
        issue("joint","Крайние опоры насоса не помещаются на его монтажной сетке.");
        return result;
      }
      firstSeat = clamp(firstSeat,available);
    }
  }
  const shift = firstSeat-firstColumn;
  const crossRows = rows.map((row,i): Cross[] => row.columns.map((column,j) => {
    const id = row.placement.id+"-support-"+j;
    const label = "Поперечный швеллер насоса "+(i+1)+"."+(j+1);
    if (endsAtPump && i===rows.length-1 && j===row.columns.length-1) return {id,label,start:lastEdge-b,opening:1};
    if (i===0 && j===0) return {id,label,start:0,opening:-1};
    const opening = j<row.columns.length/2 ? -1 : 1;
    return {id,label,start:column+shift-(opening===1?flat:b-flat),opening};
  }));
  const pumpEnd = mm(crossRows.at(-1)!.at(-1)!.start+b);
  const crosses = crossRows.flat();
  if (singlePumpEnd) crosses.unshift({id:"pump-base-start",label:"Швеллер под краем основания насоса",start:0,opening:-1});
  for (const [i,cross] of crosses.entries()) if (i>0 && cross.start<crosses[i-1].start+b-EPS) {
    issue("joint","Швеллеры насосов пересекаются при заданном межосевом расстоянии.");
    return result;
  }
  for (const row of rows) {
    row.placement.x += shift;
    row.placement.axisXMm! += shift;
    row.placement.bounds = move(row.placement.bounds!,shift,0);
    row.body = move(row.body,shift,0);
    row.motor = move(row.motor,shift,0);
    for (const h of row.holes) h.x += shift;
  }
  const standRadius = cabinetData ? Math.max(...cabinetData.mounting.holes.map(h => seatClearance(h,cabinetData.mounting.boltDiameterMm))) : 0;
  const standPitch = standColumns.length===2 ? standColumns[1]-standColumns[0] : 0;
  const gapAt = (left: Cross, right: Cross, fallback: number) => {
    const edges: Range = [left.start+b,right.start];
    const clearance = Math.max(rules.verticalStandHoleClearanceMm,standRadius);
    const range: Range = [edges[0]+clearance,edges[1]-clearance];
    return intersects(range) ? {range,edges} : {range:[fallback,fallback] as Range,edges:null};
  };
  const gapBetween = (index: number) => {
    const left = crossRows[index].at(-1)!, right = crossRows[index+1][0];
    return gapAt(left,right,left.start+(left.opening===1?flat:b-flat));
  };
  const terminalSeat = outerSeat(standRadius);
  let terminalMm: number|null = null;
  if (terminalForStand) {
    const firstRange: Range = rows.length===2 ? gapBetween(0).range : [firstSeat,firstSeat];
    const edge = mm(Math.max(pumpEnd+MIN_TERMINAL_GAP+b,firstRange[0]+standPitch+terminalSeat[0]));
    const start = edge-b;
    terminalMm = mm(start-pumpEnd);
    crosses.push({id:"end",label:"Поперечный швеллер стойки ШУ",start,opening:1});
  }

  let tank: ChannelGeometry["tank"];
  let tankGap: number|null = null;
  let tankNear: Cross|undefined;
  if (acceptedTank && tankInput) {
    const [near,far] = tankColumns;
    const minNear = pumpEnd+rules.verticalTankChannelGapMm;
    const position = Math.max(minNear+flat-near,
      Math.max(...rows.map(row => row.body.maxX))+(inputs.tankRules?.tankBodyGapMm ?? DEFAULT_FRAME_RULES.tankBodyGapMm)-acceptedTank.bounds.minX);
    tankNear = {id:"tank-support-0",label:"Швеллер ножки бака со стороны насоса",start:mm(position+near-flat),opening:1};
    tankGap = mm(tankNear.start-pumpEnd);
    crosses.push(tankNear,{id:"tank-support-1",label:"Торцевой швеллер двух ножек бака",start:mm(position+far-flat),opening:1});
    tank = {id:"tank",kind:"tank",equipmentId:tankInput.id,volumeL:tankInput.volumeL,mounting:structuredClone(acceptedTank),x:position,y:0};
  }

  const terminal = crosses.at(-1)!;
  let length = mm(terminal.start+b);
  terminal.start = length-b;
  if (length <= 2*rules.anchorEndMm) {
    issue("anchor-span","Между торцами рамы недостаточно места для двух рядов крепления к основанию.");
    return result;
  }
  const members: ChannelMember[] = [];
  const add = (id: string, name: string, axis: "x"|"y", start: number, end: number, cross: number, opening: 1|-1) =>
    members.push({id,name,axis,start,end,cross,opening,profileCode:profile.code});
  let cabinet: ChannelGeometry["cabinet"] = null;
  let cabinetAdapter: ChannelGeometry["cabinetAdapter"];
  const standGaps: NonNullable<ChannelGeometry["verticalClearances"]>["standGapsMm"] = [];
  let cabinetMotorGap: number|null = null;
  let width = Math.max(VERTICAL_FRAME_MIN_WIDTH_MM,...rows.flatMap(row=>row.holes.map(h=>row.centerY===undefined
    ? h.y+h.clearanceMm!+b : 2*(b+Math.abs(h.y-row.centerY)+h.clearanceMm!))));
  if (tank) width = Math.max(width,2*(b+Math.max(...tank.mounting.holes.map(h => Math.abs(h.y)+seatClearance(h,tank!.mounting.boltDiameterMm)))));
  let relativeCabinetY = 0;
  if (!inputs.cabinetSeparate && !usableCabinet) {
    issue("cabinet","Нет габаритов и монтажной схемы двух стоек ШУ.");
    result.dataStatus = "missing";
  } else if (usableCabinet) {
    const end: Range = [length-terminalSeat[1],length-terminalSeat[0]];
    const terminalStand = {range:end,edges:null};
    let firstStand = rows.length>1 ? gapBetween(0) : {range:[firstSeat,firstSeat] as Range,edges:null};
    const lastSupport = crossRows.at(-1)!.at(-1)!;
    let secondStand = rows.length>2 ? gapBetween(1) : terminalForStand ? terminalStand
      : tankNear ? gapAt(lastSupport,tankNear,lastSupport.start+(lastSupport.opening===1?flat:b-flat)) : terminalStand;
    let positions = standPositions(firstStand.range,secondStand.range,standPitch);
    if(usableCabinet.smartStands && positions[1]-positions[0]<SMART_STAND_MIN_SPAN){
      // Keep the pump row in place. Use the existing end crossmember before
      // adding an outboard support when even the full base is too short.
      secondStand=terminalStand;
      positions=standPositions(firstStand.range,secondStand.range,standPitch);
      if(positions[1]-positions[0]<SMART_STAND_MIN_SPAN){
        firstStand={range:[firstSeat,firstSeat],edges:null};
        positions=standPositions(firstStand.range,secondStand.range,standPitch);
      }
      if(positions[1]-positions[0]<SMART_STAND_MIN_SPAN){
        const previousEnd=length;
        length=mm(Math.max(length+MIN_TERMINAL_GAP+b,firstSeat+standPitch+terminalSeat[0]));
        terminalMm=mm(length-b-previousEnd);
        crosses.push({id:"cabinet-end",label:"Торцевой швеллер стойки ШУ",start:length-b,opening:1});
        secondStand={range:[length-terminalSeat[1],length-terminalSeat[0]],edges:null};
        positions=standPositions(firstStand.range,secondStand.range,standPitch);
      }
    }
    if (positions[1]-positions[0] < 2*standRadius || positions.some(x=>x<standRadius || x>length-standRadius)) {
      issue("stand-placement","На раме недостаточно места для крепления двух стоек ШУ.");
    } else {
      const fitted = fitVerticalCabinet(usableCabinet,positions);
      cabinet = fitted.cabinet;
      cabinetAdapter = fitted.adapter;
      if (Math.abs(positions[1]-positions[0]-standPitch)>.1 && !cabinetAdapter && !cabinet.data.cabinetMount)
        issue("cabinet-adapter","Требуется уточнить монтаж ШУ через С-образные профили.");
      relativeCabinetY = -b+flat-standRows[1];
      const body = move(cabinet.data.bodyBounds,cabinet.x,relativeCabinetY);
      width = Math.max(width,2*b-flat+standRows[1]-standRows[0]+standRadius);
      for (const row of rows) {
        // The nearer hole of the 250 mm SMART foot can share a pump
        // crossmember. Leave room for both washers on its flange.
        if(usableCabinet.smartStands)for(const h of row.holes){
          const dx=Math.min(...positions.map(x=>Math.abs(x-h.x)));
          const room=(h.clearanceMm??0)+standRadius;
          if(dx>=room)continue;
          const required=h.y+Math.sqrt(room*room-dx*dx)-relativeCabinetY-standRows[0];
          width=Math.max(width,row.centerY===undefined?required:2*(required-row.centerY));
        }
        const dx = Math.max(0,row.motor.minX-body.maxX,body.minX-row.motor.maxX);
        if (dx<MIN_CABINET_MOTOR_GAP) {
          const distance = row.motor.maxY-body.minY+Math.sqrt(MIN_CABINET_MOTOR_GAP**2-dx**2);
          width = Math.max(width,row.centerY===undefined ? distance : 2*(distance-row.centerY));
        }
      }
      if (motorApproximate) issue("motor-envelope","Зазор до ШУ проверен по доступному габариту насоса. Размеры двигателя требуют подтверждения.",false);
      for (const [i,stand] of [firstStand,secondStand].entries()) {
        const edges = stand.edges;
        standGaps.push(edges ? [positions[i]-edges[0],edges[1]-positions[i]] : null);
      }
    }
  }

  width = roundVerticalFrameWidth(width);
  for(const row of rows) if(row.centerY!==undefined) {
    const dy=width/2-row.centerY;
    row.placement.y+=dy;
    row.placement.bounds=move(row.placement.bounds!,0,dy);
    row.body=move(row.body,0,dy);
    row.motor=move(row.motor,0,dy);
    for(const hole of row.holes) hole.y+=dy;
  }
  for (const [i,row] of rows.entries()) if (rows.slice(i+1).some(other => overlaps(row.body,other.body)))
    issue("collision","Габариты насосов пересекаются при заданном межосевом расстоянии.");
  add("front","Продольный швеллер · всасывание","x",0,length,0,-1);
  add("rear","Продольный швеллер · ШУ","x",0,length,width-b,1);
  for (const cross of crosses) add(cross.id,cross.label,"y",b,width-b,cross.start,cross.opening);
  const holes = rows.flatMap(row => row.holes);
  if (cabinet) {
    cabinet.y = width+relativeCabinetY;
    const {data} = cabinet;
    const body = move(data.bodyBounds,cabinet.x,cabinet.y);
    cabinetMotorGap = Math.min(...rows.map(({motor})=>Math.hypot(Math.max(0,motor.minX-body.maxX,body.minX-motor.maxX),Math.max(0,motor.minY-body.maxY,body.minY-motor.maxY))));
    const inner = cabinet.y+standRows[0];
    for (const [i,gaps] of standGaps.entries()) {
      if (!gaps) continue;
      const columns = unique(cabinet.data.mounting.holes.map(h=>h.x));
      const x = cabinet.x+columns[i];
      add("cabinet-bridge-"+(i+1),"Перемычка стойки ШУ "+(i+1),"x",x-gaps[0],x+gaps[1],inner-flat,1);
    }
    for (const [i,h] of data.mounting.holes.entries()) holes.push({...h,id:"cabinet-hole-"+i,owner:"cabinet",
      ...cabinetMountPoint(cabinet,h.x,h.y),face:"top",valid:false,clearanceMm:seatClearance(h,data.mounting.boltDiameterMm)});
    if (body.maxY<=width+EPS) issue("cabinet-overhang","Корпус ШУ должен выступать наружу за продольный швеллер.");
  }
  if (tank) {
    tank.y=width/2;
    tank.bounds=move(tank.mounting.bounds,tank.x,tank.y);
    for (const [i,h] of tank.mounting.holes.entries()) holes.push({...h,id:"tank-hole-"+i,owner:"tank",x:tank.x+h.x,y:tank.y+h.y,
      face:"top",valid:false,clearanceMm:seatClearance(h,tank.mounting.boltDiameterMm)});
  }

  for (const y of [b-flat,width-b+flat]) for (const [i,x] of supportRows(length,rules.anchorEndMm).entries()) {
    holes.push({id:"anchor-"+(y<width/2?"front":"rear")+"-"+i,owner:"foundation",x,y,
      diameterMm:positive(inputs.foundationHoleMm)?inputs.foundationHoleMm:null,face:"bottom",valid:false});
  }
  if (!positive(inputs.foundationHoleMm) || !inputs.foundationSource) {
    issue("anchors","Тип и диаметр крепления к основанию не подтверждены. Показаны предварительные оси.");
    result.dataStatus="missing";
  }
  for (const [i,m] of members.entries()) for (const other of members.slice(i+1))
    if (overlaps(memberBounds(m,b),memberBounds(other,b))) issue("joint","Пересечение швеллеров: "+m.name+" / "+other.name);
  for (const hole of holes) {
    if (!positive(hole.diameterMm)) {
      if (hole.owner!=="foundation") issue("hole",hole.id+": диаметр отверстия не определён");
      continue;
    }
    const radius = Math.max(hole.diameterMm/2,hole.clearanceMm??0);
    const matches = members.filter(m => {
      const along = m.axis==="x"?hole.x:hole.y;
      const cross = m.axis==="x"?hole.y:hole.x;
      const offset = m.opening===1?cross-m.cross:m.cross+b-cross;
      return along-radius>=m.start-EPS && along+radius<=m.end+EPS &&
        offset-radius>=web+rootRadius-EPS && offset+radius<=b-toeRadius+EPS;
    });
    if (matches.length===1) {
      hole.memberId=matches[0].id;
      hole.valid=true;
    } else issue("hole",hole.id+": отверстие и шайба должны помещаться на плоской полке.");
  }
  for (const [i,hole] of holes.entries()) for (const other of holes.slice(i+1)) {
    if (hole.face===other.face && hole.memberId && hole.memberId===other.memberId &&
      Math.hypot(hole.x-other.x,hole.y-other.y)<seatClearance(hole)+seatClearance(other)-EPS) {
      hole.valid=other.valid=false;
      issue("hole-collision","Пересечение отверстий "+hole.id+" и "+other.id);
    }
  }
  result.geometry = {version:1,revision:VERTICAL_CHANNEL_REVISION,arrangement:"vertical",profile:{...profile},lengthMm:length,widthMm:width,heightMm:height,
    members,holes,pumps:rows.map(row=>row.placement),cabinet,cabinetSeparate:!!inputs.cabinetSeparate,spacings,
    ...(tank?{tank}:{}),...(cabinetAdapter?{cabinetAdapter}:{}),
    verticalClearances:{standMinimumMm:rules.verticalStandHoleClearanceMm,standGapsMm:standGaps,motorMm:cabinetMotorGap,
      tankMm:tankGap,tankMinimumMm:rules.verticalTankChannelGapMm,terminalMm}};
  result.stockLengthMm = members.reduce((sum,m)=>sum+m.end-m.start,0);
  result.stockMassKg = result.stockLengthMm/1000*profile.kgM;
  result.drilledMassKg = holes.every(h=>h.valid&&positive(h.diameterMm))
    ? result.stockMassKg-holes.reduce((sum,h)=>sum+Math.PI*(h.diameterMm!/2)**2*profile.flange*7.85e-6,0) : null;
  result.geometryStatus = result.issues.some(i=>i.blocking&&i.code!=="channel-anchors") ? "incomplete" : "ready";
  return result;
}
