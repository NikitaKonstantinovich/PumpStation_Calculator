import { collectorCalculationDate, collectorCatalogCurrent } from "../collector-validity";
import { engineeringOperation, registerOperation } from "../engineering/runtime";
import type { CollectorCardState } from "../collector-project";
import { activeCircuits, matchesCollectorConfiguration, flangeKinds, pumpCount } from "../collector-calculations";
import type { Component, Vec3, Bounds } from "./model";
import type { LineCatalog, LineGeometry } from "./line-types";
import type { InsertionPiece } from "./insertion-types";
import { collectorGeometryKey, defaultCollectorMount, resolveCollectorMount, type CollectorTemplate, type CollectorBranch } from "./collector-types";
import { saddleRings } from "./collector-intersection";
import tankModels from "../../data/tank-models.json";
import { steelCollectorNippleLayout } from "../collector-instrument-dimensions";
import { saddleStartMm } from "../collector-threaded-outlets";
import type { ElevationInsertionFittings } from "../elevation-insertion-bom";

const positive=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v)&&v>0;
const add=(a:Vec3,b:Vec3):Vec3=>a.map((v,i)=>v+b[i]) as Vec3;
const mul=(a:Vec3,s:number):Vec3=>a.map(v=>v*s) as Vec3;
const turn=(v:Vec3,angles:Vec3):Vec3=>{
  const [x,y,z]=angles.map(a=>a*Math.PI/180),a=v[0]*Math.cos(z)-v[1]*Math.sin(z),b=v[0]*Math.sin(z)+v[1]*Math.cos(z),c=-a*Math.sin(y)+v[2]*Math.cos(y);
  return [a*Math.cos(y)+v[2]*Math.sin(y),b*Math.cos(x)-c*Math.sin(x),b*Math.sin(x)+c*Math.cos(x)];
};
// Three.js uses XYZ Euler angles (Rx Ry Rz). Align local +X with the
// piece axis, including vertical directions whose X/Y may be signed zero.
// atan2(-0,-0) used as yaw previously flipped upward-facing collars down.
const rotation=(axis:Vec3):Vec3=>[0,
  Math.hypot(axis[0],axis[2])<1e-12?0:Math.atan2(-axis[2],axis[0])*180/Math.PI,
  Math.asin(Math.max(-1,Math.min(1,axis[1])))*180/Math.PI];
const piece=(id:string,componentId:string,name:string,point:Vec3,axis:Vec3,g?:LineGeometry):InsertionPiece=>({id,componentId,name,position:[...point],rotation:rotation(axis),role:id,auxiliary:false,
  shape:g?.shape??{kind:"marker"},ports:[],source:g?.source??"Размеры не подтверждены",fidelity:g?.shape?g.fidelity:"missing"});

