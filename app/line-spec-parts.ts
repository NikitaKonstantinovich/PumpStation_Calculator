import type { DnEntity, SpecItem, ValveConnection } from "./project-config";
import { flangeKinds, type CollectorCatalog, type CollectorConfiguration } from "./collector-calculations";
import type { AssemblyComponent } from "./suction-catalog";
import fastenerReference from "./suction-fasteners.json";
import { jointFlangeThickness } from "./joint-flange-dimensions";
import { collectorLooseFlangeId } from "./galvanized-insert-flanges";
import { selectGasket, selectFlax, gasketPressures, sealingName, sealingPrice } from "./sealing-selection";
import { stationLineInsertionDesign, selectAutomaticStationInsertion, selectStationInsertion, type InsertionRequirement } from "./station-insertion-selection";
import { insertionPrice } from "./calculated-insertion";
import { jointFastenerLength, m12StudCutLength, minimumStandardBoltLength } from "./joint-fastener-length";
import { insertionEndThickness, pumpFlangeReference } from "./line-joint-stack";

export const field = (item: AssemblyComponent, pattern: RegExp) => item.fields.find(f=>pattern.test(f.headerPath.at(-1)??""))?.value;
export const number = (v:unknown) => Number(String(v??"").replace(",",".").match(/\d+(?:\.\d+)?/)?.[0]) || null;
export const itemDn = (item:AssemblyComponent) => number(field(item,/^DN$/i));
export function price(item?: AssemblyComponent): number | null {
  if (item?.productCard) return item.prices[0]?.amount ?? null;
  const quotes = item?.prices.filter(p => p.currency === "RUB" && /(?:^|\/)\s*цен[аы]/i.test(p.label) && Number.isFinite(p.amount) && p.amount > 0) ?? [];
  const single = quotes.find(p => /(?:\/|\sза\s+)\s*(?:1\s*)?шт/iu.test(p.label));
  if (single) return single.amount;
  const otherUnit = /(?:\/|\sза\s+)\s*(?:\d|кг|килограмм|грамм|тонн|пог\.|м(?:етр\p{L}*)?(?!\p{L})|уп\.?|пачк)|упаков/iu;
  const plain = quotes.find(p => !otherUnit.test(p.label));
  if (plain) return plain.amount;
  for (const quote of quotes) {
    const count = Number(quote.label.match(/(?:\/|\sза\s+)\s*(\d+)\s*шт/iu)?.[1]);
    if (count > 0) return quote.amount / count;
  }
  return null;
}
export const itemName = (item?:AssemblyComponent) => item ? String(field(item,/^Наименование$/i)??item.family) : "";

// Thickness is the sum of all elements captured by this set of bolts.
// null means dimensions are missing; no bolt length may be guessed.
export type JointStack = { gaskets: number; thickness: number | null; flangeThickness?: number | null; holes?: number; fastener?: "bolt" | "stud"; allowStudFallback?: boolean; source?: string; allowance?: string;
  pumpDrilling?: { circle: number; holes: number; pn?: number; holeDiameterMm?: number }; mateCircle?: number; pumpThickness?: number | null;
  pumpSeat?: { diameter: number; washerId?: string; maxProjection?: number } };
