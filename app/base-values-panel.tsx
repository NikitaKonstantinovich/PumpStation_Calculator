"use client";
import { useAppNavigationGuard } from "./app-navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BASE_LABELS, BASE_SECTIONS, FLANGE_FACE_TO_PIPE_END_LABEL, LEGACY_FLANGE_FACE_TO_PIPE_END_MM, baseEqual, splitBaseVelocity, validateBaseValues, type BaseSection, type BasePublication, type SplitBaseValues, type VelocityRule } from "./base-values";
import { CABINET_SIZES, cabinetSizeLabel, parseCabinetSize, type CabinetSize } from "./control-cabinet-dimensions";
import { frameBaseValues } from "./frame-base-values";
import { conduitForSection, electricalBaseValues, type ElectricalBaseValues } from "./electrical-base-values";
import { LaborSettingsEditor } from "./labor-settings-editor";
import { MarkupSettingsEditor } from "./markup-settings-editor";
import { researchedThreadCuttingRates } from "./thread-cutting";
import { isChannelPaintingRate } from "./channel-painting";
import { isPipeBasePaintingRate } from "./base-values";
import { CollectorSettingsEditor } from "./collector-nipple-rules-editor";
import { SpacingRuleForm } from "./base-values-spacing-form";
import { spacingNominal } from "./base-values-spacing";
import { EMPTY_PUMP_FILTERS, matchesPumpFilters, type PumpFilterValues } from "./pump-filters";
import { PumpFilterFields } from "./pump-filter-fields";
import { CheckboxFilter } from "./checkbox-filter";
import { hydraulicOptionCatalog } from "./hydraulic-option-assembly";
import { hydraulicProductKind, hydraulicProductName } from "./hydraulic-option-selection";
import type { AssemblyComponent } from "./suction-catalog";
import type { AccountUser } from "./user-types";
import "./base-values.css";

