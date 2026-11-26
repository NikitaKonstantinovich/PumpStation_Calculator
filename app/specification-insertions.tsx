import type { DnEntity, SpecItem } from "./project-config";
import type { AssemblyComponent } from "./suction-catalog";
import { insertionDesign, insertionOrientations, insertionOutletDescription, latestInsertionFirst, stationLineInsertionDesign } from "./station-insertion-selection";
import { insertionPhysicalKey, installedInsertionBom } from "./calculated-insertion";
import "./specification-insertions.css";

export function SpecificationInsertion({ item, database, designs, onChange, automatic = false }: {
  item: SpecItem; database?: { items: AssemblyComponent[] }; designs?: DnEntity["insertionDesigns"];
  onChange?: (patch: Partial<DnEntity>) => void;
  automatic?: boolean;
}) {
  if (item.elevationInsertion) {
    const {parts, route, stubTrimMm} = item.elevationInsertion;
    return <details className="spec-insertion" data-elevation-side={item.elevationInsertion.side}>
      <summary>Состав высотной вставки</summary>
      <p>На одну вставку. Длины труб и швов указаны в метрах.</p>
      {stubTrimMm > 0 && <p>Укоротить прямой патрубок коллектора на {stubTrimMm.toLocaleString("ru-RU",{maximumFractionDigits:1})} мм.</p>}
      {route.issue && <p>{route.issue}</p>}
      <ul>{parts.map(part => <li key={part.role}>{part.name} — {part.quantity?.toLocaleString("ru-RU",{maximumFractionDigits:4}) ?? "?"} {part.unit}
        {" · "}{part.cost?.toLocaleString("ru-RU",{maximumFractionDigits:2}) ?? "цена не определена"}{part.cost == null ? "" : " ₽"}{part.source && ` · ${part.source}`}</li>)}</ul>
    </details>;
  }
  const requirement = item.insertionRequirement;
  if (!requirement) return null;
  const candidates = (automatic ? [] : database?.items ?? []).filter(candidate => insertionOrientations(candidate, requirement).length && insertionDesign(candidate.calculatedInsertion!.calculation))
    .sort(latestInsertionFirst);
  const savedDesign = designs?.[requirement.location] ?? requirement.design;
  const design = stationLineInsertionDesign(requirement.location, savedDesign, requirement.tankConnection);
  const current = candidates.find(candidate => design && candidate.calculatedInsertion!.calculation.totalLengthMm === design.totalLengthMm && insertionPhysicalKey(candidate.calculatedInsertion!.calculation.configuration) === insertionPhysicalKey(design.configuration));
  const assembly = item.insertionAssembly;
  const location = `${requirement.location.startsWith("suction:") ? "Всас" : "Напор"} · ${requirement.location.includes(":secondary-") ? "Контур 2" : "Контур 1"} · ${{"between-valves":"между арматурой","pump-transition":"у насоса","after-vibration":"после компенсатора"}[requirement.purpose]}`;
  return <details className="spec-insertion" data-insertion-location={requirement.location}>
    <summary>Исполнение и состав вставки</summary>
    {automatic
      ? <p>{location}{assembly ? ` · монтажная длина ${assembly.snapshot.calculation.totalLengthMm} мм` : ""}</p>
      : <p>Подтвердите монтажную длину и исполнение для этого участка. Направление концов — от насоса к коллектору. Совместимость проверяется при каждом пересчёте.</p>}
    <p>{{straight:"Прямая вставка",concentric:"Концентрический переход",eccentric:"Эксцентрический переход"}[requirement.geometry]} {insertionOutletDescription(requirement)}.{requirement.tankConnection && " Одна вставка на напорной линии крайнего насоса."}</p>
    {!automatic && <><label>{location}
      <select aria-label={`Исполнение вставки: ${location}`} value={current?.id ?? ""} disabled={!onChange} onChange={event => {
        const next = { ...designs };
        const candidate = candidates.find(c => c.id === event.target.value);
        if (candidate) next[requirement.location] = insertionDesign(candidate.calculatedInsertion!.calculation)!;
        else delete next[requirement.location];
        onChange?.({ insertionDesigns: next });
      }}>
        <option value="">{design && !current ? "Подтверждённое исполнение отсутствует в текущем каталоге" : "Исполнение и длина не подтверждены"}</option>
        {candidates.map(candidate => { const c = candidate.calculatedInsertion!.calculation; return <option key={candidate.id} value={candidate.id}>
          {candidate.family} · L={c.totalLengthMm} мм · {c.withSensorNipple ? "боковой сгон DN25" : "без сгона"} · рев. {candidate.calculatedInsertion!.revision}
        </option>; })}
      </select>
    </label>
    {!candidates.length && <p>В загруженном каталоге нет расчётных вставок с подходящими DN, PN, материалом, соединениями, геометрией и исполнением сгона.</p>}</>}
    {automatic && !assembly && <p>{item.technicalNotes?.[0] ?? item.description}</p>}
    {assembly && <>
      <p>Источник: {assembly.snapshot.id}; ревизия {assembly.snapshot.revision}; дата цены {assembly.snapshot.pricedAt}. Учёт: одно готовое изделие. Состав ниже указан на одну вставку и повторно не суммируется.</p>
      {assembly.sensorConnection === "fire-pressure-switch" && <p>Сохранено прежнее исполнение со сгоном. При пересчёте станции подбирается вставка без сгона, а реле комплектуется футоркой для клапана сброса воздуха на насосе.</p>}
      <ul>{installedInsertionBom(assembly, requirement.checkPressure).map((part, index) => <li key={`${part.role}-${index}`}>{part.name} — {part.quantity?.toLocaleString("ru-RU",{maximumFractionDigits:3}) ?? "?"} {part.unit}; {part.cost === null ? "цена не подтверждена" : `${part.cost.toLocaleString("ru-RU",{maximumFractionDigits:2})} ₽`} · {part.source ?? "источник не указан"}</li>)}</ul>
    </>}
  </details>;
}
