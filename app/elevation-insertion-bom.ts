import { flangeKinds, positive, pumpCount, WELD_RATES, type CollectorBomItem, type CollectorCalculation, type CollectorComponent, type CollectorConfiguration } from "./collector-calculations";
import { compatibleWeldDiameters as compatible } from "./collector-threaded-outlets";
import type { ComponentItem, ComponentsDatabase } from "./component-database-types";
import { field, itemDn, itemName, number, price } from "./line-spec-parts";
import { planFlangeBoring, readFlangeBoringRates, type FlangeBoringPolicy } from "./component-flange-boring";
import boringPolicy from "../data/flange-boring-policy.json";
import steelReadyBores from "../data/st20-ready-bore-flanges.json";
import type { ElevationRoute } from "./elevation-route";
import { DEFAULT_FLANGE_FACE_TO_PIPE_END_MM } from "./base-values";
import { threadEndMount } from "./model-editor/thread-end-mount";

type Database = Pick<ComponentsDatabase, "items" | "collectorCatalog">;
type Material = CollectorConfiguration["material"];
type Request = {
  material: Material; pn: number; branchDn: number; valveDn: number; connection: "flanged" | "threaded";
  side: "suction" | "discharge"; circuit: 1 | 2; collectorCalculation?: CollectorCalculation | null;
};
type Stock = { componentId: string | null; name: string; unitPriceRub: number | null; source: string };
export type ElevationEndPiece = Stock & {
  role: "reducer" | "threadEnd" | "weldFlange" | "collar" | "looseFlange";
  lengthMm: number | null; outerDiameterMm: number | null; outletDiameterMm: number | null;
  thicknessMm?: number | null; threadLengthMm?: number | null; thread?: string; targetBoreMm?: number; eccentric?: boolean;
};
export type ElevationBomPart = Stock & { role: string; quantity: number | null; unit: "шт." | "м"; cost: number | null };
export type ElevationInsertionFittings = Omit<Request,"collectorCalculation"> & {
  pipe: Stock; bend: Stock & { stockAngleDeg: number | null; section?: { outerMm: number; innerMm: number } }; bendRadiusMm: number | null;
  outerDiameterMm: number | null; innerDiameterMm: number | null; valveOuterDiameterMm: number | null;
  endLengthMm: number | null; minimumHorizontalPipeMm?: number; endPieces: ElevationEndPiece[]; machining: Stock[]; issues: string[]; bendIssues?: string[];
};
const num = (i: ComponentItem | undefined, re: RegExp) => i ? number(field(i, re)) : null;
const od = (i: ComponentItem | undefined) => num(i, /^(?:Наружный )?диаметр, мм$/i);
const pnOf = (i: ComponentItem) => num(i, /^PN$|^Давление$/i);
const stock = (i: ComponentItem | undefined, label: string): Stock => ({
  componentId: i?.id ?? null, name: i ? itemName(i) : label, unitPriceRub: price(i),
  source: i ? String(field(i, /^Источник цены$|^Источник URL$|^Ссылка$/i) || i.id) : "",
});
const materialOf = (i: ComponentItem) => /AISI\s*304/i.test(i.family) ? "aisi304" : /(?:сталь|ст[.\s]*)\s*20/i.test(i.family) ? "st20" : null;
const componentStock = (v: Database["collectorCatalog"]["components"][number] | undefined, label: string): Stock => ({
  componentId: v?.id ?? null, name: v?.name ?? label, unitPriceRub: positive(v?.price) ? v.price : null, source: v?.source || v?.id || "",
});
const gostRadii: Record<number, Record<number, number>> = {
  1: {15:28,20:29,25:38,32:48,40:57,50:76,65:95,80:114,100:152,125:190,150:229,200:305,250:381,300:457,350:533,400:610,450:686,500:762,600:914,700:1067,800:1219},
  2: {25:38,32:48,40:60,50:75,65:100,80:120,100:150,125:190,150:225,200:300,250:375,300:450,350:525,400:600,500:750,600:900,700:1000,800:1200},
};
// The supplier's ISO 3D series has tabulated radii. D in its 1,5D designation is not the measured OD.
const en3dRadiusByOd: Record<number,number> = {21.3:29,26.9:29,33.7:38,42.4:48,48.3:57,60.3:76,76.1:95,88.9:114,
  114.3:152,139.7:190,168.3:229,219.1:305,273:381,323.9:457,355.6:533,406.4:610,457:686,508:762,610:914,711:1067,813:1219};