/** Shared by station valve hardware and insert pipe sizing. Keeps the same catalogue selection. */
export function selectJointFasteners(database: { items: AssemblyComponent[] }, material: CollectorConfiguration["material"], size: number, pn: number, wafer: boolean | JointStack = false, collarComponentId?: string, weldFlangeComponentId?: string, looseFlangeComponentId?: string) {
  const reference = fastenerReference.find(row => row.dn === size && row.pn === pn);
  if (!reference) return null;
  const diameter = reference.boltDiameter;
  if (typeof wafer === "object" && wafer.pumpDrilling?.holeDiameterMm && diameter >= wafer.pumpDrilling.holeDiameterMm) return null;
  const hardware = database.items.filter(item => item.catalogId === "метизы" && number(field(item, /^Диаметр резьбы, мм$/i)) === diameter);
  const requested: JointStack = typeof wafer === "object" ? wafer : { gaskets: wafer ? 0 : 1, thickness: wafer ? reference.wafer017WLength : 0 };
  const seat = requested.pumpSeat?.diameter === diameter ? requested.pumpSeat : undefined;
  const nut = hardware.find(item => /^Гайка /i.test(itemName(item)));
  const washer = seat?.washerId ? hardware.find(item => item.id === seat.washerId)
    : hardware.find(item => /^Шайба /i.test(itemName(item)) && !/DIN\s*433/i.test(itemName(item)));
  const nutWidth = number(nut && field(nut, /^Ширина, мм$/i)), washerWidth = number(washer && field(washer, /^Ширина, мм$/i));
  // An explicit grip changes thickness, not the confirmed drilling pattern.
  const flange = jointFlangeThickness(database, material, size, pn, collarComponentId, weldFlangeComponentId, looseFlangeComponentId);
  const legacySteel = !weldFlangeComponentId && !flange?.found && material === "st20";
  const flangeThickness = requested.flangeThickness === undefined ? (legacySteel ? 2 * reference.steelFlangeThickness : flange?.thicknessMm ?? null) : requested.flangeThickness;
  const grip = flangeThickness !== null && requested.thickness !== null ? flangeThickness + requested.thickness + requested.gaskets * 2 : null;
  const lengthField = /^Длина (?:болта|шпильки), мм$/i;
  const pick = (fastener: "bolt" | "stud") => {
    const ends = fastener === "stud" ? 2 : 1;
    const length = grip !== null && nutWidth && washerWidth ? jointFastenerLength(grip, nutWidth, washerWidth, ends) : null;
    const minimumLength = length !== null && fastener === "bolt" ? minimumStandardBoltLength(length) : length;
    const kind = fastener === "stud" ? /^Шпилька /i : /^Болт /i;
    const candidates = minimumLength !== null ? hardware.filter(item => {
      const available = number(field(item, lengthField));
      const installed = fastener === "stud" ? m12StudCutLength(itemName(item), diameter, available, length) ?? available : available;
      return kind.test(itemName(item)) && available !== null && available >= minimumLength &&
        (seat?.maxProjection === undefined || grip !== null && installed !== null && installed <= grip + ends*seat.maxProjection + .01);
    }).sort((a, b) => number(field(a, lengthField))! - number(field(b, lengthField))!) : [];
    const closest = candidates[0];
    const bolt = (requested.allowStudFallback || fastener === "stud" && seat?.maxProjection !== undefined) && closest ? candidates.find(item => price(item) !== null &&
      (fastener === "stud" || number(field(item,lengthField)) === number(field(closest,lengthField)))) ?? closest : closest;
    return { ends, length, bolt };
  };
  const first = pick(requested.fastener ?? "bolt");
  const useStud = requested.fastener !== "stud" && first.length !== null &&
    (requested.allowStudFallback && price(first.bolt) === null || seat?.maxProjection !== undefined && !first.bolt);
  const stack: JointStack = useStud ? { ...requested, fastener: "stud" } : requested;
  const { ends, length, bolt } = useStud ? pick("stud") : first;
  const standardLength = bolt ? number(field(bolt, lengthField)) : null;
  const studCutLengthMm = stack.fastener === "stud" ? m12StudCutLength(itemName(bolt), diameter, standardLength, length) : null;
  const boltShortfall = length !== null && standardLength !== null && standardLength < length
    ? `Недобор длины болта ${Number((length - standardLength).toFixed(9))} мм принят по проектному допуску до 2 мм от 16.11.2026` : null;
  const holes = stack.source && Number.isInteger(stack.holes) && stack.holes! > 0 && stack.holes! <= 128 ? stack.holes : flange?.holes;
  const physical = stack.pumpDrilling, mateCircle = stack.mateCircle ?? flange?.boltCircle;
  const drillingWarning = physical && mateCircle && Math.abs(physical.circle - mateCircle) > .2
    ? `Сверловка патрубка DN${size}${physical.pn ? " PN"+physical.pn : ""} — ${physical.holes} отв. на Ø${physical.circle} мм, ответный фланец PN${pn} — Ø${mateCircle} мм. Для монтажа требуется согласовать ответный фланец.` : undefined;
  return { reference: holes ? { ...reference, holes } : reference, diameter, nut, washer, nutWidth, washerWidth, stack, ends, flangeThickness, length, bolt,
    standardLength, studCutLengthMm, boltShortfall, drillingWarning,
    warnings: legacySteel || stack.flangeThickness !== undefined ? [] : flange?.warnings ?? [], flangeDimensions: flange?.dimensions ?? [],
    source: [stack.source ?? reference.source, flange?.source, boltShortfall, useStud && `${first.bolt ? "У подходящего болта отсутствует цена за штуку" : "В каталоге отсутствует подходящий болт для этого стыка"}. Подбор шпильки учитывает две гайки, две шайбы и выступ резьбы 5 мм с каждого конца.`,
      studCutLengthMm && `Шпилька М12 DIN 975: отрезок ${studCutLengthMm} мм из заготовки ${standardLength} мм.`].filter(Boolean).join("; ") };
}
export function lineSpecParts(rows: SpecItem[], section: "suction" | "discharge", fingerprint: string, collector: CollectorConfiguration, database: { items: AssemblyComponent[] }, catalog: CollectorCatalog, designs: DnEntity["insertionDesigns"] = {}, automaticInsertions = false, checkPressure = true) {
  const reducerGeometry: "concentric" | "eccentric" = section === "discharge" ? "concentric" : "eccentric";
  const add=(role:string,name:string,quantity:number,details:string,item?:AssemblyComponent,unit="шт.",fixedPrice?:number,description="",status?:SpecItem["status"])=>{
    const amount=fixedPrice??price(item);
    const row: SpecItem = {position:`${section === "suction" ? "03" : "04"}.${String(30+rows.length).padStart(2,"0")}`,name,quantity:Number(quantity.toFixed(3)),unit,details,price:amount,equipmentId:item?.id,description:description || (item ? `База комплектующих: ${item.id}` : "Точное исполнение или цена отсутствуют в базе — требуется уточнение"),section,technicalStatus:role.endsWith("-error")?"error":status&&status!=="selected"?"unverified":item||fixedPrice!==undefined?"ready":"unverified",status:status??(amount===null?"clarify":"selected"),generatedBy:section === "suction" ? "suction-line" : "discharge-line",assemblyRole:role,sourceFingerprint:fingerprint};
    rows.push(row);
    return row;
  };
  const gasket=(role:string,size:number,pn:number,count:number)=>{
    const item=selectGasket(database.items,size,pn);
    const pressures=item?gasketPressures(item):[],fallback=Boolean(item&&!pressures.includes(pn));
    const warning = !fallback ? "" : checkPressure
      ? `Предупреждение: для DN${size} требуется PN${pn}, выбрана прокладка PN${pressures.join("/")}. ${Math.max(...pressures) < pn ? "PN прокладки ниже требуемого. " : ""}Проверьте размеры и допустимое давление перед применением.`
      : "Предупреждение: проверьте присоединительные размеры прокладки для выбранного фланцевого соединения.";
    add(role,`Прокладка паронитовая DN${size}`,count,`DN${size} · соединение PN${pn}${item?` · ${sealingName(item)} · PN прокладки ${pressures.join("/")}`:" · исполнения этого DN в базе нет"}${warning?` · ⚠ ${warning}`:""}`,item,"шт.",item?sealingPrice(item)??undefined:undefined,warning,fallback?"confirmation":undefined);
  };
  const flaxItem=selectFlax(database.items);
  const flax=(role:string,quantity:number,details:string)=>add(role,"Лён для уплотнения труб",quantity,details,flaxItem,"м",flaxItem?sealingPrice(flaxItem)??undefined:undefined,flaxItem?"Цена за метр из базы уплотнений; расход 0,1 м на резьбовое соединение.":"Цена льна за метр отсутствует в базе — требуется уточнение");
  const flanges=(role:string,size:number,pn:number,count:number,insertion?:SpecItem,end?:"from"|"to")=>{
    const assembly=insertion?.insertionAssembly;
    const side=end ? (end==="from" !== Boolean(assembly?.reversed) ? "left" : "right") : null;
    for(const kind of flangeKinds(collector.material,size,pn)) {
      const supplied=assembly?.snapshot.calculation.bom.filter(part=>part.kind===kind && (!side || part.role.startsWith(`${side}-`))).reduce((sum,part)=>sum+(part.quantity??0),0)??0;
      const remaining=Math.max(0,count-supplied*(insertion?.quantity??0));
      if(!remaining)continue;
      if(kind==="looseFlange"&&insertion){
        const note="Свободные фланцы должны входить в состав и стоимость вставки. Пересчитайте и выгрузите изделие с полным составом.";
        insertion.price=null;insertion.status="clarify";
        if(assembly)insertion.technicalStatus="incomplete";
        insertion.technicalNotes=[...new Set([...(insertion.technicalNotes??[]),note])];
        continue;
      }
      const part=catalog.components.find(x=>x.kind===kind&&x.dn===size&&x.pn===pn&&x.material===collector.material);
      const item=database.items.find(x=>x.id===part?.id);
      add(`${role}-${kind}`,part?.name??`${kind==="collar"?"Воротник":"Фланец"} DN${size}`,remaining,`DN${size} · PN${pn} · ${collector.material==="aisi304"?"AISI 304":"Ст20"}`,item, "шт.",part?.price??undefined);
    }
  };
  const collectorSideThickness = (size: number, pn: number, defaultPair?: number | null) => {
    const ringId = collectorLooseFlangeId(collector, size, pn);
    const pair = ringId || defaultPair === undefined
      ? jointFlangeThickness(database, collector.material, size, pn, undefined, undefined, ringId).thicknessMm : defaultPair;
    return pair === null ? null : pair / 2;
  };
  const fasteners=(role:string,size:number,pn:number,joints:number,wafer: boolean | JointStack = false, atCollector = false)=>{
    const ringId = atCollector ? collectorLooseFlangeId(collector, size, pn) : undefined;
    const selected = selectJointFasteners(database, collector.material, size, pn, wafer, undefined, undefined, ringId);
    if (!selected) {
      const grid = typeof wafer === "object" ? wafer.pumpDrilling : undefined;
      const note = grid?.holeDiameterMm ? `Сверловка насоса ${grid.holes} × Ø${grid.holeDiameterMm} мм на окружности Ø${grid.circle} мм. Требуется согласовать крепёж ответного фланца.` : "Нет таблицы сверловки";
      for (const [key,name] of [["bolts","Болты"],["nuts","Гайки"],["washers","Шайбы"]]) {
        add(`${role}-${key}`, `${name} для фланцев DN${size}`, joints, `DN${size} · PN${pn} · ${note}`, undefined, "компл.");
      }
      return;
    }
    const { reference, diameter, nut, washer, stack, ends, length, bolt, boltShortfall, source, warnings } = selected;
    const count=joints*reference.holes;
    const details=`DN${size} · PN${pn} · ${reference.holes} шт. × ${joints} стыков${length?` · ${boltShortfall ? "расчётная длина" : "длина не менее"} ${length} мм`:" · длину болта уточнить по толщине фланцев и межфланцевых элементов"}${stack.allowance ? ` · ${stack.allowance}` : ""}`;
    const cut = selected.studCutLengthMm;
    const rodName = bolt ? itemName(bolt) : `${stack.fastener === "stud" ? "Шпилька" : "Болт"} М${diameter} для фланцев DN${size}`;
    const rod = add(`${role}-${stack.fastener === "stud" ? "studs" : "bolts"}`, rodName, cut ? count * cut / 1000 : count,
      cut ? `${details} · раскрой: ${count} шт. по ${cut} мм` : details, bolt, cut ? "м" : "шт.", undefined,
      [source,...warnings].join("; "), warnings.length ? "clarify" : undefined);
    if (cut) rod.studCutLengthMm = cut;
    if (stack.pumpThickness && stack.pumpThickness > 0) rod.pumpFlangeThicknessMm=stack.pumpThickness;
    if (selected.drillingWarning) {
      rod.details += " · ⚠ "+selected.drillingWarning;
      rod.technicalNotes=[selected.drillingWarning];
      if (rod.status==="selected") rod.status="confirmation";
    }
    add(`${role}-nuts`,nut?itemName(nut):`Гайка М${diameter}`,count * ends,details,nut,"шт.",undefined,source);
    add(`${role}-washers`,washer?itemName(washer):`Шайба М${diameter}`,count * ends,details,washer,"шт.",undefined,source);
  };
  const insertion=(role:string,name:string,count:number,details:string,need:{fromDn:number;toDn:number;fromConnection:ValveConnection;toConnection:ValveConnection;pn:number;purpose:InsertionRequirement["purpose"];tankConnection?:boolean},fallback?:AssemblyComponent)=>{
    const connection=(dn:number,value:ValveConnection)=>value==="threaded"?"threaded":flangeKinds(collector.material,dn,need.pn).includes("collar")?"collar":"flanged";
    const location=`${section}:${role}`;
    const requirement:InsertionRequirement={location,purpose:need.purpose,material:collector.material,pn:need.pn,
      from:{dn:need.fromDn,connection:connection(need.fromDn,need.fromConnection)},to:{dn:need.toDn,connection:connection(need.toDn,need.toConnection)},
      geometry:need.fromDn===need.toDn?"straight":reducerGeometry,withSensorNipple:!!need.tankConnection,checkPressure,
      ...(need.tankConnection ? {tankConnection:true} : {}),
      design:automaticInsertions?undefined:stationLineInsertionDesign(location, designs[location], need.tankConnection)};
    const selected=automaticInsertions ? selectAutomaticStationInsertion(database.items,requirement) : selectStationInsertion(database.items,requirement);
    const item=selected.item??(automaticInsertions?undefined:fallback);
    const nipple = need.tankConnection ? "боковой сгон DN25 для мембранного бака от 50 л · крайний насос" : "без сгона";
    const row=add(role,selected.item?.family??name,count,`${details} · ${requirement.geometry === "straight" ? "прямая" : requirement.geometry === "concentric" ? "концентрическая" : "эксцентрическая"} вставка · ${nipple}`,item,"шт.",undefined,selected.explanation,"clarify");
    row.insertionRequirement=requirement;
    row.technicalStatus=selected.technicalStatus;
    row.technicalNotes=selected.findings.map(f=>f.message);
    if(selected.item?.calculatedInsertion){
      row.insertionAssembly={snapshot:selected.item.calculatedInsertion,reversed:selected.reversed,accounting:"assembly"};
      row.price=insertionPrice(selected.item.calculatedInsertion);
      row.status=row.technicalStatus==="ready"&&row.price!==null?"selected":"clarify";
      row.details += " · расчётная сборка; вложенный состав учитывается внутри изделия";
    }else{
      row.technicalStatus="unverified";
      if (!automaticInsertions) {
        row.description += fallback ? ` Предварительный вариант: ${fallback.id}. Источник: ${String(field(fallback,/^Источник$/i)??"база комплектующих")}. Цена тела; материал, PN, длина, концы и комплектность требуют проверки; фланцы отдельно.` : " Предварительный узел: изделие не найдено.";
        row.technicalNotes.push(row.description!);
      }
    }
    return row;
  };
  return {
    add, gasket, flax, flanges, fasteners, insertion, reducerGeometry, collectorSideThickness,
    insertionEndThickness: (row: SpecItem, end: "from" | "to", useStampedSeat = false) =>
      insertionEndThickness(row, end, database, { useStampedSeat, revalidateParts: automaticInsertions }),
    pumpFlangeReference: (dn: number, pn: number, insertion?: SpecItem, useStampedSeat = false) =>
      pumpFlangeReference(database, collector.material, dn, pn, insertion, automaticInsertions, useStampedSeat),
  };
}
