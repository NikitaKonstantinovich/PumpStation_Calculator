import { cadFlangeMount, narrowSeatWasher } from "./cad-flange-mount";
import { cdmDrawingMount, cdmReferenceMount } from "./cdm-drawing-mount";
import type { Assembly, Component, Port, PortRef, Vec3 } from "./model";
import type { InsertionPiece, InsertionShape } from "./insertion-types";
import type { FastenerBinding, FlangeMount, HardwareItem } from "./fastener-types";
import { composeValvePose } from "./valve-controls";
import { mountingRotation } from "./line-assembly";
import { jointFastenerLength, m12StudCutLength, minimumStandardBoltLength } from "../joint-fastener-length";
import reference from "../suction-fasteners.json";
import shapes from "../../data/fastener-shapes.json";
import { flangeHoleCenters } from "./flange-hole-pattern";
import { previousStampGrip, upgradeStampedFlanges } from "./stamped-flanges";
import { alignPumpFlanges, fourOfEightPair, matchingHoles } from "./align-vibration-flanges";
import { fourOfEightInsertionNote, fourOfEightVibrationNote } from "../pump-vibration-drilling";

const add = (a: Vec3, b: Vec3): Vec3 => a.map((v,i)=>v+b[i]) as Vec3;
const sub = (a: Vec3, b: Vec3): Vec3 => a.map((v,i)=>v-b[i]) as Vec3;
const mul = (a: Vec3, n: number): Vec3 => a.map(v=>v*n) as Vec3;
const dot = (a: Vec3, b: Vec3) => a.reduce((s,v,i)=>s+v*b[i],0);
const dist = (a: Vec3, b: Vec3) => Math.hypot(...sub(a,b));
const zero: Vec3 = [0,0,0];
const rotate = (p: Vec3, r: Vec3) => composeValvePose({position:zero,rotation:r},{position:p,rotation:zero}).position;
const world = (c: {position:Vec3;rotation:Vec3}, p: Vec3) => add(c.position,rotate(p,c.rotation));
const key = (p: PortRef) => JSON.stringify([p.componentId,p.portId]);
const positive = (v: number | undefined): v is number => typeof v === "number" && Number.isFinite(v) && v>0;

export const isHardwareRow = (c:Component) => /fasteners-(bolts|studs|nuts|washers)$/.test(c.line?.role??"");
// Older snapshots rejected adopted flange patterns even when the spec and both faces agreed.
export const hasLegacyDrillingBlock = (c:Component) => c.fastener?.status==="blocked" &&
  c.fastener.issues.includes("Фактическая сверловка не согласуется с принятой таблицей DN/PN и диаметром крепежа.");