export function collectorTankX(t:CollectorTemplate):number|undefined {
  if(t.side!=="discharge")return;
  const pumps=t.ports.filter(p=>!p.id.startsWith("network-")&&!p.id.startsWith("instrument"));
  const last=pumps.at(-1),left=t.ports.find(p=>p.id==="network-left"),right=t.ports.find(p=>p.id==="network-right");
  if(!last||!left||!right)return;
  const end=Math.abs(last.point[0]-left.point[0])+1e-6<Math.abs(last.point[0]-right.point[0])?left:right;
  return (last.point[0]+end.point[0])/2;
}
export function finishCollectorTemplate(t:CollectorTemplate):CollectorTemplate {
  const target=collectorTankX(t),tank=t.branches.find(b=>b.id==="instrument-tank-0"),port=t.ports.find(p=>p.id==="instrument-tank-0");
  if(target!==undefined&&(tank||port)){
    const old=tank?.origin[0]??port!.point[0],dx=target-old;
    if(tank)tank.origin[0]=target;if(port)port.point[0]=target;
    for(const p of t.pieces)if(p.id==="instrument-tank-0"||p.id.startsWith("instrument-tank-0-"))p.position[0]+=dx;
    t.assumptions=[...t.assumptions.filter(note=>!note.startsWith("Сгон бака:")),"Сгон бака: ось посередине участка между осью последнего насосного патрубка и привалочной плоскостью ближайшего концевого фланца, по решению пользователя 11.11.2026."];
  }
  const main=t.main, r=main?main.outerMm/2:1, l=main?main.lengthMm/2:1;
  const points:Vec3[]=[[-l,-r,-r],[l,r,r]];
  for(const b of t.branches) if(main)try { const rings=saddleRings(main,b);points.push(...rings.outer,...rings.outerEnd); }catch { points.push(add(b.origin,mul(b.axis,b.endMm))); }
  // Bounds of transformed purchased models; no invented body for markers.
  for(const p of t.pieces) {
    const s=p.shape, bound=s.meshBounds??[0,-(s.lipOuterMm??s.outerMm??0)/2,-(s.lipOuterMm??s.outerMm??0)/2,s.lengthMm??0,(s.lipOuterMm??s.outerMm??0)/2,(s.lipOuterMm??s.outerMm??0)/2];
    if(s.kind!=="marker")for(const x of [bound[0],bound[3]])for(const y of [bound[1],bound[4]])for(const z of [bound[2],bound[5]]){
      const local=s.kind==="mesh"?add(turn([x,y,z],s.modelRotation??[0,0,0]),s.modelPosition??[0,0,0]):[x,y,z] as Vec3;
      points.push(add(p.position,turn(local,p.rotation)));
    }
  }
  t.bounds=[...[0,1,2].map(i=>Math.min(...points.map(p=>p[i]))),...[0,1,2].map(i=>Math.max(...points.map(p=>p[i])))] as Bounds;
  t.issues=[...new Set(t.issues)];t.geometryKey=collectorGeometryKey(t);return t;
}