function bendGeometry(item: ComponentItem) {
  const name = itemName(item);
  const angle = num(item, /^Угол(?: отвода)?(?:, (?:°|град.*))?$/i)
    ?? number(name.match(/(?:отвод\s+(45|90)(?=[\s°-]))|(?:(45|90)\s*(?:°|гр))/i)?.slice(1).find(Boolean));
  const radius = num(item, /^Радиус(?: изгиба| по оси| отвода)?(?:, мм)?$/i);
  if (radius) return { angle, radius, source: item.id };
  // ГОСТ 17375-2001, tables 1 and 2 (R along centreline).
  const execution = /ГОСТ\s*17375/i.test(name) && name.match(/(?:45|90)-(1|2)-/);
  const dn = itemDn(item);
  if (execution && dn) return { angle, radius: gostRadii[Number(execution[1])]?.[dn] ?? null,
    source: `ГОСТ 17375-2001, таблица ${execution[1]}, DN${dn}; https://dn.ru/storage/certificates/medeks/otvod/gost-17375-2001.pdf` };
  const diameter = od(item);
  if (diameter && /1[.,]5\s*D\b/i.test(name) && /westwerk\.su|EN\s*10253-4/i.test(item.family+" "+name))
    return {angle,radius:en3dRadiusByOd[diameter] ?? null,source:"Сварной отвод 3D, EN 10253-4, размер F для 90°. https://westwerk.su/product/otvod-nerzhavejushhij-90-gr-76-1h2-0-aisi-304-2/; https://entech.rs/PDF/STANDARDS%20DATA%20SHEETS/STAINLESS%20STEEL/EN%2010253-4.pdf"};
  return { angle, radius: null, source: "" };
}