const isVibration = (c:Component) => /-vibration-compensator$/.test(c.line?.role??"");
export type Support = { node:string; owner:Component; port:Port; mount?:FlangeMount; pieceId?:string };
function procedural(s: InsertionShape, source:string, equipmentId?:string): FlangeMount | undefined {
  if(s.stampedHash==="missing") return;
  const holes=flangeHoleCenters(s);
  return s.kind==="flange" && holes.length && positive(s.lengthMm) ? {source,holes,holeDiameter:s.boltHoleMm!,thickness:s.lengthMm,previousStampGrip:previousStampGrip(equipmentId,s),face:zero,axis:[-1,0,0],holeKind:"through",bearingInner:s.innerMm,bearingOuter:s.outerMm} : undefined;
}
function transformed(m:FlangeMount, pose:{position:Vec3;rotation:Vec3}):FlangeMount {
  return {...m,face:world(pose,m.face),axis:rotate(m.axis,pose.rotation),holes:m.holes.map(p=>world(pose,p)),
    openings:m.openings?.map(o=>({...o,start:world(pose,o.start),end:world(pose,o.end)}))};
}
function supports(c:Component):Support[] {
  if (c.fastener || c.valveControl || c.orphaned) return [];
  const result:Support[]=[];
  const append=(p:Port,m?:FlangeMount,piece?:InsertionPiece)=>result.push({node:key({componentId:c.id,portId:p.id}),owner:c,port:p,
    mount:m?transformed(piece?transformed(m,piece):m,c):undefined,pieceId:piece?.id});
  if (c.shape?.kind==="flange") {
    const p=c.ports.find(p=>p.id==="left"); if(p)append(p,procedural(c.shape,c.sourceNote,c.equipmentId));
  } else if (c.insertion || c.collector) {
    const pieces=c.insertion?.template.geometry.pieces??c.collector!.template.pieces;
    for(const p of c.ports.filter(p=>p.purpose!=="sensor" && ["flanged","collar"].includes(p.connection??""))) {
      const root=c.insertion ? p.id : p.id.startsWith("network-") ? `end-${p.id.slice(8)}` : `branch-${p.id}`;
      const piece=pieces.find(s=>(c.insertion ? s.id===`${root}-loose` || s.id===root : s.id===`${root}-looseFlange` || s.id===`${root}-weldFlange`) && s.shape.kind==="flange");
      append(p,piece?procedural(piece.shape,piece.source,piece.componentId):undefined,piece);
    }
  } else if (c.kind==="pump" || c.cadSource && !c.line || isVibration(c)) {
    const mesh=c.shape?.kind==="mesh"?c.shape:undefined;
    const hash=mesh?.modelHash??c.cadSource?.hash??"";
    for(const p of c.ports.filter(p=>p.connection==="flanged")) {
      const mount=cadFlangeMount(hash,p) ?? (!hash && c.kind==="pump" && c.pumpGeometry?.coordinateSystem==="inlet" ? cdmReferenceMount(c.equipmentId,c.ports,p) : undefined);
      append(p,mount&&mesh?transformed(mount,{position:mesh.modelPosition??zero,rotation:mesh.modelRotation??zero}):mount);
    }
  }
  return result;
}
/** The counterpart fixes the bolt axes. Each shaft must fit a distinct measured
 * opening, including the round ends of any radial slot. */
function fitOpenings(measured:FlangeMount, counterpart:FlangeMount, boltDiameter:number):FlangeMount | undefined {
  if (!measured.openings || counterpart.openings) return;
  const occupied = new Set<number>();
  const holes:Vec3[] = [];
  const diameters:number[] = [];
  for (const target of counterpart.holes) {
    const point=add(target,mul(measured.axis,dot(sub(measured.face,target),measured.axis)));
    const i=measured.openings.findIndex(({start,end,diameter},i)=>{
      if (occupied.has(i)) return false;
      const travel=sub(end,start), lengthSquared=dot(travel,travel);
      const t=lengthSquared>0 ? Math.max(0,Math.min(1,dot(sub(point,start),travel)/lengthSquared)) : 0;
      return dist(point,add(start,mul(travel,t)))+.05 <= (diameter-boltDiameter)/2;
    });
    if(i<0)return;
    occupied.add(i); holes.push(point); diameters.push(measured.openings[i].diameter);
  }
  return {...measured,holes,holeDiameter:Math.min(...diameters)};
}
const hash = (s:string) => { let a=2166136261,b=5381; for(let i=0;i<s.length;i++){a=Math.imul(a^s.charCodeAt(i),16777619);b=Math.imul(b,33)^s.charCodeAt(i);}return `${(a>>>0).toString(16)}${(b>>>0).toString(16)}`; };

/** Connectivity, not spatial proximity, determines one clamped package. A wafer
 * and its gaskets connect two bearing flanges and receive ONE hardware set. */