/** Generates descriptors only. Prices, weld work and pipe quantities are never changed. */
export function coreBuildCollectorTemplate(card:CollectorCardState, data:LineCatalog, pumps:Array<{id:string;circuit:number;x:number}>, side:"suction"|"discharge", savedMount=defaultCollectorMount(), pumpBranchOrientation:CollectorTemplate["pumpBranchOrientation"]="side"):CollectorTemplate {
  const mount=resolveCollectorMount(savedMount);
  const bottom=side==="discharge"&&pumpBranchOrientation==="bottom";
  const flangeOffset = mount.flangeFaceToPipeEndMm;
  const t:CollectorTemplate={version:1,ruleVersion:3,side,pumpBranchOrientation:bottom?"bottom":"side",mount:structuredClone(mount),main:null,branches:[],pieces:[],ports:[],issues:[],assumptions:[
    "Компоновочный шаблон saddle-on-surface v1: патрубок прилегает седлом к наружной поверхности; производственное исполнение врезки не подтверждено.",
    mount.branchLengthReference==="axis-to-pipe-end"?"Расчётная длина патрубка предварительно отложена от оси магистрали до плоского торца трубы.":"Расчётная длина патрубка предварительно отложена от наружной касательной поверхности магистрали до плоского торца трубы.",
    "Координаты насосных врезок согласуются с ветвями сборки; отдельный просмотр использует центры ячеек. Сгоны направлены вверх; их распределение по длине предварительное.",
    flangeOffset === null ? "Не задано расстояние от зеркала приварного фланца до торца трубы."
      : `Расстояние от зеркала приварного фланца до торца трубы на концах магистрали и насосных патрубках — ${flangeOffset} мм (${mount.flangeSeatingSource === "base" ? "базовые значения проекта" : "монтажная настройка"}).`,
  ],geometryKey:"",bounds:[-1,-1,-1,1,1,1]};
  if(bottom)t.assumptions.push("Напорные линии идут вверх от выходов насосов; насосные патрубки коллектора направлены вниз. Сгоны КИП остаются сверху; длины взяты из расчёта и спецификации.");
  const c=card.configuration,calc=card.calculation;
  if(!c||!calc||!matchesCollectorConfiguration(calc.fingerprint,c)){t.issues.push("Нет расчёта, соответствующего конфигурации коллектора. Рассчитайте коллектор и обновите состав.");return finishCollectorTemplate(t);}
  if(card.status==="stale"||!collectorCatalogCurrent(calc.catalogVersion,card.currentCatalogVersion,collectorCalculationDate(card)))t.issues.push("Расчёт коллектора устарел. Показана геометрия по сохранённому составу и монтажным длинам; актуальность расчёта и цены требует пересчёта в конструкторе.");
  if(activeCircuits(c).reduce((n,g)=>n+pumpCount(g),0)>90){t.issues.push("Больше 90 насосных патрубков: превышен предел монтажного шаблона. Геометрия не построена.");return finishCollectorTemplate(t);}
  const row=(role:string)=>calc.bom.find(b=>b.role===role), geometry=(role:string)=>{const id=row(role)?.componentId;return id?data.items[id]:undefined;};
  const main=geometry("collector-pipe");
  if(main?.kind==="pipe"&&positive(main.outerDiameter)&&positive(main.wall)&&main.wall*2<main.outerDiameter&&positive(calc.lengthMm))t.main={componentId:main.equipmentId,lengthMm:calc.lengthMm,outerMm:main.outerDiameter,innerMm:main.outerDiameter-2*main.wall,source:main.source};
  else t.issues.push("Не подтверждены OD и стенка выбранной основной трубы коллектора.");
  if(c.eccentric&&mount.eccentricOffsetMm===null)t.assumptions.push("Решение пользователя 30.10.2026: верхние наружные образующие трубы коллектора и каждого насосного патрубка совмещены; смещение по локальной Z = (OD коллектора − OD патрубка) / 2. Индивидуальное DN каждого контура учитывается отдельно.");
  if(c.eccentric&&c.type!=="suction")t.issues.push("Эксцентрическое исполнение напорного коллектора недопустимо.");
  const sign=side==="discharge"?1:-1,axis:Vec3=bottom?[0,0,-1]:[0,sign,0];
  const flange=(root:string,role:string,dn:number,pn:number,pipeOuter:number,tip:Vec3,direction:Vec3,name=root):Vec3=>{
    let face=[...tip] as Vec3;
    for(const kind of flangeKinds(c.material,dn,pn)) {
      const id=row(`${role}-${kind}`)?.componentId??`${role}-${kind}`, g=geometry(`${role}-${kind}`);
      let origin=[...tip] as Vec3,usable=g;
      if(kind==="collar") {
        if(!g?.shape||!positive(g.length)||!positive(g.outerDiameter)||Math.abs(g.outerDiameter-pipeOuter)>1e-4){usable=undefined;t.issues.push(`${root}: нет подтверждённого воротника с торцом под OD ${pipeOuter} мм`);}
        else {face=add(tip,mul(direction,g.length));origin=face;}
      } else if(kind==="looseFlange") {
        const collar=geometry(`${role}-collar`);
        if(!g?.shape||t.pieces.find(p=>p.id===`${root}-collar`)?.fidelity==="missing"||!positive(collar?.lipThickness)||!positive(collar?.length)||!positive(g.shape.innerMm)||g.shape.innerMm<pipeOuter){usable=undefined;t.issues.push(`${root}: не подтверждена посадка свободного фланца за бортом воротника`);}
        else origin=add(face,mul(direction,-collar.lipThickness));
      } else {
        const seat=mount.flangeFaceToPipeEndMm,thickness=g?.length,bore=g?.shape?.innerMm;
        if(seat===null||!g?.shape||!positive(thickness)||seat<0||seat>thickness||!positive(bore)||bore<pipeOuter){usable=undefined;t.issues.push(`${root}: задайте подтверждённое расстояние от привалочной поверхности приварного фланца до торца трубы и проверьте посадочное отверстие`);}
        else {face=add(tip,mul(direction,seat));origin=face;}
      }
      t.pieces.push(piece(`${root}-${kind}`,id,`${kind==="collar"?"Воротник":kind==="looseFlange"?"Свободный фланец":"Приварной фланец"} · ${name}`,origin,mul(direction,-1),usable));
    }return face;
  };
  const addBranch=(b:CollectorBranch,permitted:boolean)=>{
    try{if(!permitted||!t.main)throw new Error("нет подтверждённых монтажных параметров");saddleRings(t.main,b);t.branches.push(b);}
    catch(e){t.issues.push(`${b.name}: ${e instanceof Error?e.message:String(e)}`);t.pieces.push(piece(b.id,b.componentId,b.name,add(b.origin,mul(b.axis,b.endMm)),b.axis));}
  };
  let offset=0;
  activeCircuits(c).forEach((group,index)=>{
    const role = `branch${index+1}`, outletRow = row(`${role}-pipe`), extension = row(`${role}-extension`);
    const outlet = geometry(`${role}-pipe`), g = extension ? geometry(extension.role) : outlet;
    const n=pumpCount(group),length=calc.branchLengthsMm[index];
    const blank = extension ? extension.cutLengthMm : outletRow?.kind === "threadEnd" ? outlet?.length : undefined;
    for(let j=0;j<n&&j<100;j++) {
      const pump=pumps.filter(p=>p.circuit===index+1)[j],portId=pump?.id??`collector-branch-${index+1}-${j}`,id=`branch-${portId}`;
      const x=pump?.x??(-calc.lengthMm/2+offset+(j+.5)*group.spacing),z=c.eccentric?(mount.eccentricOffsetMm??(t.main&&positive(g?.outerDiameter)?(t.main.outerMm-g.outerDiameter)/2:0)):0;
      const origin:Vec3=[x,0,z];
      const end = positive(blank) && t.main && positive(g?.outerDiameter)
        ? saddleStartMm(t.main.outerMm, g.outerDiameter, z) + blank
        : (positive(length)?length:0)+(mount.branchLengthReference==="surface-to-pipe-end"&&t.main?t.main.outerMm/2:0);
      const tip=add(origin,mul(axis,end));
      const valid=positive(g?.outerDiameter)&&positive(g?.wall)&&g.wall*2<g.outerDiameter&&positive(length)&&(!extension||positive(blank));
      if(valid&&t.main&&g.outerDiameter!>t.main.outerMm+1e-6){t.issues.push(`Патрубок ${index+1}.${j+1}: DN${group.dn}, Ø${g.outerDiameter} мм больше коллектора DN${c.dn}, Ø${t.main.outerMm} мм. Седловая врезка невозможна. Исправьте диаметры в конструкторе коллекторов.`);t.pieces.push(piece(id,g.equipmentId,`Патрубок ${index+1}.${j+1}`,tip,axis));}
      else if(valid)addBranch({id,componentId:g.equipmentId,name:`Патрубок ${index+1}.${j+1}`,role:"branch",portId,circuit:index+1,origin,axis,outerMm:g.outerDiameter!,innerMm:g.outerDiameter!-2*g.wall!,endMm:end,calculatedLengthMm:extension ? blank ?? null : length,...(positive(blank) ? {blankLengthMm:blank} : {}),source:g.source,joint:mount.joint},!c.eccentric||c.type==="suction");
      else {t.issues.push(`${id}: нет длины, OD или стенки выбранной трубы патрубка`);t.pieces.push(piece(id,(extension ?? outletRow)?.componentId??id,`Патрубок ${index+1}.${j+1}`,tip,axis));}
      let face=group.connection==="flanged"?flange(id,role,group.dn??0,group.pn,g?.outerDiameter??0,tip,axis,`Патрубок ${index+1}.${j+1}`):tip;
      if (extension && valid) {
        const terminalId = `${id}-threadEnd`;
        const terminal = piece(terminalId, outletRow?.componentId ?? terminalId, `Сгон контура ${index+1} · DN${group.dn}`, tip, axis, outlet);
        if (positive(outlet?.length) && positive(outlet.outerDiameter) && positive(outlet.wall) && outlet.wall * 2 < outlet.outerDiameter) {
          face = add(tip, mul(axis, outlet.length));
          if (terminal.shape.kind === "marker") {
            terminal.shape = {kind:"tube", lengthMm:outlet.length, outerMm:outlet.outerDiameter, innerMm:outlet.outerDiameter - 2 * outlet.wall};
            terminal.fidelity = "parametric";
          }
        } else t.issues.push(`${id}: нет размеров приварного сгона для резьбового выхода`);
        t.pieces.push(terminal);
      }
      const thread = t.branches.at(-1)?.id === id && group.connection === "threaded" ? outlet?.ports.find(p => p.connection === "threaded") : undefined;
      if(group.connection==="threaded" && !thread?.threadDepthMm)t.issues.push(`${id}: плоскость и глубина резьбового подключения не подтверждены`);
      t.ports.push({id:portId,point:face,axis,provisional:true,dn:group.dn??undefined,pn:group.pn,material:c.material,connection:group.connection,plane:group.connection==="threaded"?"thread-reference":"mating-face",
        source:thread?.source ?? "Монтажный шаблон коллектора v1; базы предварительные",
        ...(thread?.thread && {thread:thread.thread}), ...(thread?.gender && {gender:thread.gender}),
        ...(thread?.threadDepthMm && {threadDepthMm:thread.threadDepthMm}),
        boreMm:valid && positive(outlet?.outerDiameter) && positive(outlet.wall) ? outlet.outerDiameter-2*outlet.wall : undefined});
    }offset+=n*group.spacing;
  });
  if(t.main)for(const [name,s]of [["left",-1],["right",1]] as const){const d:Vec3=[s,0,0],tip:Vec3=[s*t.main.lengthMm/2,0,0],face=c.connection==="flanged"?flange(`end-${name}`,"end",c.dn??0,c.pn,t.main.outerMm,tip,d,s<0?"Левый конец":"Правый конец"):tip;
    t.ports.push({id:`network-${name}`,point:face,axis:d,provisional:true,dn:c.dn??undefined,pn:c.pn,material:c.material,connection:c.connection,plane:c.connection==="threaded"?"thread-reference":"mating-face",source:"Монтажный шаблон коллектора v1"});}
  const instruments=calc.bom.filter(r=>r.kind==="nipple"&&r.role.startsWith("instrument"));
  const tankX=instruments.some(r=>r.role==="instrument-tank")?collectorTankX(t):undefined;
  let instrumentIndex=0;const count=instruments.reduce((sum,r)=>sum+(r.role==="instrument-tank"&&tankX!==undefined?0:r.quantity??0),0);
  const slots=[-calc.lengthMm/2,...t.ports.filter(p=>!p.id.startsWith("network-")).map(p=>p.point[0]),calc.lengthMm/2].sort((a,b)=>a-b);
  if(tankX!==undefined){slots.push(tankX);slots.sort((a,b)=>a-b);}
  const gaps=slots.slice(1).map((right,i)=>({width:right-slots[i],x:(right+slots[i])/2})).filter(g=>g.width>0).sort((a,b)=>b.width-a.width||a.x-b.x);
  const instrumentXs=gaps.slice(0,count).map(g=>g.x);
  while(instrumentXs.length<count){const available=[...slots,...instrumentXs].sort((a,b)=>a-b);let gap=0;for(let j=1;j<available.length-1;j++)if(available[j+1]-available[j]>available[gap+1]-available[gap])gap=j;instrumentXs.push((available[gap]+available[gap+1])/2);}
  instrumentXs.sort((a,b)=>a-b);
  for(const r of instruments)for(let j=0;j<(r.quantity??0);j++){
    const instrument=c.instrumentPorts?.find(p=>r.role===`instrument-${p.id}`);
    const id=`${r.role}-${j}`,g=geometry(r.role),override=mount.instrumentLengthsMm[id],length=override??instrument?.lengthMm??mount.instrumentDefaultLengthMm!,reference=override!==undefined?mount.instrumentLengthReference!:"blank-length",x=r.role==="instrument-tank"&&tankX!==undefined?tankX:instrumentXs[instrumentIndex++],origin:Vec3=[x,0,0],a:Vec3=[0,0,1];
    const dn=instrument?.dn??g?.dn??Number(r.role.match(/^instrument(\d+)$/)?.[1]),name=`Сгон DN${dn} · ${j+1}`;
    const layout=c.material==="st20"&&g?.wall===undefined&&(g?.dn===undefined||g.dn===dn)
      ?steelCollectorNippleLayout(dn,r.componentId,g?.outerDiameter):undefined;
    const outer=layout?.outerDiameterMm??g?.outerDiameter,wall=layout?.wallThicknessMm??g?.wall;
    let end=(t.main?.outerMm??0)/2+length;
    let outlineShown=false;
    if(positive(length)&&positive(outer)&&positive(wall)&&wall*2<outer){
      const dimensionSource=layout?.source??g?.source;
      if(layout&&!t.assumptions.includes(layout.source))t.assumptions.push(layout.source);
      const b:CollectorBranch={id,componentId:r.componentId??id,name,role:"instrument",portId:id,circuit:0,origin,axis:a,outerMm:outer,innerMm:outer-2*wall,endMm:end,calculatedLengthMm:null,source:`${dimensionSource}; ${override!==undefined?"Размер монтажного шаблона":"Решение пользователя 29.10.2026: длина сгонов"}: ${length} мм, ${reference==="blank-length"?"полная длина заготовки":"выступ от поверхности"}`,joint:mount.joint};
      if(reference==="blank-length"&&t.main)try{const rings=saddleRings(t.main,b);b.endMm=b.endMm-rings.cutLengthMm+length;b.blankLengthMm=length;end=b.endMm;}catch{/* addBranch reports the precise cut failure */}
      if(instrument?.threaded!==false&&[15,20,25,32,40,50].includes(dn)&&t.main)try{
        const rings=saddleRings(t.main,b),free=b.endMm-Math.max(...rings.outer.map(p=>p.reduce((s,v,i)=>s+(v-b.origin[i])*a[i],0)));
        const requestedThread=instrument?.threadLengthMm;
        const threadLength=Math.min(requestedThread??(dn===15?18:20),free-1);
        if(requestedThread!==undefined&&threadLength<requestedThread)t.issues.push(`${id}: длина резьбы ограничена прямым участком сгона.`);
        if(threadLength>2)b.thread={designation:({15:'1/2″',20:'3/4″',25:'1″',32:'1¼″',40:'1½″',50:'2″'} as Record<number,string>)[dn],pitchMm:instrument?.threadPitchMm??25.4/(dn<=20?14:11),lengthMm:threadLength,depthMm:Math.min(.9,wall*.45),source:"Наружная правая резьба. Условный винтовой профиль по параметрам сгона; глубина до 0,9 мм. Производственный профиль и допуски не подтверждены."};
        if(b.thread)b.source+=`; ${b.thread.designation}; ${b.thread.source}`;
      }catch{/* addBranch reports the precise cut failure */}
      addBranch(b,true);
    }else if(t.main&&positive(length)&&positive(g?.outerDiameter)&&g.outerDiameter<=t.main.outerMm){
      const outline=piece(id,g.equipmentId,name,add(origin,mul(a,end-length)),a);
      outline.shape={kind:"tube",outerMm:g.outerDiameter,lengthMm:length};
      outline.fidelity="outline";
      outline.source=`${g.source}; компоновочный наружный контур от касательной к магистрали. Толщина стенки не подтверждена.`;
      t.pieces.push(outline);
      outlineShown=true;
      t.issues.push(`${id}: толщина стенки сгона не подтверждена. Показан наружный контур без врезки.`);
    }else {
      t.pieces.push(piece(id,r.componentId??id,name,add(origin,mul(a,end)),a));
      t.issues.push(`${id}: недостаточно подтверждённых размеров для построения сгона. Показан символ.`);
    }
    const tip=add(origin,mul(a,end));
    const physical=t.branches.find(b=>b.id===id);
    if(positive(length)&&positive(dn))t.ports.push({id,point:tip,axis:a,provisional:true,dn,pn:c.pn,material:c.material,
      connection:instrument?.threaded===false?"weld":"threaded",plane:instrument?.threaded===false?"weld-end":"thread-reference",
      ...(instrument?.threaded!==false?{thread:({15:"G1/2",20:"G3/4",25:"G1",32:"G1¼",40:"G1½",50:"G2"} as Record<number,string>)[dn],gender:"male" as const}:{}),
      ...(instrument?.state==="occupied"&&/^kip-\d+$/.test(instrument.id)?{occupiedBy:"kip"}:{}),
      ...(instrument?.state==="occupied"&&instrument.id==="tank"?{occupiedBy:"tank"}:{}),
      boreMm:physical?.innerMm,source:physical?"Свободный торец сгона коллектора; номинальная база подключения КИП":
        outlineShown?"Расчётный торец наружного контура сгона; толщина стенки не подтверждена":"Расчётный торец сгона; геометрия не подтверждена, показан символ"});
    const plug=row(`${r.role}-plug`);if(plug){
      const p=piece(`${id}-plug`,plug.componentId??`${id}-plug`,`${r.role==="instrument-tank"?"Гайка-заглушка сгона бака":"Резьбовая заглушка"} · DN${dn}.${j+1}`,tip,a);
      if(r.role==="instrument-tank"&&dn===20){const cap=tankModels.assets.cap20;p.rotation=[0,0,0];p.shape={kind:"mesh",meshUrl:cap.meshUrl,modelHash:cap.sourceHash,meshBounds:cap.bounds as [number,number,number,number,number,number],modelPosition:cap.position as Vec3,modelRotation:cap.rotation as Vec3};p.fidelity="cad";p.source=`${cap.source}; сетка DN20, номинальное навинчивание 10 мм. Материал и PN — по выбранной позиции BOM.`;}
      else if(r.role==="instrument-tank"){p.position=add(tip,[0,0,-10]);p.shape={kind:"hex-cap",lengthMm:24,outerMm:(g?.outerDiameter??dn+9)+12.5,innerMm:(g?.outerDiameter??dn+9)+.5};p.fidelity="outline";p.source="Компоновочная гайка-заглушка по DN сгона; точные размеры шестигранника, высоты и глубина навинчивания требуют проверки.";t.issues.push(`${id}-plug: показана компоновочная гайка-заглушка, её габариты не подтверждены.`);}
      else t.issues.push(`${id}-plug: не подтверждены габариты и глубина навинчивания заглушки; показан символ`);
      t.pieces.push(p);
    }
  }
  return finishCollectorTemplate(t);
}

