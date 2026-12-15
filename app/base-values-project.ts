import { cabinetSizeLabel } from "./control-cabinet-dimensions";
import { DEFAULT_FRAME_BASE_VALUES, frameBaseValues } from "./frame-base-values";
import { laborBaseValues } from "./labor-base-values";
import { electricalBaseValues } from "./electrical-base-values";
import { assemblyMarkupCoefficient } from "./markup-base-values";
import { BASE_SECTIONS, FLANGE_FACE_TO_PIPE_END_LABEL, baseEqual, baseFlangeFaceToPipeEndMm, collectorNippleRules, legacyBaseSnapshot, spacingForPump, velocityRulesFor, type AppliedBaseValues, type BaseSection } from "./base-values";
import { collectorRuleSet, describeNippleRules } from "./collector-nipple-rules";
import { isChannelPaintingRate } from "./channel-painting";
import type { ProjectConfig, SettingsEntity, SpecEntity } from "./project-config";
import type { CollectorsEntity } from "./collector-project";

export type BaseChange = { section:BaseSection; label:string; before:string; after:string; unit:string; impact:string; manual:boolean };
const show=(v:unknown)=>v===null||v===undefined?"Не задано":typeof v==="object"?JSON.stringify(v):String(v);
export function projectBaseChanges(project:ProjectConfig, latest:AppliedBaseValues):BaseChange[] {
  const settings=project.entities["station-settings"] as SettingsEntity, old=settings.baseValues??legacyBaseSnapshot(), changes:BaseChange[]=[];
  const add=(section:BaseSection,label:string,before:unknown,after:unknown,unit:string,impact:string,manual=false)=>{if(!baseEqual(before,after))changes.push({section,label,before:show(before),after:show(after),unit,impact,manual});};
  for(const key of ["usdRate","cnyRate"] as const)if(old.values.financial[key]!==latest.values.financial[key])add("financial",key==="usdRate"?"USD/RUB":"CNY/RUB",settings[key],latest.values.financial[key],"₽/ед.","Закупочная стоимость насосов",settings[key]!==old.values.financial[key]);
  for(const key of new Set([...Object.keys(old.values.financial.discounts),...Object.keys(latest.values.financial.discounts)]))if(old.values.financial.discounts[key]!==latest.values.financial.discounts[key])add("financial",`Скидка ${key}`,settings.manufacturerDiscounts[key],latest.values.financial.discounts[key],"%","Стоимость насосов с прайс-листовой ценой",settings.manufacturerDiscounts[key]!==old.values.financial.discounts[key]);
  for(const [index,id] of ["system-input","system-input-2"].entries()) {
    if(index===1&&settings.stationType!=="combined"&&!(settings.stationType==="fire"&&settings.jockeyPump))continue;
    const input=project.entities[id];if(input?.kind!=="input"||!input.selectedPumpId)continue;
    const before=spacingForPump(old.values,input.selectedPumpId,Boolean(index)),after=spacingForPump(latest.values,input.selectedPumpId,Boolean(index));
    if(!baseEqual([before.spacing,before.radius,before.status],[after.spacing,after.radius,after.status])) {
      const collectors=project.entities["station-collectors"] as CollectorsEntity;
      for(const side of ["suction","discharge"] as const){const card=collectors[side];add("spacing",`${side==="suction"?"Всас":"Напор"}, контур ${index+1}: шаг / R / статус`,[index?card.spacing2:card.spacing1,before.radius,before.status],[after.spacing,after.radius,after.status],"мм","Геометрия, длина, стоимость коллектора и компоновка",Boolean(index?card.spacing2Manual:card.spacing1Manual));}
    }
  }
  for(const key of ["aisi304","st20"] as const)add("welding",`Сварка ${key}`,old.values.welding[key],latest.values.welding[key],"₽/м","Стоимость сварки коллекторов");
  const oldThreads=old.values.welding.threadCutting??[],newThreads=latest.values.welding.threadCutting??[];
  for(const id of new Set([...oldThreads,...newThreads].map(row=>row.id))){const before=oldThreads.find(r=>r.id===id),after=newThreads.find(r=>r.id===id),row=after??before!;add("welding",`Нарезка резьбы ${row.material==="aisi304"?"AISI304":"Ст20"} DN${row.dn} ${row.thread}`,before?.pricePerEnd,after?.pricePerEnd,"₽/конец","Стоимость нарезки; готовая резьбовая деталь не тарифицируется повторно");add("welding",`Условия нарезки DN${row.dn} ${row.material}`,before&&{priceKind:before.priceKind,source:before.source,note:before.note,date:before.date},after&&{priceKind:after.priceKind,source:after.source,note:after.note,date:after.date},"","Применимость и достоверность тарифа");}
  add("velocity", "Скорости в коллекторах", velocityRulesFor(old.values, "collectors"), velocityRulesFor(latest.values, "collectors"), "м/с", "Автоподбор DN коллектора и проверка скорости");
  add("velocity", "Скорости в арматуре", velocityRulesFor(old.values, "valves"), velocityRulesFor(latest.values, "valves"), "м/с", "Автоподбор DN арматуры и проверка скорости");
  for(const row of latest.values.painting){const prior=old.values.painting.find(p=>p.id===row.id),channel=isChannelPaintingRate(row);add("painting",channel?`Окраска швеллера ${row.profile}`:`Окраска Ст20 DN${row.dn}`,prior?.pricePerMeter,row.pricePerMeter,"₽/м",channel?"Стоимость окраски швеллерной рамы":"Стоимость окраски коллекторов");}
  const oldProducts={hoseLengthMm:old.values.preferences.hoseLengthMm,rules:old.values.preferences.rules},newProducts={hoseLengthMm:latest.values.preferences.hoseLengthMm,rules:latest.values.preferences.rules};
  if(!baseEqual(oldProducts,newProducts))add("preferences","Предпочтительные изделия и подводка",oldProducts,newProducts,"","Подбор совместимых комплектующих",Boolean(Object.keys(settings.hydraulicOptions?.products??{}).length||settings.hydraulicOptions?.hoseLengthMm));
  const oldCabinetSize=old.values.preferences.cabinetSize, newCabinetSize=latest.values.preferences.cabinetSize;
  add("preferences", "Стандартные габариты ШУ",
    oldCabinetSize ? cabinetSizeLabel(oldCabinetSize) : "Автоподбор",
    newCabinetSize ? cabinetSizeLabel(newCabinetSize) : "Автоподбор", "", "Шкаф и компоновка установки", Boolean(settings.cabinetSize));
  const beforeNipples=collectorNippleRules(old.values),afterNipples=collectorNippleRules(latest.values);
  if(!baseEqual(collectorRuleSet(beforeNipples),collectorRuleSet(afterNipples)))add("preferences","Настройки коллекторов",describeNippleRules(beforeNipples),describeNippleRules(afterNipples),"","Состав, длины, резьба, сварка, стоимость и 3D коллекторов");
  add("preferences", FLANGE_FACE_TO_PIPE_END_LABEL, baseFlangeFaceToPipeEndMm(old.values), baseFlangeFaceToPipeEndMm(latest.values), "мм", "Посадка приварных фланцев коллекторов и длина трубы во вставках");
  add("preferences","Рама: минимальный зазор между швеллерами",(old.values.preferences.frame??DEFAULT_FRAME_BASE_VALUES).verticalMinClearGapMm,(latest.values.preferences.frame??DEFAULT_FRAME_BASE_VALUES).verticalMinClearGapMm,"мм","Компоновка насосов, опор, стоек и длина рамы");
  add("preferences","Рама: коэффициент ширины",frameBaseValues(old.values.preferences.frame).verticalWidthFactor,frameBaseValues(latest.values.preferences.frame).verticalWidthFactor,"","Ширина рамы вертикальных многоступенчатых насосов, масса и стоимость");
  add("preferences","Рама: смещение вертикальных насосов к всасыванию",frameBaseValues(old.values.preferences.frame).verticalPumpSuctionOffsetMm,frameBaseValues(latest.values.preferences.frame).verticalPumpSuctionOffsetMm,"мм","Положение насосов, монтажных отверстий, крепежа и трубопроводов");
  const oldFrame = frameBaseValues(old.values.preferences.frame), newFrame = frameBaseValues(latest.values.preferences.frame);
  add("preferences","Рама: от оси крепления стойки ШУ до поперечного швеллера",oldFrame.verticalStandHoleClearanceMm,newFrame.verticalStandHoleClearanceMm,"мм","Положение стоек ШУ и С-профилей");
  add("preferences","Рама: просвет между швеллерами насоса и бака",oldFrame.verticalTankChannelGapMm,newFrame.verticalTankChannelGapMm,"мм","Положение бака и длина рамы");
  const oldLabor=laborBaseValues(old.values.preferences.labor),newLabor=laborBaseValues(latest.values.preferences.labor);
  const oldElectrical = electricalBaseValues(old.values.preferences.electrical), newElectrical = electricalBaseValues(latest.values.preferences.electrical);
  add("preferences", "Запас по току насоса", oldElectrical.currentReserveA, newElectrical.currentReserveA, "А", "Сечение силового кабеля");
  add("preferences", "Длина кабеля при ШУ на раме", oldElectrical.frameCableLengthM, newElectrical.frameCableLengthM, "м", "Длина кабеля и гофры на насос");
  for (const row of newElectrical.conduits) {
    const before = oldElectrical.conduits.find(rule => rule.section === row.section);
    add("preferences", "Диаметр кабеля " + row.section, before?.diameterMm, row.diameterMm, "мм", "Таблица соответствия гофры");
    add("preferences", "Гофра для " + row.section, before?.dn, row.dn, "DN", "Типоразмер гофры в электрокомплекте");
  }
  add("preferences","Наценка: коэффициент",assemblyMarkupCoefficient(old.values.preferences.markupCoefficient),assemblyMarkupCoefficient(latest.values.preferences.markupCoefficient),"","Наценка на полную стоимость гидравлики и рамы, итоговая стоимость станции");
  add("preferences","Трудозатраты: коэффициенты по массе насосов",oldLabor.bands,newLabor.bands,"","Трудоёмкость и стоимость сборки установки");
  add("preferences","Трудозатраты: трудоёмкость при K = 1",oldLabor.hoursPerCoefficient,newLabor.hoursPerCoefficient,"чел·ч","Трудоёмкость и стоимость сборки установки");
  add("preferences","Трудозатраты: стоимость 1 чел·ч",oldLabor.hourlyRateRub,newLabor.hourlyRateRub,"₽/чел·ч","Стоимость трудозатрат в спецификации");
  return changes;
}
export function applyProjectBaseUpdate(project:ProjectConfig, latest:AppliedBaseValues, sections:BaseSection[], replaceManual=false):ProjectConfig {
  const next=structuredClone(project),settings=next.entities["station-settings"] as SettingsEntity,old=settings.baseValues??legacyBaseSnapshot();
  const applied=structuredClone(old);
  for(const section of BASE_SECTIONS)if(sections.includes(section)){Object.assign(applied.values,{[section]:structuredClone(latest.values[section])});applied.versions[section]=latest.versions[section];}
  if(sections.includes("financial")) {
    for(const key of ["usdRate","cnyRate"] as const)if(replaceManual||settings[key]===old.values.financial[key])settings[key]=latest.values.financial[key];
    for(const [key,value]of Object.entries(latest.values.financial.discounts))if(replaceManual||settings.manufacturerDiscounts[key]===old.values.financial.discounts[key]||settings.manufacturerDiscounts[key]===undefined)settings.manufacturerDiscounts[key]=value;
  }
  const collectors=next.entities["station-collectors"] as CollectorsEntity;
  if(sections.includes("spacing"))for(const card of [collectors.suction,collectors.discharge]){delete card.spacing1Confirmation;delete card.spacing2Confirmation;if(replaceManual){card.spacing1Manual=false;card.spacing2Manual=false;}}
  if(sections.includes("preferences")) {
    if(replaceManual && old.values.preferences.cabinetSize!==latest.values.preferences.cabinetSize)delete settings.cabinetSize;
    if(!baseEqual(collectorRuleSet(collectorNippleRules(old.values)),collectorRuleSet(collectorNippleRules(latest.values))))for(const card of [collectors.suction,collectors.discharge]){card.status=card.calculation?"stale":"uncalculated";card.database=null;card.databaseStatus="unchecked";card.calculationSourceFingerprint=undefined;}
    if(replaceManual)settings.hydraulicOptions={products:{}};
    else {
      // Preserve explicitly chosen products; automatic selections may be rebuilt
      // only because the user has selected this section for updating.
      settings.hydraulicOptions={...settings.hydraulicOptions,products:{...settings.hydraulicOptions?.products}};
    }
    const spec=next.entities["station-spec"] as SpecEntity;spec.items=spec.items.filter(item=>item.generatedBy!=="hydraulic-options");
  }
  settings.baseValues=applied;
  if(sections.some(s=>["spacing","welding","velocity","painting"].includes(s)))for(const card of [collectors.suction,collectors.discharge]){card.status=card.calculation?"stale":"uncalculated";card.database=null;card.databaseStatus="unchecked";card.currentCatalogVersion=undefined;card.calculationSourceFingerprint=undefined;}
  const spec=next.entities["station-spec"] as SpecEntity;
  spec.synchronization=undefined;
  return next;
}