type AdminState={manufacturers:string[];revision:number;draft:SplitBaseValues;draftAuthor:string;updatedAt:string;active:BasePublication;history:Array<Omit<BasePublication,"values">>};
type Row=Record<string,unknown>;
type Column={key:string;label:string;type?:"number"|"date"|"textarea";nullable?:boolean;readOnly?:boolean;options?:string[];min?:number;max?:number;step?:number};
const labels:Record<string,string>={listed:"Прайс (уточняется)",from:"Цена от",vertical_multistage:"Вертикальный многоступенчатый",inline:"Одноступенчатый inline",confirmed:"Подтверждено",conditional:"Условно",missing:"Нет габаритов",all:"Все типы",true:"Да",false:"Нет",auto:"По оборудованию",occupied:"Занят оборудованием",capped:"С резьбовой заглушкой",open:"Открыт",instrument:"Приборы КИП",reserve:"Резерв",on:"Включён",off:"Выключен",utility:"Хозяйственная",fire:"Пожарная",combined:"Совмещённая",smart:"Smart",suction:"Всас",discharge:"Напор",tank:"Мембранный бак",transducer:"Преобразователь давления",plug:"Заглушка",separator:"Разделительный затвор"};
const valueText=(v:unknown)=>v===null||v===undefined?"":Array.isArray(v)?v.join("\n"):String(v);
function EditTable({rows,columns,onChange,onDelete}:{rows:Row[];columns:Column[];onChange:(index:number,key:string,value:unknown)=>void;onDelete?:(index:number)=>void}) {
  return <div className="base-table-scroll"><table className="base-table"><thead><tr>{columns.map(c=><th key={c.key}>{c.label}</th>)}{onDelete&&<th>Действие</th>}</tr></thead><tbody>{rows.map((row,index)=><tr key={String(row.id??index)}>{columns.map(c=><td key={c.key}>{(c.readOnly||Array.isArray(row.readOnlyCells)&&row.readOnlyCells.includes(c.key))?<span>{valueText(row[c.key])||"—"}</span>:c.options?<select aria-label={`${c.label}, строка ${index+1}`} value={valueText(row[c.key])} onChange={e=>onChange(index,c.key,e.target.value)}>{c.options.map(v=><option key={v} value={v}>{c.key==="priceKind"?({listed:"Прайс (уточняется)",from:"Цена от",confirmed:"Подтверждённый тариф",missing:"Нет цены"}[v]??v):labels[v]??v}</option>)}</select>:c.type==="textarea"?<textarea aria-label={`${c.label}, строка ${index+1}`} rows={3} value={valueText(row[c.key])} onChange={e=>onChange(index,c.key,e.target.value)}/>:<input aria-label={`${c.label}, строка ${index+1}`} type={c.type??"text"} step={c.step??"any"} min={c.min} max={c.max} value={valueText(row[c.key])} placeholder={c.nullable?"Не задано":undefined} onChange={e=>onChange(index,c.key,c.type==="number"?(e.target.value===""&&c.nullable?null:e.target.value===""?null:Number(e.target.value)):e.target.value)}/>}</td>)}{onDelete&&<td><button className="button" onClick={()=>onDelete(index)}>Удалить</button></td>}</tr>)}</tbody></table></div>;
}
const fieldLabels:Record<string,string>={electrical:"Сборочный комплект электрики",currentReserveA:"Запас по току насоса, А",frameCableLengthM:"Длина кабеля при ШУ на раме, м",conduits:"Таблица гофры",diameterMm:"Диаметр кабеля, мм",section:"Сечение кабеля",labor:"Трудозатраты",hoursPerCoefficient:"Трудоёмкость при K = 1",hourlyRateRub:"Стоимость 1 чел·ч",bands:"Диапазоны массы",upToKg:"Масса до включительно, кг",coefficient:"Коэффициент K",frame:"Рама",verticalStandHoleClearanceMm:"От оси крепления стойки до поперечного швеллера",verticalTankChannelGapMm:"Между швеллерами насоса и бака",verticalWidthFactor:"Коэффициент ширины рамы",verticalPumpSuctionOffsetMm:"Смещение вертикальных насосов к всасыванию",verticalMinClearGapMm:"Минимальный зазор между швеллерами",threadCutting:"Нарезка резьбы",pricePerEnd:"Цена за конец",priceKind:"Основание цены",material:"Материал",thread:"Резьба",...BASE_LABELS,usdRate:"USD/RUB",cnyRate:"CNY/RUB",discounts:"Скидки",date:"Дата",aisi304:"AISI304",st20:"Ст20",note:"Примечание",rules:"Правила",manufacturer:"Производитель",type:"Тип",series:"Серия",nominalFlow:"Номинальная подача",inletDn:"DN вход",outletDn:"DN выход",powerMin:"Мощность от",powerMax:"Мощность до",spacing:"Межосевой шаг",radius:"Вылет R",source:"Источник",status:"Подтверждение",execution:"Применимость",modelId:"Исполнение",modelIds:"Модели",fromDn:"DN от",toDn:"DN до",limit:"Предел скорости",pricePerMeter:"Тариф окраски",hoseLengthMm:"Подводка бака",stationType:"Тип станции",side:"Сторона",role:"Назначение",productIds:"Изделия по приоритету",collectorNipples:"Настройки коллекторов",combinations:"Комбинации",suctionDn15:"Всасывающий, DN15",dischargeDn15:"Напорный AISI304, один контур, DN15",dischargeSt20OrTwoCircuitsDn15:"Напорный Ст20 или два контура, DN15",dischargeDn20:"Напорный, DN20",version:"Формат",name:"Название",enabled:"Включено",when:"Условия",outputs:"Сгоны",dn:"DN сгона",quantity:"Количество",lengthMm:"Полная длина",threaded:"Наружная резьба",threadPitchMm:"Шаг резьбы",threadLengthMm:"Длина резьбы",purpose:"Назначение",state:"Состояние",circuits:"Контуры подключений",dnFrom:"DN коллектора от",dnTo:"DN коллектора до",pn:"Давление PN"};
const velocityLabels = { collectors: "Коллекторы", valves: "Арматура" } as const;
const displayPath=(path:string)=>path.split(".").map((part,i)=>{
  if (part === "dn" && path.startsWith("preferences.electrical.")) return "Гофра, DN";
  if (part === "flangeFaceToPipeEndMm") return FLANGE_FACE_TO_PIPE_END_LABEL;
  return i===0?BASE_LABELS[part as BaseSection]??part:/^\d+$/.test(part)?`Строка ${Number(part)+1}`:velocityLabels[part as keyof typeof velocityLabels]??fieldLabels[part]??part;
}).join(" · ");
const diffUnit=(path:string)=>/pricePerEnd/.test(path)?"₽/конец":/collectorNipples/.test(path)?(/lengthMm|threadPitchMm|threadLengthMm/.test(path)?"мм":/quantity/.test(path)?"шт.":""):/usdRate|cnyRate/.test(path)?"₽/ед.":/discounts/.test(path)?"%":/pricePerMeter|welding\.(aisi304|st20)/.test(path)?"₽/м":/radius|\.spacing$|hoseLengthMm|verticalMinClearGapMm|flangeFaceToPipeEndMm/.test(path)?"мм":/\.limit$/.test(path)?"м/с":/powerMin|powerMax/.test(path)?"кВт":/nominalFlow/.test(path)?"м³/ч":"";
function diffRows(before:unknown,after:unknown,path=""):Array<{path:string;before:string;after:string}> {
  if (path === "preferences.flangeFaceToPipeEndMm") {
    if (before === undefined) before = LEGACY_FLANGE_FACE_TO_PIPE_END_MM;
    if (after === undefined) after = LEGACY_FLANGE_FACE_TO_PIPE_END_MM;
  }
  if(baseEqual(before,after))return [];
  if(path==="preferences.electrical" && (before===undefined || after===undefined))
    return diffRows(before ?? electricalBaseValues(), after ?? electricalBaseValues(), path);
  if(path==="spacing.rules"&&Array.isArray(before)&&Array.isArray(after)){
    const previous=new Map(before.map(rule=>[rule.id,rule])),currentIds=new Set(after.map(rule=>rule.id));
    return [
      ...after.flatMap((rule,index)=>diffRows(previous.get(rule.id)??{},rule,`${path}.${index}`)),
      ...before.flatMap((rule,index)=>currentIds.has(rule.id)?[]:diffRows(rule,{},`${path}.${index}`)),
    ];
  }
  if(before&&after&&typeof before==="object"&&typeof after==="object")return [...new Set([...Object.keys(before),...Object.keys(after)])].flatMap(k=>diffRows((before as Row)[k],(after as Row)[k],path?`${path}.${k}`:k));
  return [{path,before:valueText(before)||"Не задано",after:valueText(after)||"Не задано"}];
}
function ElectricalSettingsEditor({ value, onChange }: { value?: ElectricalBaseValues; onChange: (next: ElectricalBaseValues) => void }) {
  const rules = electricalBaseValues(value);
  return <section aria-label="Базовые значения электрики">
    <h2>Сборочный комплект электрики</h2>
    <EditTable rows={[{ currentReserveA: rules.currentReserveA, frameCableLengthM: rules.frameCableLengthM }]} columns={[
      { key: "currentReserveA", label: "Запас к номинальному току насоса, А", type: "number", min: 0 },
      { key: "frameCableLengthM", label: "Кабель на один насос при ШУ на раме, м", type: "number", min: 0 },
    ]} onChange={(_index, key, next) => onChange({ ...rules, [key]: next })}/>
    <h3>Гофра для кабелей</h3>
    <EditTable rows={rules.conduits.map(rule => {
      const larger = rule.dn === null && conduitForSection(rules.conduits, rule.section);
      return { ...rule, automatic: larger ? "DN" + larger.dn + " по " + larger.section : "" };
    })} columns={[
      { key: "section", label: "Сечение кабеля, мм²", readOnly: true },
      { key: "diameterMm", label: "Наружный диаметр кабеля, мм", type: "number", nullable: true, min: 0 },
      { key: "dn", label: "Гофра, DN", type: "number", nullable: true, min: 1, step: 1 },
      { key: "automatic", label: "По ближайшему большему сечению", readOnly: true },
    ]} onChange={(index, key, next) => onChange({ ...rules, conduits: rules.conduits.map((rule, i) => i === index ? { ...rule, [key]: next } : rule) })}/>
  </section>;
}
const velocityColumns: Column[] = [
  { key: "fromDn", label: "DN от", type: "number", min: 1, step: 1 },
  { key: "toDn", label: "DN до включительно", type: "number", nullable: true, min: 1, step: 1 },
  { key: "limit", label: "Предел, м/с", type: "number", min: .01 },
];
function VelocityRanges({ title, description, rows, onChange }: { title: string; description: string; rows: VelocityRule[]; onChange: (rows: VelocityRule[]) => void }) {
  const add = () => {
    const highest = rows.reduce((dn, row) => Math.max(dn, row.toDn ?? row.fromDn), 0);
    onChange([...rows, { fromDn: highest + 1, toDn: null, limit: rows.at(-1)?.limit ?? 2 }]);
  };
  return <section aria-label={title}>
    <h3>{title}</h3>
    <p>{description}</p>
    <EditTable rows={rows} columns={velocityColumns}
      onChange={(index, key, value) => onChange(rows.map((row, i) => i === index ? { ...row, [key]: value } : row))}
      onDelete={index => onChange(rows.filter((_row, i) => i !== index))} />
    <button className="button" onClick={add}>Добавить диапазон</button>
  </section>;
}
export function BaseValuesPanel({actor,onBack}:{actor:AccountUser;onBack:()=>void}) {
  const [state,setState]=useState<AdminState|null>(null),[draft,setDraft]=useState<SplitBaseValues|null>(null),[section,setSection]=useState<BaseSection|"collectorNipples"|"threadCutting"|"frame"|"labor"|"electrical"|"markup">("financial"),[query,setQuery]=useState(""),[groups,setGroups]=useState<string[]>([]),[page,setPage]=useState(0);
  const [spacingFilters,setSpacingFilters]=useState<PumpFilterValues>(EMPTY_PUMP_FILTERS);
  const [error,setError]=useState(""),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false),[review,setReview]=useState(false),[historical,setHistorical]=useState<BasePublication|null>(null);
  const [targetRule,setTargetRule]=useState("");
  const [addingSpacing,setAddingSpacing]=useState(false);
  const [products,setProducts]=useState<Array<{id:string;name:string;kind:string}>>([]),[productsError,setProductsError]=useState("");
  const dirty=Boolean(draft&&state&&!baseEqual(draft,state.draft));
  const refresh=useCallback(async()=>{setBusy(true);try{const r=await fetch("/api/base-values",{cache:"no-store"}),d=await r.json();if(!r.ok)throw new Error(d.error);setState(d);setDraft({...structuredClone(d.draft),financial:{...d.draft.financial,discounts:{...Object.fromEntries((d.manufacturers??[]).map((name:string)=>[name,0])),...d.draft.financial.discounts}}});setError("");setReview(false);}catch(e){setError(e instanceof Error?e.message:"Ошибка загрузки");}finally{setBusy(false);}},[]);
  useEffect(()=>{if(actor.role!=="admin")return;const timer=window.setTimeout(()=>void refresh(),0);return()=>clearTimeout(timer);},[actor.role,refresh]);
  useEffect(()=>{if(actor.role!=="admin")return;let active=true;void fetch("/binding-components.json").then(r=>{if(!r.ok)throw new Error();return r.json();}).then((data:{items:AssemblyComponent[]})=>{if(active)setProducts(hydraulicOptionCatalog(data.items).flatMap(item=>{const kind=hydraulicProductKind(item);return kind?[{id:item.id,name:hydraulicProductName(item),kind}]:[];}));}).catch(()=>{if(active)setProductsError("Не удалось загрузить каталог для выбора предпочтительных изделий. Сохранённые ID сохранены.");});return()=>{active=false;};},[actor.role]);
  useEffect(()=>{if(!dirty)return;const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue="";};window.addEventListener("beforeunload",warn);return()=>window.removeEventListener("beforeunload",warn);},[dirty]);
  const errors=useMemo(()=>draft?validateBaseValues(draft):[],[draft]);
  const diff=useMemo(()=>state&&draft?diffRows(splitBaseVelocity(historical?.values??state.active.values),draft):[],[state,draft,historical]);
  useAppNavigationGuard(dirty);
  if(actor.role!=="admin")return <main className="base-page"><h1>Доступ ограничен</h1><p>Базовые значения доступны только администратору.</p><button className="button" onClick={onBack}>Назад</button></main>;
  const close=()=>{if(!dirty||window.confirm("Есть несохранённые изменения. Закрыть редактор?"))onBack();};
  const patch=(change:(value:SplitBaseValues)=>void)=>setDraft(current=>{if(!current)return current;const next=structuredClone(current);change(next);return next;});
  const save=async(action:"save"|"publish")=>{if(!state||!draft||errors.length)return;setBusy(true);try{const r=await fetch("/api/base-values",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,revision:state.revision,values:draft})}),d=await r.json();if(!r.ok)throw new Error(d.error);setState(d);setDraft(structuredClone(d.draft));if(action==="publish")window.dispatchEvent(new Event("base-values-published"));setNotice(action==="publish"?"Опубликована новая версия. Старые проекты сохраняют свои значения.":"Черновик сохранён. Действующие значения не изменены.");setReview(false);setError("");}catch(e){setError(e instanceof Error?e.message:"Ошибка записи");}finally{setBusy(false);}};
  const matches=(row:unknown)=>JSON.stringify(row).toLocaleLowerCase("ru-RU").includes(query.toLocaleLowerCase("ru-RU"));
  return <main className="base-page"><header className="base-header"><div><p>Администрирование</p><h1>Базовые значения</h1><p>Стандарт для новых проектов. Сохранённые проекты обновляются отдельным действием.</p></div><button className="button" onClick={close}>В рабочее пространство</button></header>
    {error&&<p role="alert" className="base-error">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {!state||!draft?<button className="button" disabled={busy} onClick={()=>void refresh()}>{busy?"Загрузка…":"Повторить загрузку"}</button>:<>
    <div className="base-toolbar"><span>Публикация: {state.active.createdAt} · {state.active.author}</span><b>{dirty?"Есть несохранённые изменения":baseEqual(draft,state.active.values)?"Черновик соответствует публикации":"Сохранённый черновик ещё не опубликован"}</b><button className="button" disabled={busy} onClick={()=>{if(!dirty||window.confirm("Отбросить несохранённые изменения и загрузить серверный черновик?"))void refresh();}}>Обновить</button><button className="button" disabled={busy||!!errors.length||!dirty} onClick={()=>void save("save")}>Сохранить черновик</button><button className="button button--primary" disabled={busy||!!errors.length||baseEqual(draft,state.active.values)} onClick={()=>{setHistorical(null);setReview(true);}}>Проверить и опубликовать</button></div>
    <nav className="base-tabs" aria-label="Разделы базовых значений">{BASE_SECTIONS.map(s=><button key={s} aria-current={section===s?"page":undefined} onClick={()=>{setSection(s);setQuery("");setPage(0);setAddingSpacing(false);}}>{BASE_LABELS[s]}</button>)}<button aria-current={section==="collectorNipples"?"page":undefined} onClick={()=>{setSection("collectorNipples");setQuery("");}}>Настройки коллекторов</button><button aria-current={section==="threadCutting"?"page":undefined} onClick={()=>{setSection("threadCutting");setQuery("");}}>Нарезка резьбы</button><button aria-current={section==="frame"?"page":undefined} onClick={()=>{setSection("frame");setQuery("");}}>Рама</button><button aria-current={section==="electrical"?"page":undefined} onClick={()=>{setSection("electrical");setQuery("");}}>Электрика</button><button aria-current={section==="labor"?"page":undefined} onClick={()=>{setSection("labor");setQuery("");}}>Трудозатраты</button><button aria-current={section==="markup"?"page":undefined} onClick={()=>{setSection("markup");setQuery("");}}>Наценка</button></nav>
    <div className={`base-toolbar${section==="spacing"?" base-spacing-filters":""}`}><label>Поиск<input type="search" value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}} placeholder={section==="spacing"?"Тип, производитель, серия, расход или DN":"Поиск по разделу"}/></label>{section==="spacing"&&<>
      <PumpFilterFields rows={draft.spacing.rules} value={spacingFilters} onChange={value=>{setSpacingFilters(value);setPage(0);}}/>
      <CheckboxFilter label="Межосевое расстояние" allLabel="Все расстояния" value={groups} onChange={value=>{setGroups(value);setPage(0);}} options={[...Array.from({length:Math.max(18,...draft.spacing.rules.map(r=>Math.ceil(((r.spacing??400)-400)/50)+1))},(_,i)=>{const n=400+50*i;return {value:String(n),label:`${n} мм`};}),{value:"missing",label:"Не назначено"}]}/>
    </>}</div>
    {errors.length>0&&<div className="base-error" role="alert"><b>Исправьте перед сохранением:</b><ul>{errors.slice(0,30).map(e=><li key={e}>{e}</li>)}</ul></div>}
    {section==="financial"&&<section><h2>Курсы и скидки</h2><p>Рублей за единицу валюты. Готовые net-цены повторно не дисконтируются.</p><EditTable rows={[draft.financial]} columns={[{key:"usdRate",label:"USD/RUB",type:"number",min:.01,max:10000},{key:"cnyRate",label:"CNY/RUB",type:"number",min:.01,max:10000},{key:"date",label:"Дата актуальности",type:"date"}]} onChange={(_i,k,v)=>patch(d=>Object.assign(d.financial,{[k]:v}))}/><EditTable rows={Object.entries(draft.financial.discounts).filter(([name])=>matches(name)).map(([name,discount])=>({name,discount}))} columns={[{key:"name",label:"Производитель",readOnly:true},{key:"discount",label:"Скидка, %",type:"number",min:0,max:100}]} onChange={(i,_k,v)=>{const keys=Object.keys(draft.financial.discounts).filter(matches);patch(d=>{d.financial.discounts[keys[i]]=v as number;});}}/></section>}
    {section==="markup"&&<MarkupSettingsEditor value={draft.preferences.markupCoefficient} onChange={value=>patch(d=>{d.preferences.markupCoefficient=value;})}/>}
    {section==="electrical"&&<ElectricalSettingsEditor value={draft.preferences.electrical} onChange={electrical=>patch(d=>{d.preferences.electrical=electrical;})}/>}
    {section==="labor"&&<LaborSettingsEditor value={draft.preferences.labor} onChange={labor=>patch(d=>{d.preferences.labor=labor;})}/>}
    {section==="frame"&&<section aria-label="Базовые значения рамы">
      <h2>Рама вертикальных насосов</h2>
      <EditTable rows={[{...frameBaseValues(draft.preferences.frame)}]} columns={[
        {key:"verticalStandHoleClearanceMm",label:"Минимум от оси крепления стойки ШУ до поперечного швеллера, мм",type:"number",min:0,max:10000,step:1},
        {key:"verticalTankChannelGapMm",label:"Минимальный просвет между швеллерами насоса и бака, мм",type:"number",min:0,max:10000,step:1},
      ]} onChange={(_i,key,value)=>patch(d=>{d.preferences.frame={...d.preferences.frame,[key]:value};})}/>
    </section>}
    {section==="collectorNipples"&&<>
      <section aria-label="Посадка приварных фланцев">
        <h2>Посадка приварных фланцев</h2>
        <EditTable rows={[{ flangeFaceToPipeEndMm: draft.preferences.flangeFaceToPipeEndMm === undefined ? LEGACY_FLANGE_FACE_TO_PIPE_END_MM : draft.preferences.flangeFaceToPipeEndMm }]} columns={[
          {key:"flangeFaceToPipeEndMm",label:FLANGE_FACE_TO_PIPE_END_LABEL+", мм",type:"number",min:0,max:1000},
        ]} onChange={(_i,key,value)=>patch(d=>Object.assign(d.preferences,{[key]:value}))}/>
      </section>
      <CollectorSettingsEditor value={draft.preferences.collectorNipples} onChange={value=>patch(d=>{d.preferences.collectorNipples=value;})}/>
    </>}
    {section==="threadCutting"&&<section><h2>Нарезка наружной трубной резьбы</h2><p>DN15–50, до 2″. Цена за один конец трубы; два конца оплачиваются дважды. Для покупной готовой резьбовой детали эта работа повторно не добавляется. Тариф не подтверждает возможность нарезки на выбранной стенке и допустимое давление.</p><p>Для нержавейки найден общий минимум «от 600 ₽», без разбивки по DN. Он сохранён отдельными строками для последующего уточнения. Значения публикуются и обновляются в проектах вместе с разделом «Сварка».</p>{!draft.welding.threadCutting?<button className="button" onClick={()=>patch(d=>{d.welding.threadCutting=researchedThreadCuttingRates();})}>Заполнить по прайсам от 29.10.2026</button>:<EditTable rows={draft.welding.threadCutting.filter(matches).map(r=>({...r,materialLabel:r.material==="aisi304"?"AISI304":"Ст20"})) as unknown as Row[]} columns={[{key:"materialLabel",label:"Материал",readOnly:true},{key:"dn",label:"DN",readOnly:true},{key:"thread",label:"Резьба",readOnly:true},{key:"pricePerEnd",label:"Цена, ₽/конец",type:"number",nullable:true,min:.01},{key:"priceKind",label:"Основание цены",options:["listed","from","confirmed","missing"]},{key:"date",label:"Дата проверки",type:"date"},{key:"source",label:"Источник",type:"textarea"},{key:"note",label:"Условия",type:"textarea"}]} onChange={(i,k,v)=>{const row=draft.welding.threadCutting!.filter(matches)[i];patch(d=>Object.assign(d.welding.threadCutting!.find(r=>r.id===row.id)!,{[k]:v}));}}/>}</section>}
    {section==="welding"&&<section><h2>Сварка</h2><p>Тариф за метр сварного шва. Применяется один раз к суммарной длине швов коллекторов и вставок.</p><EditTable rows={[draft.welding]} columns={[{key:"aisi304",label:"AISI304, ₽/м",type:"number",min:.01},{key:"st20",label:"Ст20, ₽/м",type:"number",min:.01},{key:"date",label:"Дата",type:"date"},{key:"note",label:"Примечание",type:"textarea"}]} onChange={(_i,k,v)=>patch(d=>Object.assign(d.welding,{[k]:v}))}/></section>}
    {section==="velocity"&&<section><h2>Скорости потока</h2><p>Границы DN включены. Пустая верхняя граница распространяет предел на все большие DN.</p>
      <VelocityRanges title={velocityLabels.collectors} description="Пределы для подбора DN и проверки скорости в коллекторе. В конструкторе скорость определяется по внутреннему диаметру трубы."
        rows={draft.velocity.collectors} onChange={rows=>patch(d=>{d.velocity.collectors=rows;})} />
      <VelocityRanges title={velocityLabels.valves} description="Пределы для подбора DN арматуры и проверки скорости по расходу одного рабочего насоса."
        rows={draft.velocity.valves} onChange={rows=>patch(d=>{d.velocity.valves=rows;})} />
    </section>}
    {section==="painting"&&<><section><h2>Окраска труб Ст20</h2><p>Тарифы существующих записей каталога работ. Пустой тариф означает отсутствие цены.</p><EditTable rows={draft.painting.filter(isPipeBasePaintingRate).filter(matches) as unknown as Row[]} columns={[{key:"dn",label:"DN",readOnly:true},{key:"material",label:"Материал",readOnly:true},{key:"pricePerMeter",label:"Тариф, ₽/м",type:"number",nullable:true,min:.01},{key:"date",label:"Дата",type:"date"},{key:"source",label:"Источник",type:"textarea"},{key:"note",label:"Примечание",type:"textarea"}]} onChange={(i,k,v)=>{const row=draft.painting.filter(isPipeBasePaintingRate).filter(matches)[i];patch(d=>Object.assign(d.painting.find(p=>p.id===row.id)!,{[k]:v}));}}/></section>
    <section aria-label="Окраска швеллеров"><h2>Окраска швеллеров</h2><p>Стоимость окраски рамы = суммарная длина заготовок × тариф выбранного швеллера. Цены задаются отдельно для каждого типоразмера, в ₽/м.</p><EditTable rows={draft.painting.filter(isChannelPaintingRate).filter(matches) as unknown as Row[]} columns={[{key:"profile",label:"Швеллер",readOnly:true},{key:"pricePerMeter",label:"Тариф, ₽/м",type:"number",nullable:true,min:.01},{key:"date",label:"Дата",type:"date"},{key:"source",label:"Источник",type:"textarea"},{key:"note",label:"Примечание",type:"textarea"}]} onChange={(i,k,v)=>{const row=draft.painting.filter(isChannelPaintingRate).filter(matches)[i];patch(d=>Object.assign(d.painting.find(p=>p.id===row.id)!,{[k]:v}));}}/></section></>}
    {section==="spacing"&&<section className="base-spacing-section"><div className="base-section-heading"><h2>Межосевые расстояния</h2><button className="button" disabled={busy||addingSpacing} onClick={()=>setAddingSpacing(true)}>Добавить правило</button></div>
      <p>Политика приложения для шага между осями соседних насосов. Изменения вступают в силу с новой публикацией; закреплённые проекты сохраняют прежние параметры.</p>
      <EditTable rows={[draft.spacing] as unknown as Row[]} columns={[{key:"minimum",label:"Минимальный шаг, мм",type:"number",min:1},{key:"gap",label:"Требуемый зазор, мм",type:"number",min:1},{key:"increment",label:"Округление шага, мм",type:"number",min:1}]} onChange={(_i,key,value)=>patch(d=>Object.assign(d.spacing,{[key]:value}))}/>
      {addingSpacing&&<SpacingRuleForm rules={draft.spacing.rules} policy={draft.spacing} onCancel={()=>setAddingSpacing(false)} onAdd={rule=>{patch(d=>{d.spacing.rules.unshift(rule);});setAddingSpacing(false);setQuery("");setGroups([]);setSpacingFilters(EMPTY_PUMP_FILTERS);setPage(0);setError("");setNotice("Правило добавлено в черновик. Для применения в новых проектах опубликуйте изменения.");}}/>}
      {(()=>{
      const rows=draft.spacing.rules.filter(r=>matchesPumpFilters(r,spacingFilters)&&matches([labels[r.type]??r.type,r.manufacturer,r.series,spacingNominal(r)])&&(!groups.length||groups.includes(r.spacing===null?"missing":String(r.spacing))));
      const lastPage=Math.max(0,Math.ceil(rows.length/15)-1),currentPage=Math.min(page,lastPage);
      const visible=rows.slice(currentPage*15,(currentPage+1)*15);
      return <>
        <EditTable rows={visible.map(r=>({id:r.id,typeLabel:labels[r.type]??r.type,manufacturer:r.manufacturer,series:r.series,nominal:spacingNominal(r),spacing:r.spacing}))} columns={[
          {key:"typeLabel",label:"Тип насоса",readOnly:true},
          {key:"manufacturer",label:"Производитель",readOnly:true},
          {key:"series",label:"Серия",readOnly:true},
          {key:"nominal",label:"Номинальный расход / диаметр",readOnly:true},
          {key:"spacing",label:"Межосевое расстояние, мм",type:"number",nullable:true,min:draft.spacing.minimum,step:draft.spacing.increment},
        ]} onChange={(i,_key,value)=>patch(d=>{d.spacing.rules.find(r=>r.id===visible[i].id)!.spacing=value as number|null;})}/>
        {!rows.length&&<p>Насосы не найдены.</p>}
        {rows.length>15&&<div className="base-toolbar"><button className="button" disabled={!currentPage} onClick={()=>setPage(currentPage-1)}>Назад</button><span>Страница {currentPage+1} из {lastPage+1}</span><button className="button" disabled={currentPage===lastPage} onClick={()=>setPage(currentPage+1)}>Далее</button></div>}
      </>;
    })()}</section>}
    {section==="preferences"&&<section><h2>Предпочтительные комплектующие</h2><p>Порядок ID в списке задаёт приоритет. Применяется только подтверждённо совместимое изделие. Правило конкретного типа станции приоритетнее общего.</p>
      <label>Стандартные габариты ШУ (В × Ш, мм)
        <select value={draft.preferences.cabinetSize ?? ""} onChange={event=>patch(d=>{d.preferences.cabinetSize=parseCabinetSize(event.target.value);})}>
          <option value="">Автоподбор</option>
          {(Object.keys(CABINET_SIZES) as CabinetSize[]).map(size=><option key={size} value={size}>{cabinetSizeLabel(size)}</option>)}
        </select>
      </label>
      {productsError&&<p role="alert" className="base-error">{productsError}</p>}<label>Длина подводки бака, мм<select value={draft.preferences.hoseLengthMm??""} onChange={e=>patch(d=>{d.preferences.hoseLengthMm=e.target.value?Number(e.target.value) as 600|800|1000:null;})}><option value="">Не задана</option>{[600,800,1000].map(v=><option key={v} value={v}>{v}</option>)}</select></label><EditTable rows={draft.preferences.rules.filter(matches) as unknown as Row[]} columns={[{key:"stationType",label:"Тип станции",options:["all","utility","fire","combined","smart"]},{key:"side",label:"Сторона",options:["suction","discharge"]},{key:"role",label:"Назначение",options:["tank","transducer","plug","separator"]},{key:"productIds",label:"ID изделий по приоритету, по одному в строке",type:"textarea"}]} onChange={(i,k,v)=>{const r=draft.preferences.rules.filter(matches)[i];patch(d=>Object.assign(d.preferences.rules.find(p=>p.id===r.id)!,{[k]:k==="productIds"?String(v).split(/\n/).map(s=>s.trim()).filter(Boolean):v}));}} onDelete={i=>{const id=draft.preferences.rules.filter(matches)[i].id;patch(d=>{d.preferences.rules=d.preferences.rules.filter(r=>r.id!==id);});}}/><button className="button" onClick={()=>patch(d=>{d.preferences.rules.push({id:crypto.randomUUID(),stationType:"all",side:"discharge",role:"tank",productIds:[]});})}>Добавить правило</button><details><summary>Выбрать изделия из каталога</summary><label>Добавить в правило<select value={targetRule} onChange={e=>setTargetRule(e.target.value)}><option value="">Выберите правило</option>{draft.preferences.rules.map(r=><option key={r.id} value={r.id}>{labels[r.stationType]} · {labels[r.side]} · {labels[r.role]}</option>)}</select></label><p>Позиция добавляется в конец списка предпочтений. Для изменения приоритета переместите её строку в списке ID.</p><ul>{products.filter(p=>matches(p)&&(!targetRule||p.kind===({tank:"tank",transducer:"transducer",plug:"flange-plug",separator:"isolating-valve"}[draft.preferences.rules.find(r=>r.id===targetRule)?.role??"tank"]))).slice(0,150).map(p=><li key={p.id}>{p.name} · <code>{p.id}</code><button className="button" disabled={!targetRule||draft.preferences.rules.find(r=>r.id===targetRule)?.productIds.includes(p.id)} onClick={()=>patch(d=>{const rule=d.preferences.rules.find(r=>r.id===targetRule);if(rule&&!rule.productIds.includes(p.id))rule.productIds.push(p.id);})}>Добавить в предпочтения</button></li>)}</ul><p>Показаны первые 150 совпадений. Уточните поиск для остальных изделий.</p></details></section>}
    <details className="base-history"><summary>История публикаций ({state.history.length})</summary><ul>{state.history.map(p=><li key={p.id}><span>{p.createdAt} · {p.author} · {p.id}</span><button className="button" onClick={async()=>{try{const r=await fetch(`/api/base-values?version=${encodeURIComponent(p.id)}`,{cache:"no-store"});const data=await r.json();if(!r.ok)throw new Error(data.error);setHistorical(data.publication);setReview(true);}catch(e){setError(String(e));}}}>Сравнить с черновиком</button></li>)}</ul></details>
    {review&&<section className="base-review" aria-label="Сравнение перед публикацией"><h2>{historical?`Сравнение с версией ${historical.id}`:"Проверка перед публикацией"}</h2><p>Новые проекты получат опубликованные значения. Старые проекты сохранят свои параметры и получат предупреждение о применимых изменениях.</p><div className="base-table-scroll"><table className="base-table"><thead><tr><th>Параметр</th><th>Было</th><th>Станет</th><th>Единица</th></tr></thead><tbody>{diff.map(r=><tr key={r.path}><td>{displayPath(r.path)}</td><td>{labels[r.before]??r.before}</td><td>{labels[r.after]??r.after}</td><td>{diffUnit(r.path)}</td></tr>)}</tbody></table></div><button className="button" onClick={()=>setReview(false)}>Вернуться к редактированию</button>{!historical&&<button className="button button--primary" disabled={busy||!!errors.length} onClick={()=>void save("publish")}>Опубликовать изменения</button>}</section>}
    </>}
  </main>;
}