export function moveCollectorBranchX(t:CollectorTemplate,portId:string,x:number):CollectorTemplate {
  const copy=structuredClone(t),port=copy.ports.find(p=>p.id===portId);if(!port)return t;
  const dx=x-port.point[0],root=`branch-${portId}`;port.point[0]=x;
  for(const b of copy.branches)if(b.id===root)b.origin[0]+=dx;
  for(const p of copy.pieces)if(p.id===root||p.id.startsWith(root+"-"))p.position[0]+=dx;
  return finishCollectorTemplate(copy);
}
/** Extend direct branches by the collector displacement, keeping their terminal fittings seated. */
export function extendCollectorBranches(t: CollectorTemplate, pumpIds: string[], outwardMm: number): CollectorTemplate {
  const ids = new Set(pumpIds);
  const branches = t.branches.filter(b => b.role === "branch" && ids.has(b.portId));
  if (!branches.length || !(outwardMm > 0)) return t;
  const shifts = new Map(branches.map(b => [b.portId,mul(b.axis,outwardMm)]));
  const movedPieces = new Map(branches.flatMap(b => ["weldFlange","looseFlange","collar","threadEnd"].map(role =>
    [b.id + "-" + role,shifts.get(b.portId)!] as const)));
  return finishCollectorTemplate({...t,
    branches:t.branches.map(b => shifts.has(b.portId) ? {...b,endMm:b.endMm+outwardMm,calculatedLengthMm:b.calculatedLengthMm === null ? null : b.calculatedLengthMm+outwardMm,
      ...(b.blankLengthMm && t.pieces.some(p => p.id === b.id+"-threadEnd") ? {blankLengthMm:b.blankLengthMm+outwardMm} : {})} : b),
    ports:t.ports.map(p => shifts.has(p.id) ? {...p,point:add(p.point,shifts.get(p.id)!)} : p),
    pieces:t.pieces.map(p => movedPieces.has(p.id) ? {...p,position:add(p.position,movedPieces.get(p.id)!)} : p)});
}