export function rebuildFasteners(assembly:Assembly):Assembly {
  assembly=upgradeStampedFlanges(assembly);
  if (!assembly.fastenerCatalog) return assembly;
  const parts=assembly.components.filter(c=>!c.fastener).map(c=>isHardwareRow(c)?{...c,hidden:true}:c), byId=new Map(parts.map(c=>[c.id,c]));
  const parent=new Map<string,string>();
  const find=(k:string):string=>{const p=parent.get(k);if(!p){parent.set(k,k);return k;}if(p===k)return k;const root=find(p);parent.set(k,root);return root;};
  const union=(a:string,b:string)=>parent.set(find(a),find(b));
  const joints=assembly.lineJoints??[];
  const port=(p:PortRef)=>byId.get(p.componentId)?.ports.find(x=>x.id===p.portId);
  for(const j of joints) {
    if(j.kind==="thread" || !port(j.a) || !port(j.b))continue;
    union(key(j.a),key(j.b));
  }
  for(const c of parts) {
    // The collar lip and its seated loose flange belong to the same clamp.
    if(c.shape?.kind==="collar" && c.ports.some(p=>p.id==="flange-seat"))union(key({componentId:c.id,portId:"left"}),key({componentId:c.id,portId:"flange-seat"}));
    const wafer=/^(primary|secondary)(SuctionValve|DischargeValve|CheckValve)$/.test(c.line?.role??"") && /017W|010[СC]|RSV811|RSV30RED|RSV32/i.test(c.name+" "+c.sourceNote);
    const gasket=/gasket/.test(c.line?.role??"");
    if((wafer||gasket) && c.ports.length>=2 && c.ports.every(p=>p.connection!=="threaded"))union(key({componentId:c.id,portId:c.ports[0].id}),key({componentId:c.id,portId:c.ports[1].id}));
  }
  const groups=new Map<string,Support[]>();
  for(const c of parts)for(const s of supports(c)){const root=find(s.node);groups.set(root,[...(groups.get(root)??[]),s]);}
  const aligned=alignPumpFlanges(assembly,[...groups].map(([root,ends])=>({ends,links:joints.filter(j=>find(key(j.a))===root&&find(key(j.b))===root)})));
  if(aligned!==assembly) return rebuildFasteners(aligned);
  const generated:Component[]=[];
  const measuredSeats = new Map<string, { seat: NonNullable<FlangeMount["seat"]>; atHead: boolean; end: string }[]>();
  for(const [root,ends] of groups){
    // A KMS has two independent steel rings. Never union its ports into a
    // through-bolt package. Put the bolt head on its ring, away from thread ends.
    ends.sort((a,b)=>Number(isVibration(b.owner))-Number(isVibration(a.owner)));
    const links=joints.filter(j=>find(key(j.a))===root && find(key(j.b))===root);
    if(!links.length)continue; // An unconnected flange is not a bolted joint.
    // Ignore welded backs; only mating surfaces or explicit collar seats count.
    const members=[...new Set(links.flatMap(j=>[j.a.componentId,j.b.componentId]))];
    const objects=members.map(id=>byId.get(id)!).filter(Boolean);
    // The shank points toward the pump on either side and after arbitrary rotation.
    // Sort the bearing ends by their position along the actual pump-facing axis.
    const branchLine=objects.find(c=>c.line)?.line;
    if(ends.length===2) for(const [index,end] of ends.entries()){
      const mate=ends[1-index];
      if(end.owner.kind!=="pump" || end.mount || !mate.mount || end.owner.pumpGeometry?.coordinateSystem!=="inlet") continue;
      // Use the pump-side grip carried by this pump's BOM row, including
      // when the physically adjacent ring belongs to a vibration compensator.
      const rod=branchLine && parts.find(c=>c.line?.pumpId===end.owner.id && c.line.side===branchLine.side &&
        /-fasteners-(bolts|studs)$/.test(c.line.role) && positive(c.line.pumpFlangeThicknessMm));
      const setback=dot(sub(world(mate.owner,mate.port.point),mate.mount.face),mate.mount.axis);
      const mount=cdmDrawingMount(end.owner.equipmentId,end.port,rod?.line?.pumpFlangeThicknessMm??mate.mount.thickness+setback);
      if(mount) end.mount=transformed(mount,end.owner);
    }
    const pumpOwner=objects.find(c=>c.kind==="pump") ?? (branchLine ? byId.get(branchLine.pumpId) : undefined);
    if (ends.length === 2 && ends.filter(e => e.owner.kind === "pump").length === 1) {
      // A raised flange can put the midpoint of the bore entries exactly at
      // the pump origin. The actual pump support fixes the nut side directly.
      if (ends[0].owner.kind === "pump") ends.reverse();
    } else if (pumpOwner && ends.length===2 && ends.every(e=>e.mount)) {
      const midpoint=mul(add(ends[0].mount!.face,ends[1].mount!.face),.5);
      const toward=sub(pumpOwner.position,midpoint);
      if (dot(ends[0].mount!.axis,toward)<0) ends.reverse();
    }
    const id=`fastener-${hash(ends.map(s=>s.node).sort().join("|"))}`;
    const issues:string[]=[],warnings:string[]=[];
    const binding:FastenerBinding={version:1,members,jointIds:links.map(j=>j.id),status:"blocked",issues,sources:[],grip:0,minimumLength:0,count:0,centers:[]};
    let position:Vec3=ends[0].mount?.face??world(ends[0].owner,ends[0].port.point),rotation:Vec3=zero;
    if(ends.length!==2)issues.push(`Нужны две подтверждённые опорные поверхности, найдено: ${ends.length}. Проверьте ответный фланец и состав пакета.`);
    const [a,b]=ends;
    for(const e of ends)if(!e.mount)issues.push(`${e.owner.name}: нет подтверждённых отверстий, углового положения или толщины фланца.`);
    for(const j of links){
      const pa=port(j.a)!,pb=port(j.b)!,ca=byId.get(j.a.componentId)!,cb=byId.get(j.b.componentId)!;
      if(dist(world(ca,pa.point),world(cb,pb.point))>.2)issues.push(`Соединение разорвано: ${ca.name} / ${cb.name}. Крепёж не показан.`);
      if(pa.axis&&pb.axis&&dot(rotate(pa.axis,ca.rotation),rotate(pb.axis,cb.rotation))>-.999)issues.push(`Оси стыка ${j.id} не согласованы.`);
    }
    if(a?.mount && b?.mount && ends.length===2){
      let am=a.mount,bm=b.mount;
      const axis=am.axis;
      binding.sources=[am.source,bm.source,...shapes.sources];
      if(am.holeKind!=="through"||bm.holeKind!=="through")issues.push("Резьбовые или неподтверждённые отверстия: длина зацепления и исполнение винта не заданы.");
      if(dot(axis,bm.axis)>-.999)issues.push("Фланцы не обращены друг к другу или их оси не параллельны.");
      const span=dot(sub(bm.face,am.face),axis);
      if(span<-.01||Math.hypot(...sub(sub(bm.face,am.face),mul(axis,span)))>.2)issues.push("Фланцы несоосны либо пакет имеет отрицательную длину.");
      const dn=a.port.dn??b.port.dn,pn=a.port.pn??b.port.pn;
      if(!dn||!pn||a.port.dn&&b.port.dn&&a.port.dn!==b.port.dn||a.port.pn&&b.port.pn&&a.port.pn!==b.port.pn)issues.push("DN/PN сопрягаемых исполнений не подтверждены или различаются.");
      const ref=reference.find(r=>r.dn===dn&&r.pn===pn);
      if(ref && Boolean(am.openings)!==Boolean(bm.openings)){
        const fitted=am.openings?fitOpenings(am,bm,ref.boltDiameter):fitOpenings(bm,am,ref.boltDiameter);
        if(!fitted)issues.push("Оси болтов ответного фланца выходят за пределы измеренных отверстий CRV.");
        else if(am.openings)am=fitted;
        else bm=fitted;
      }
      const exception=fourOfEightPair(ends,objects);
      const fourOfEight=!!exception && matchingHoles(exception.pump.mount!,exception.mate.mount!).length===4;
      const installedHoles=fourOfEight ? matchingHoles(am,bm) : am.holes;
      if(fourOfEight) warnings.push(exception.vibration?fourOfEightVibrationNote:fourOfEightInsertionNote);
      if(!ref)issues.push(`Нет принятого правила крепежа DN${dn??"?"} PN${pn??"?"}.`);
      if(!fourOfEight && (am.holes.length!==bm.holes.length || am.holes.some(h=>!bm.holes.some(k=>Math.hypot(...sub(sub(k,h),mul(axis,dot(sub(k,h),axis))))<.2)))) {
        const circle=(m:FlangeMount)=>Number((2*dist(m.holes[0],m.face)).toFixed(1));
        issues.push(`Сверловка или угловое положение отверстий не совпадают. Опорные фланцы: ${am.holes.length} отв. на Ø${circle(am)} мм и ${bm.holes.length} отв. на Ø${circle(bm)} мм.`);
      }
      if(ref && (am.holeDiameter<=ref.boltDiameter || bm.holeDiameter<=ref.boltDiameter))issues.push("Диаметр отверстий фланцев недостаточен для выбранного крепежа.");
      const wafer=objects.find(c=>/CheckValve|SuctionValve|DischargeValve/.test(c.line?.role??""));
      const vibration=objects.find(isVibration);
      const check=/CheckValve/.test(wafer?.line?.role??"");
      const branch=objects.find(c=>c.line)?.line;
      const prefix=branch?.circuit===2?"secondary":"primary";
      const role=vibration?(objects.some(c=>c.kind==="pump")?"vibration-pump-fasteners":"vibration-insertion-fasteners"):check?"check-fasteners":wafer?"valve-fasteners":"pump-fasteners";
      const specParts=parts.filter(c=>c.line?.pumpId===branch?.pumpId && c.line?.side===branch?.side &&
        (c.line?.role.startsWith(`${prefix}-${role}-`) || c.line?.role.startsWith(`${prefix}-tank-${role}-`)));
      const rodSpec=specParts.find(c=>/-fasteners-(bolts|studs)$/.test(c.line?.role??""));
      const kind=rodSpec ? rodSpec.line!.role.endsWith("-studs") ? "stud" : "bolt" : check ? "stud" : "bolt";
      const endsCount=kind==="stud"?2:1;
      const hardware=assembly.fastenerCatalog.items;
      const choose=(k:HardwareItem["kind"])=>hardware.find(h=>h.kind===k && h.diameter===ref?.boltDiameter && specParts.some(c=>c.equipmentId===h.id));
      const selected=choose(kind);
      // The spec adopts the drilling of the selected flange execution. Its rod
      // quantity is per joint (nuts/washers can be doubled on a stud). Keep the
      // DN/PN reference as the fallback for joints without a matching spec row.
      const rodRows=selected ? specParts.filter(c=>c.equipmentId===selected.id) : [];
      const specifiedCount=rodRows.length===1 ? rodRows[0].line?.quantity : undefined;
      const matchesCount=(count:number|undefined)=>am.holes.length===count && bm.holes.length===count;
      if(ref && !fourOfEight && !matchesCount(ref.holes) && !matchesCount(specifiedCount))
        issues.push(`Число отверстий на опорных фланцах не согласуется с крепежом стыка: по справочнику ${ref.holes}, по спецификации ${specifiedCount ?? "—"}, на фланцах ${am.holes.length} и ${bm.holes.length}.`);
      const narrow=narrowSeatWasher(am.seat)??narrowSeatWasher(bm.seat);
      const nut=choose("nut")??hardware.find(h=>h.kind==="nut"&&h.diameter===ref?.boltDiameter);
      const washer=choose("washer")??hardware.find(h=>h.kind==="washer"&&h.diameter===ref?.boltDiameter &&
        (narrow?.diameter===ref?.boltDiameter && narrow ? h.id===narrow.id : !/DIN\s*433/.test(h.name)));
      const shape=shapes.rows.find(s=>s.d===ref?.boltDiameter);
      binding.grip=Math.max(0,span+am.thickness+bm.thickness);
      binding.count=installedHoles.length;
      if(!nut||!washer||!shape)issues.push("Нет полных каталоговых размеров гайки/шайбы/головки для этого диаметра.");
      if(nut&&washer&&shape&&ref){
        const narrowWasher=narrow?.id===washer.id?narrow:undefined;
        const washerOuter=narrowWasher?.outer??shape.washerOuter,washerInner=narrowWasher?.inner??shape.washerInner;
        const bearingRadius=Math.max(washerOuter/2,shape.flats/Math.sqrt(3));
        for(const m of [am,bm])if(m.holes.some(h=>{
          const radius=dist(h,m.face);
          return positive(m.bearingInner)&&radius-bearingRadius<m.bearingInner/2-.01 || positive(m.bearingOuter)&&radius+bearingRadius>m.bearingOuter/2+.01;
        }))issues.push("Головка, гайка или шайба не помещается на опорном кольце фланца; проверьте исполнение и посадочный диаметр.");
        const calculatedLength=jointFastenerLength(binding.grip,nut.length,washer.length,endsCount);
        binding.minimumLength=kind==="bolt"?minimumStandardBoltLength(calculatedLength):calculatedLength;
        if(kind==="bolt")binding.sources.push(`Единое правило спецификации: расчётная длина ${calculatedLength.toFixed(2)} мм, допуск стандартного болта 2 мм; минимум ${binding.minimumLength.toFixed(2)} мм.`);
        const suitable=hardware.filter(h=>h.kind===kind&&h.diameter===ref.boltDiameter&&h.length+.01>=binding.minimumLength).sort((x,y)=>x.length-y.length);
        let rod=selected??(rodSpec?undefined:suitable[0]);
        if (rod && kind === "stud") {
          const cut = m12StudCutLength(rod.name, rod.diameter, rod.length, rodSpec?.line?.studCutLengthMm ?? calculatedLength);
          if (cut !== null) rod = { ...rod, name: `Шпилька М12×${cut} DIN 975`, length: cut, source: `${rod.source}. Отрезок ${cut} мм из заготовки ${rod.length} мм.` };
        }
        // Only a change of flange execution can justify replacing a formerly sufficient stock length.
        const addedGrip=am.thickness-(am.previousStampGrip??am.thickness)+bm.thickness-(bm.previousStampGrip??bm.thickness);
        if(selected && selected.length+.01<binding.minimumLength && selected.length+.01>=binding.minimumLength-addedGrip){
          const series=(h:HardwareItem)=>h.name.replace(/([МM]\s*\d+)\s*[хx×]\s*\d+(?=\s|$)/i,"$1×#");
          const replacement=suitable.find(h=>series(h)===series(selected));
          if(replacement){rod=replacement;warnings.push(`Штампованный фланец: в 3D установлен крепёж «${rod.name}» вместо «${selected.name}». Сверьте длину в спецификации.`);}
        }
        if(!rod)issues.push(`В каталоге нет ${kind==="stud"?"шпильки":"болта"} М${ref.boltDiameter} длиной не менее ${binding.minimumLength.toFixed(1)} мм.`);
        else if(rod.length+.01<binding.minimumLength)issues.push(`Крепёж спецификации ${rod.name} короче фактического пакета: нужно ≥${binding.minimumLength.toFixed(1)} мм. Исправьте подбор.`);
        else if(!/DIN\s*934/.test(nut.name)||(!/DIN\s*125/.test(washer.name)&&!narrowWasher)||kind==="bolt"&&!/DIN\s*933/.test(rod.name))issues.push("Нет подтверждённого профиля выбранного стандарта крепежа.");
        else {
          binding.hardware={rod,nut,washer};
          binding.sources.push(rod.source,nut.source,washer.source);
          binding.dimensions={diameter:ref.boltDiameter,length:rod.length,flats:shape.flats,head:shape.head,nut:nut.length,washer:washer.length,washerInner,washerOuter,ends:endsCount};
          if(!selected)warnings.push("Стандартная длина подобрана для фактического 3D-пакета; отдельный соответствующий комплект в спецификации не найден. Стоимость и состав спецификации не изменены.");
          if(specParts.some(c=>c.line?.quantity!==(fourOfEight?8:am.holes.length)*(["nut","washer"].includes(hardware.find(h=>h.id===c.equipmentId)?.kind??"")?endsCount:1)))warnings.push("Количество крепежа в спецификации отличается от фактической сверловки; требуется сверка.");
          position=sub(am.face,mul(axis,am.thickness));rotation=mountingRotation([1,0,0],axis);
          const basis=([ [1,0,0],[0,1,0],[0,0,1] ] as Vec3[]).map(v=>rotate(v,rotation));
          binding.centers=installedHoles.map(h=>{const d=sub(h,am.face);return [0,dot(d,basis[1]),dot(d,basis[2])] as Vec3;});
        }
      }
      const pending = new Set(links.flatMap(j => [j.a, j.b]).filter(ref => port(ref)?.provisional)
        .map(ref => `${byId.get(ref.componentId)!.name} (${ref.portId})`));
      if (pending.size) warnings.push(`Предварительные монтажные базы в этом стыке: ${[...pending].join(", ")}.`);
      measuredSeats.set(id, ends.flatMap(e => e.mount?.seat ? [{ seat: e.mount.seat, atHead: e === a, end: e.port.id }] : []));
    }
    binding.status=issues.length?"blocked":"ready";
    binding.issues=[...new Set([...issues,...warnings])];
    const prior=assembly.components.find(c=>c.id===id&&c.fastener), d=binding.dimensions;
    const radius=Math.max(8,...binding.centers.map(p=>Math.hypot(p[1],p[2])+(d?.washerOuter??16)/2));
    const line=objects.find(c=>c.line)?.line, pump=line?byId.get(line.pumpId):undefined;
    const vibration=objects.find(isVibration);
    const label=vibration?`${vibration.name} · ${objects.some(c=>c.kind==="pump")?"к насосу":"к вставке"}`:objects.find(c=>/CheckValve|SuctionValve|DischargeValve/.test(c.line?.role??""))?.name??a.owner.name;
    const studStart=d?.ends===2?-(d.length-binding.grip)/2:0;
    generated.push({id,name:`Крепёж · ${pump?.name??a.owner.name}${line?.side==="suction"?" · всасывание":line?.side==="discharge"?" · напор":""} · ${label}`,
      kind:"equipment",sourceKey:"automatic-fastener",sourceNote:`${binding.status==="ready"?"Параметрический крепёж; резьба и фаски упрощены.":"Крепёж не построен."} ${binding.issues.join(" ")}`,
      position,rotation,hidden:prior?.hidden??false,opacity:prior?.opacity??1,locked:true,ports:[],fastener:binding,
      parameters:{length:d?.length??1,width:radius*2,height:radius*2,diameter:d?.diameter??1,routeOffset:0},
      bounds:binding.status==="ready"?[d!.ends===2?studStart:-d!.head,-radius,-radius,studStart+d!.length,radius,radius]:[-8,-8,-8,8,8,8]});
  }
  // All pumps on one circuit use the same bolt for each mounting interface.
  // The common length must satisfy the largest real grip in that circuit.
  const pumpSets=new Map<string,Component[]>();
  for(const c of generated) {
    const b=c.fastener!;
    if(b.status!=="ready" || b.dimensions?.ends!==1)continue;
    const pump=b.members.map(id=>byId.get(id)).find(p=>p?.kind==="pump");
    if(!pump)continue;
    const line=b.members.map(id=>byId.get(id)?.line).find(Boolean);
    const circuit=line?.circuit ?? /^pump-(\d+)-/.exec(pump.id)?.[1];
    if(circuit===undefined)continue;
    const k=`${circuit}:${line?.side??"mount"}`;
    pumpSets.set(k,[...(pumpSets.get(k)??[]),c]);
  }
  const series=(h:HardwareItem)=>h.name.replace(/([МM]\s*\d+)\s*[хx×]\s*\d+(?=\s|$)/i,"$1×#");
  for(const sets of pumpSets.values()) {
    const first=sets[0].fastener!.hardware!.rod;
    if(sets.some(c=>series(c.fastener!.hardware!.rod)!==series(first))) {
      for(const c of sets){c.fastener!.status="blocked";c.fastener!.issues.push("Крепёж насосов одного контура различается по диаметру, стандарту или исполнению; единый типоразмер не подтверждён.");}
      continue;
    }
    const minimum=Math.max(...sets.map(c=>Math.max(c.fastener!.minimumLength,c.fastener!.hardware!.rod.length)));
    const common=assembly.fastenerCatalog.items.filter(h=>h.kind==="bolt"&&series(h)===series(first)&&h.length+.01>=minimum).sort((a,b)=>a.length-b.length)[0];
    if(!common)continue;
    for(const c of sets){
      const b=c.fastener!;
      b.hardware={...b.hardware!,rod:common};b.dimensions={...b.dimensions!,length:common.length};
      c.parameters={...c.parameters,length:common.length};
      if(c.bounds)c.bounds=[...c.bounds.slice(0,3),common.length,c.bounds[4],c.bounds[5]] as Component["bounds"];
    }
  }
  // Unification can increase the actual projection on the shortest flange package.
  for (const c of generated) {
    const binding = c.fastener!, d = binding.dimensions;
    if (!d || binding.status !== "ready") continue;
    for (const {seat, atHead, end} of measuredSeats.get(c.id) ?? []) {
      const head = atHead && d.ends === 1;
      const side = end === "inlet" ? "всасывающем" : end === "outlet" ? "напорном" : end;
      const projection = (d.length - binding.grip) / d.ends;
      const contactRadius = head ? d.flats / Math.sqrt(3) : d.washerOuter / 2;
      const height = head ? d.head : d.washer + d.nut;
      const washerClash = !head && !seat.washerClear && seat.washerID !== undefined && d.washerInner <= seat.washerID + .001 &&
        d.washerOuter >= seat.washerOD - .001 && d.washer >= seat.washer - .001;
      const rodClash = d.diameter >= seat.bolt && (!seat.boreClear || (!head && seat.blockedProjection !== undefined && projection >= seat.blockedProjection - .001));
      if (washerClash || rodClash) {
        binding.status = "blocked";
        const message = `На ${side} патрубке ${washerClash ? "шайба" : "стержень"} пересекает корпус насоса по STEP. Проверьте крепёж этого стыка.`;
        binding.issues.push(message);
        c.sourceNote = "Крепёж не построен. " + binding.issues.join(" ");
        continue;
      }
      const washerClear = seat.washerClear || narrowSeatWasher(seat)?.id === binding.hardware?.washer.id;
      const fit = seat.hexClear && seat.boreClear && d.diameter === seat.bolt && d.flats <= seat.flats + .01 &&
        height <= seat.nut + seat.washer + .01 && seat.landRadius + .01 >= contactRadius &&
        (head ? seat.exitRadius < d.flats / 2 : washerClear && seat.exitRadius < contactRadius &&
          d.washer <= seat.washer + .01 && d.washerOuter <= seat.washerOD + .01 && projection <= seat.projection + .01);
      if (!fit) {
        const message = `Посадка выбранного крепежа на ${side} патрубке выходит за проверенные по STEP размеры опоры или свободного пространства.`;
        binding.issues.push(message);
        c.sourceNote += " " + message;
      } else {
        binding.sources.push(`Посадка М${d.diameter} на ${side} патрубке проверена по STEP во всех отверстиях. Радиус площадки ≥${seat.landRadius} мм.`);
      }
    }
  }
  return {...assembly,components:[...parts,...generated]};
}