export function elevationInsertionFittings(database: Database, request: Request, pipeFlangeOffsetMm = DEFAULT_FLANGE_FACE_TO_PIPE_END_MM): ElevationInsertionFittings {
  const {collectorCalculation, ...config} = request;
  const {material,pn,branchDn,valveDn,connection,circuit,side} = config;
  const issues: string[] = [], bendIssues: string[] = [], endPieces: ElevationEndPiece[] = [], machining: Stock[] = [];
  const find = (kind: Database["collectorCatalog"]["components"][number]["kind"], dn: number, pipeOd?: number | null) => {
    const options = database.collectorCatalog.components.filter(v => v.kind === kind && v.material === material && v.pn === pn && v.dn === dn);
    const extension = kind === "pipe" && dn === branchDn ? collectorCalculation?.bom.find(v => v.role === `branch${circuit}-extension`) : undefined;
    const pinned = (extension ?? collectorCalculation?.bom.find(v => v.role === `branch${circuit}-${kind}`))?.componentId;
    return options.find(v => v.id === pinned && (!pipeOd || !v.requiredPipeOuterDiameterMm || Math.abs(v.requiredPipeOuterDiameterMm-pipeOd)<.001))
      ?? options.find(v => positive(pipeOd) && positive(v.requiredPipeOuterDiameterMm) && Math.abs(v.requiredPipeOuterDiameterMm-pipeOd)<.001)
      ?? options.find(v => !v.requiredPipeOuterDiameterMm);
  };
  const pipeItem = find("pipe",branchDn), valvePipe = branchDn === valveDn ? pipeItem : find("pipe",valveDn);
  const pipe = componentStock(pipeItem, `Труба DN${branchDn} PN${pn}`);
  const outerDiameterMm = pipeItem?.outerDiameter ?? null, innerDiameterMm = pipeItem?.innerDiameter ?? null;
  const valveOuterDiameterMm = valvePipe?.outerDiameter ?? null;
  if (!positive(outerDiameterMm) || !positive(innerDiameterMm) || innerDiameterMm >= outerDiameterMm) issues.push(`Не определены диаметры трубы DN${branchDn} PN${pn}`);
  const bends = database.items.filter(i => i.catalogId === "отводы" && materialOf(i) === material && itemDn(i) === branchDn && positive(pnOf(i)) && pnOf(i)! >= pn && compatible(od(i),outerDiameterMm))
    .map(item => ({item, ...bendGeometry(item)})).filter(v => v.angle === 45 || v.angle === 90)
    .sort((a,b) => Number(!a.radius)-Number(!b.radius) || a.angle!-b.angle! || Math.abs(od(a.item)!-outerDiameterMm!)-Math.abs(od(b.item)!-outerDiameterMm!) || pnOf(a.item)!-pnOf(b.item)!);
  const selected = bends[0];
  const bendOuter = od(selected?.item), bendWall = num(selected?.item, /^Толщина(?: стенки)?, мм$/i);
  const bend = {...stock(selected?.item, `Отвод 45° DN${branchDn} PN${pn}`), stockAngleDeg: selected?.angle ?? null,
    ...(positive(bendOuter) && positive(bendWall) && 2*bendWall < bendOuter
      ? {section:{outerMm:bendOuter,innerMm:bendOuter-2*bendWall}} : {})};
  if (selected?.source) bend.source = [bend.source,selected.source].join(". ");
  if (!selected) bendIssues.push(`Нет совместимого отвода DN${branchDn} PN${pn} под трубу Ø${outerDiameterMm ?? "?"} мм`);
  else if (!selected.radius) bendIssues.push(`Не подтверждён радиус по оси отвода ${bend.name}`);
  if (material === "aisi304" && /12Х18Н10Т/i.test(bend.name) && !/AISI\s*304/i.test(bend.name))
    bendIssues.push(`В карточке ${bend.componentId} указан сплав 12Х18Н10Т. Требуется подтвердить исполнение AISI304.`);

  const needLarge = Math.max(branchDn,valveDn), needSmall = Math.min(branchDn,valveDn);
  let endOuter = outerDiameterMm;
  if (branchDn !== valveDn) {
    const eccentric = side === "suction";
    const bigOd = branchDn > valveDn ? outerDiameterMm : valveOuterDiameterMm;
    const smallOd = branchDn > valveDn ? valveOuterDiameterMm : outerDiameterMm;
    const small = (i:ComponentItem) => num(i,/^Диаметр меньший, мм$/i);
    const reducer = database.items.filter(i => i.catalogId === "переходы" && materialOf(i) === material && itemDn(i) === needLarge
      && (num(i,/^DN меньший$|^DN2$|^Меньший DN$/i) ?? needSmall) === needSmall && (pnOf(i) ?? 0) >= pn
      && (eccentric ? /[эе]ксцентр/i : /концентр/i).test(i.family) && compatible(od(i),bigOd) && compatible(small(i),smallOd))
      .sort((a,b) => Math.abs(od(a)!-bigOd!)+Math.abs(small(a)!-smallOd!)-Math.abs(od(b)!-bigOd!)-Math.abs(small(b)!-smallOd!) || pnOf(a)!-pnOf(b)!)[0];
    endOuter = branchDn > valveDn ? (reducer ? small(reducer) : null) : od(reducer);
    endPieces.push({...stock(reducer,`Переход DN${needLarge}×${needSmall}`), role:"reducer", eccentric,
      lengthMm:num(reducer,/^(?:(?:Строительная )?Длина(?: перехода| детали)?), мм$/i),
      outerDiameterMm:branchDn > valveDn ? od(reducer) : reducer ? small(reducer) : null, outletDiameterMm:endOuter});
  }
  if (connection === "threaded") {
    const thread = database.items.filter(i => i.catalogId === "сгоны-резьба" && materialOf(i) === material && itemDn(i) === valveDn && (pnOf(i) ?? 0) >= pn
      && field(i,/^Назначение$/i) === "Резьбовой конец вставки" && field(i,/^Исполнение резьбы$|^Резьба$/i) === "НР" && compatible(od(i),endOuter))
      .sort((a,b) => Math.abs(od(a)!-endOuter!)-Math.abs(od(b)!-endOuter!) || pnOf(a)!-pnOf(b)!)[0];
    if (thread && field(thread,/^Неподтверждённые данные$/i)) issues.push(String(field(thread,/^Неподтверждённые данные$/i)));
    const piece = stock(thread,`Сгон резьбовой НР DN${valveDn}`);
    const lengthMm = num(thread,/^Длина, мм$/i);
    const mount = thread && threadEndMount({ id: thread.id, dn: valveDn, lengthMm, threadGender: "male",
      thread: String(field(thread,/^Резьба, дюйм$/i) ?? "").trim().replace(/[”″]/g, '"') || null,
      threadLengthMm: num(thread,/^Длина (?:наружной )?резьбы(?: до сбега)?, мм$/i) }, piece.source);
    endPieces.push({...piece, role:"threadEnd", lengthMm, source:mount?.source ?? piece.source,
      thread:mount?.thread, threadLengthMm:mount?.threadDepthMm ?? null, outerDiameterMm:od(thread), outletDiameterMm:od(thread)});
  } else {
    for (const kind of flangeKinds(material,valveDn,pn)) {
      if (kind !== "collar" && kind !== "weldFlange" && kind !== "looseFlange") continue;
      const component = find(kind,valveDn,endOuter);
      let raw = database.items.find(i => i.id === component?.id);
      let part = componentStock(component,`${{collar:"Воротник",weldFlange:"Фланец приварной",looseFlange:"Фланец свободный"}[kind]} DN${valveDn} PN${pn}`);
      const bore = /^Посадочный диаметр фланца, мм$/i;
      if (kind === "weldFlange" && material === "st20" && positive(endOuter) && (num(raw,bore) ?? 0) <= endOuter) {
        const ref = steelReadyBores.rows.find(r => r.dn === valveDn && r.compatiblePns.includes(pn) && r.supportedPipeOuterDiametersMm.includes(endOuter!));
        const ready = ref && database.items.find(i => i.id === ref.id);
        if (ready && (num(ready,bore) ?? 0) > endOuter) {
          raw = ready;
          part = stock(raw,itemName(raw));
          part.source += `. ${ref.vat}. ${ref.geometryBasis}.`;
        }
      }
      const diameter = num(raw,/^Наружный диаметр (?:борта|фланца), мм$/i);
      const thickness = num(raw,/^Толщина (?:фланца|борта), мм$/i);
      // The approved seating of a reducer against a flange has its own assembly dimension.
      const flangeOffsetMm = branchDn === valveDn ? pipeFlangeOffsetMm : 5;
      const length = kind === "collar" ? num(raw,/^Полная осевая длина воротника, мм$/i) : kind === "weldFlange" ? flangeOffsetMm : 0;
      if (kind === "collar" && raw) {
        const stem = od(raw) ?? number(itemName(raw).match(/\(\s*(\d+(?:[.,]\d+)?)\s*[xх×]/i)?.[1]);
        if (!compatible(stem,endOuter)) issues.push(`Не подтверждён сварной стык воротника Ø${stem ?? "?"} с трубой Ø${endOuter ?? "?"} мм.`);
      }
      let targetBoreMm: number | undefined;
      if (kind === "weldFlange" && part.componentId) {
        const result = planFlangeBoring({side:"right",flangeId:part.componentId,dn:valveDn,pn,material,originalBoreMm:num(raw,bore),
          baseOuterDiameterMm:endOuter,originalSource:part.source,baseSource:branchDn === valveDn ? pipe.source : endPieces[0]?.source},
          boringPolicy as FlangeBoringPolicy,readFlangeBoringRates(database));
        issues.push(...result.warnings);
        if (result.operation) {
          targetBoreMm = result.operation.targetBoreMm ?? undefined;
          machining.push({componentId:result.operation.rateId,name:`Расточка фланца DN${valveDn}`,source:result.operation.source,unitPriceRub:result.operation.unitPrice});
        }
      }
      endPieces.push({...part,role:kind,lengthMm:length,outerDiameterMm:diameter,outletDiameterMm:diameter,thicknessMm:thickness,...(targetBoreMm ? {targetBoreMm} : {})});
    }
  }
  for (const piece of endPieces) {
    if (!piece.componentId) issues.push(`Нет совместимой детали: ${piece.name}`);
    else if (piece.lengthMm === null) issues.push(`Неизвестна осевая длина: ${piece.name}`);
  }
  const endLengthMm = endPieces.every(p => p.componentId && p.lengthMm !== null) ? endPieces.reduce((l,p) => l+p.lengthMm!,0) : null;
  // A plate flange slides over straight stock. A reducer seats directly in the flange under the existing ready-bore rule.
  const directFlange = endPieces[0]?.role === "weldFlange" ? endPieces[0] : undefined;
  if (directFlange) {
    const { thicknessMm, lengthMm } = directFlange;
    if (!positive(thicknessMm)) issues.push(`Неизвестна толщина для посадки фланца ${directFlange.name}`);
    else if (lengthMm !== null && lengthMm > thicknessMm) issues.push(`Расстояние от зеркала ${directFlange.name} до торца трубы ${lengthMm} мм превышает толщину фланца ${thicknessMm} мм.`);
  }
  const minimumHorizontalPipeMm = directFlange?.thicknessMm && directFlange.lengthMm !== null
    ? Math.max(0,directFlange.thicknessMm - directFlange.lengthMm) : 0;
  return {...config,pipe,bend,bendRadiusMm:selected?.radius ?? null,outerDiameterMm,innerDiameterMm,valveOuterDiameterMm,
    endLengthMm,minimumHorizontalPipeMm,endPieces,machining,issues:[...issues,...bendIssues],bendIssues};
}

/** Quantities and money are for one physical insertion; the station row owns the pump count. */
export function elevationInsertionBom(f: ElevationInsertionFittings, route: ElevationRoute, database: Database) {
  const hasBends = Math.abs(route.deltaZMm) > 0.001;
  const issues = f.issues.filter(issue => hasBends || !f.bendIssues?.includes(issue)), parts: ElevationBomPart[] = [];
  if (route.issue) issues.push(route.issue);
  if (route.horizontalPipeMm + .01 < (f.minimumHorizontalPipeMm ?? 0))
    issues.push(`Для посадки приварного фланца требуется прямой участок не менее ${f.minimumHorizontalPipeMm} мм.`);
  const add = (role: string, part: Stock, quantity: number | null, unit: ElevationBomPart["unit"]) => {
    const cost = quantity !== null && positive(part.unitPriceRub) ? quantity * part.unitPriceRub : null;
    if (!positive(part.unitPriceRub)) issues.push(`Нет цены: ${part.name}`);
    parts.push({...part,role,quantity,unit,cost});
  };
  const angle = route.angleDeg.toLocaleString("ru-RU",{maximumFractionDigits:2});
  if (hasBends) {
    const cut = f.bend.stockAngleDeg === 90;
    const source = cut ? "Одна заготовка 90° на два отвода" : "Два каталожных отвода 45°";
    const trim = route.angleDeg < 45-1e-6 ? `Обрезать каждый до ${angle}°` : "По 45° на входе и выходе";
    add("bends",{...f.bend,name:`Отводы ${angle}° (2 шт.) — ${f.bend.name}`,source:`${source}. ${trim}. ${f.bend.source}`},cut ? 1 : 2,"шт.");
  }
  const pipeRow = (role: string, name: string, length: number) => {
    if (length > 1e-6) add(role,{...f.pipe,name:`${name} — ${f.pipe.name}`},length / 1000,"м");
  };
  pipeRow("diagonal-pipe","Наклонный участок",route.diagonalMm);
  pipeRow("horizontal-pipe","Горизонтальный участок",route.horizontalPipeMm);
  for (const end of f.endPieces) add(end.role,end,1,"шт.");
  for (const work of f.machining) add("flange-boring",work,1,"шт.");

  const weldRate = (database.collectorCatalog.weldRates ?? WELD_RATES)[f.material];
  const weld = (role: string, name: string, diameter: number | null) => {
    const quantity = positive(diameter) && !route.issue ? 2 * Math.PI * diameter / 1000 : null;
    add(role,{name:`Сварка — ${name}`,componentId:null,unitPriceRub:weldRate,
      source:`1 стык, 2πD, наружный Ø${diameter ?? "?"} мм. Тариф сварки конструктора (${f.material === "st20" ? "СТ20" : "AISI304"}).`},quantity,"м");
  };
  if (hasBends) {
    weld("weld-stub","патрубок коллектора / первый отвод",f.outerDiameterMm);
    if (route.diagonalMm > 1e-6) {
      weld("weld-diagonal-in","первый отвод / наклонная труба",f.outerDiameterMm);
      weld("weld-diagonal-out","наклонная труба / второй отвод",f.outerDiameterMm);
    } else weld("weld-elbow-pair","первый / второй отвод",f.outerDiameterMm);
  }
  if (route.horizontalPipeMm > 1e-6) weld("weld-straight",`${hasBends ? "второй отвод" : "патрубок коллектора"} / горизонтальная труба`,f.outerDiameterMm);
  let diameter = f.outerDiameterMm;
  for (const end of f.endPieces) {
    if (end.role === "looseFlange") continue;
    weld(`weld-${end.role}`,`присоединение детали «${end.name}»`,diameter);
    if (end.role === "reducer") diameter = end.outletDiameterMm;
  }
  if (f.material === "st20") {
    const paint = (role: string, dn: number, name: string, length: number | null) => {
      if (length === 0) return;
      const options = database.collectorCatalog.paintingRates?.filter(p => p.material === f.material && p.dn === dn) ?? [];
      const rate = options.length === 1 ? options[0] : null;
      if (rate) issues.push(...rate.warnings);
      add(role,{name:`Окраска СТ20 DN${dn} — ${name}`,componentId:rate?.id ?? null,
        source:rate?.source ?? "",unitPriceRub:rate?.source?.trim() && !rate.warnings.length ? rate.pricePerMeter : null},
        length !== null && !route.issue ? length / 1000 : null,"м");
    };
    paint("painting",f.branchDn,"труба и отводы",route.horizontalPipeMm + route.diagonalMm + 2 * route.radiusMm * route.angleDeg * Math.PI / 180);
    for (const end of f.endPieces) {
      if (end.role === "reducer") paint("painting-reducer",Math.max(f.branchDn,f.valveDn),"переход",end.lengthMm);
      if (end.role === "threadEnd") paint("painting-thread",f.valveDn,"резьбовой патрубок",end.lengthMm);
    }
  }
  const price = issues.length || parts.some(p => p.cost === null) ? null : parts.reduce((s,p) => s+p.cost!,0);
  return {parts,price,issues:[...new Set(issues)]};
}

type ThreadedReplacement = { original: CollectorComponent; fittings: ElevationInsertionFittings; cutMm: number };

/** Keep the raw stub and its saddle weld in the collector. The insertion owns the end at the valve. */
export function reallocateElevationCollectorTerminals(calculation: CollectorCalculation, counts: Partial<Record<1|2,number>>, configuration: CollectorConfiguration, trimMm: Partial<Record<1|2,number>> = {}, threaded?: ThreadedReplacement): CollectorCalculation {
  const remaining = new Map<string,number>();
  const pipeMetres = new Map<string,number>();
  const replacementRole = threaded && `branch${threaded.fittings.circuit}`;
  const replaced = threaded ? counts[threaded.fittings.circuit] ?? 0 : 0;
  const replacement = threaded && replaced > 0 ? threaded : undefined;
  const extension = replacement && calculation.bom.find(row => row.role === `${replacementRole}-extension`);
  let intact = 0;
  for (const index of [1,2] as const) {
    const circuit = index === 1 ? configuration.primary : configuration.secondary;
    if (!circuit) continue;
    if (replacement && index === replacement.fittings.circuit) {
      intact = pumpCount(circuit) - replaced;
      const cut = extension?.cutLengthMm ?? 0;
      if (extension) {
        pipeMetres.set(extension.role, intact * cut / 1000);
        remaining.set(`${replacementRole}-thread-weld`, intact);
      }
      pipeMetres.set(`painting-branch${index}`, (intact * ((replacement.original.lengthMm ?? 0) + cut) + replacement.cutMm) / 1000);
      continue;
    }
    if (circuit.connection === "flanged" && positive(counts[index]))
      remaining.set(`branch${index}`,Math.max(0,pumpCount(circuit)-Math.floor(counts[index]!)));
    const original = calculation.branchLengthsMm[index-1];
    if (Number.isFinite(trimMm[index]) && trimMm[index] !== 0 && positive(original) &&
        calculation.bom.some(row => row.role === `branch${index}-pipe` && row.unit === "м")) {
      const metres = Math.max(0,pumpCount(circuit)*original-trimMm[index]!) / 1000;
      pipeMetres.set(`branch${index}-pipe`,metres);
      pipeMetres.set(`painting-branch${index}`,metres);
    }
  }
  if (!remaining.size && !pipeMetres.size) return calculation;
  const welds = calculation.welds.flatMap(w => {
    if (replacement && w.role === `${replacementRole}-joint` && positive(replacement.original.outerDiameter) && positive(replacement.fittings.outerDiameterMm)) {
      const intactOuter = extension ? replacement.fittings.outerDiameterMm : replacement.original.outerDiameter;
      const lengthMm = 1.4 * Math.PI * (intact * intactOuter + replaced * replacement.fittings.outerDiameterMm);
      return [lengthMm === w.lengthMm ? w : {...w, lengthMm, cost:w.cost * (lengthMm / w.lengthMm)}];
    }
    const count = remaining.get(w.role);
    if (count === undefined || count >= w.count) return [w];
    return count > 0 ? [{...w,count,lengthMm:w.lengthMm * count/w.count,cost:w.cost * count/w.count}] : [];
  });
  const weldLengthMm = welds.reduce((s,w) => s+w.lengthMm,0), weldCost = welds.reduce((s,w) => s+w.cost,0);
  let wroteStub = false;
  const bom = calculation.bom.flatMap((row): CollectorBomItem[] => {
    if (row.kind === "welding") return [{...row,quantity:weldLengthMm/1000,cost:weldCost}];
    if (replacement && (row.role === `${replacementRole}-pipe` || row.role === `${replacementRole}-weld-stub`)) {
      if (wroteStub) return [];
      wroteStub = true;
      const end = replacement.original;
      const kept: CollectorBomItem[] = intact > 0 ? [{role:`${replacementRole}-pipe`, kind:"threadEnd", componentId:end.id, name:end.name,
        unit:"шт.", quantity:intact, unitPrice:end.price, cost:end.price === null ? null : intact * end.price, source:end.source}] : [];
      const pipe = replacement.fittings.pipe, metres = replacement.cutMm / 1000;
      return [...kept, { role:`${replacementRole}-weld-stub`, componentId:pipe.componentId, kind:"pipe", name:pipe.name,
        unit:"м", quantity:metres, unitPrice:pipe.unitPriceRub, cost:pipe.unitPriceRub === null ? null : metres * pipe.unitPriceRub,
        source:`${pipe.source}. Длина заготовки от седла до сварного стыка вставки.` }];
    }
    const metres = pipeMetres.get(row.role);
    if (row === extension && metres === 0) return [];
    if (metres !== undefined && row.quantity !== null && Math.abs(metres-row.quantity) > 1e-9)
      return [{...row,quantity:metres,cost:row.unitPrice === null ? null : row.unitPrice * metres,
        source:`${row.source ?? ""}. Длина патрубков с учётом положения коллектора: ${Number((metres*1000).toFixed(3))} мм суммарно.`}];
    const key = /^(branch[12])-(?:weldFlange|looseFlange|collar)$/.exec(row.role)?.[1];
    const count = key ? remaining.get(key) : undefined;
    if (count === undefined || row.quantity === null || count >= row.quantity) return [row];
    return count > 0 ? [{...row,quantity:count,cost:row.unitPrice === null ? null : row.unitPrice * count}] : [];
  });
  const subtotal = bom.reduce((s,row) => s+(row.cost ?? 0),0);
  const complete = calculation.complete && bom.every(row => row.cost !== null);
  return {...calculation,bom,welds,weldLengthMm,weldCost,subtotal,complete,
    price:!complete || calculation.price === null ? null : calculation.price+(subtotal-calculation.subtotal)};
}