/** Transfer the branch termination to the armature end of a welded elevation insertion. */
export function exposeCollectorWeld(t: CollectorTemplate, portId: string, trimMm = 0, fittings?: ElevationInsertionFittings): CollectorTemplate {
  const branch = t.branches.find(b => b.role === "branch" && b.portId === portId);
  if (!branch) return t;
  const root = branch.id;
  const ends = new Set(["weldFlange", "looseFlange", "collar", "threadEnd"].map(kind => root + "-" + kind));
  if (trimMm < 0 || trimMm > 0 && !(t.main && trimMm < branch.endMm - t.main.outerMm / 2)) return t;
  const endMm = branch.endMm - trimMm;
  const tip = add(branch.origin, mul(branch.axis, endMm));
  const plain = branch.blankLengthMm && fittings?.connection === "threaded" && t.main &&
    fittings.pipe.componentId && positive(fittings.outerDiameterMm) && positive(fittings.innerDiameterMm)
    ? { componentId:fittings.pipe.componentId, outerMm:fittings.outerDiameterMm, innerMm:fittings.innerDiameterMm,
        blankLengthMm:endMm - saddleStartMm(t.main.outerMm, fittings.outerDiameterMm, branch.origin[2]), source:fittings.pipe.source } : {};
  return finishCollectorTemplate({...t, pieces: t.pieces.filter(p => !ends.has(p.id)),
    branches: t.branches.map(b => b === branch ? {...b, ...plain, endMm, calculatedLengthMm:b.calculatedLengthMm === null ? null : b.calculatedLengthMm - trimMm} : b),
    issues: t.issues.filter(issue => !issue.startsWith(root + ":")),
    ports: t.ports.map(port => port.id === portId ? {...port, point:tip, boreMm:plain.innerMm ?? branch.innerMm, connection:"weld", plane:"weld-end", purpose:"weld"} : port)});
}
export function applyCollectorTemplate(c:Component,t:CollectorTemplate):Component {
  return {...c,collector:{template:t,hiddenPieceIds:c.collector?.hiddenPieceIds.filter(id=>id==="main"||t.branches.some(b=>b.id===id)||t.pieces.some(p=>p.id===id))??[],selectedPieceId:c.collector?.selectedPieceId,manualGeometry:c.collector?.manualGeometry,pieceOpacities:c.collector?.pieceOpacities},
    ports:t.ports,bounds:t.bounds,sourceNote:[...t.assumptions,...t.issues].join("\n"),parameters:{...c.parameters,...(t.main?{length:t.main.lengthMm,diameter:t.main.outerMm,wallThickness:(t.main.outerMm-t.main.innerMm)/2}:{})}};
}

export function buildCollectorTemplate(...args: Parameters<typeof coreBuildCollectorTemplate>): ReturnType<typeof coreBuildCollectorTemplate> {
  return engineeringOperation("buildCollectorTemplate", coreBuildCollectorTemplate, args);
}

registerOperation("buildCollectorTemplate", ["card","data","pumps","side","savedMount","pumpBranchOrientation"], coreBuildCollectorTemplate);
