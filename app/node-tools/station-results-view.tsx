"use client";
import { createContext, useContext, useEffect, useId, useRef, useState } from "react";
import { PumpChartPlot } from "../pump-chart-plot";
import { currentPublication } from "../engineering/runtime";
import { downloadSpecification } from "./download-specification";
import { ProductIdentityContext } from "./geometry-view";
import { stationPositionKey, type StationPosition, type StationResults } from "./station-results";
import type { View } from "./schema";
import "./station-results.css";

export const ResultsPendingSave = createContext(false);
const number = (n: number, digits = 1) => n.toLocaleString("ru-RU", { maximumFractionDigits: digits });
const size = (n: number | null) => n === null ? "—" : number(n);
const pointValue = (n: number | null | undefined) => n == null ? "—" : number(n, 3);
const money = (n: number) => number(n, 2) + " ₽";

function Circuit({ circuit, index }: { circuit: StationResults["circuits"][number]; index: number }) {
  const clipId = useId().replace(/[^\w-]/g, ""), chart = circuit.chart, model = chart?.model;
  return <section className="nt-result-circuit"><h4>Контур {index + 1}</h4>
    {model?.selectedPump && <p>{model.selectedPump.manufacturer} {model.selectedPump.execution || model.selectedPump.model} · {model.count} раб.</p>}
    <table><thead><tr><th>Рабочая точка</th><th>Q, м³/ч</th><th>H, м</th></tr></thead><tbody>
      <tr><th>Запрашиваемая</th><td>{pointValue(circuit.flow)}</td><td>{pointValue(circuit.head)}</td></tr>
      <tr><th>Фактическая</th><td>{pointValue(chart?.point?.flow)}</td><td>{pointValue(chart?.point?.head)}</td></tr>
    </tbody></table>
    {chart?.axes && chart.system && model?.pump && model.request ? <>
      <div className="pump-chart__canvas">
        <span className="pump-chart__axis pump-chart__axis--y">H, м</span><span className="pump-chart__axis pump-chart__axis--x">Q, м³/ч</span>
        <PumpChartPlot pump={model.pump} referencePump={model.referencePump} count={model.count} method={model.method} label={`контур ${index + 1}`}
          input={model.request} xScale={chart.axes.flow} yScale={chart.axes.head} grid={chart.axes.grid} system={chart.system} actualPoint={chart.point} clipId={"results-" + clipId}/>
      </div>
      <div className="pump-chart__legend"><span><i className="pump-chart__dot pump-chart__dot--blue"/>Насосы{model.frequency && ` · ${number(model.frequency.frequencyHz)} Гц`}</span><span><i className="pump-chart__dot pump-chart__dot--orange"/>Система</span>
        {model.referencePump && <span><i className="pump-chart__dot pump-chart__dot--nominal"/>Номинальная кривая</span>}
        <span><i className="pump-chart__point-symbol pump-chart__point-symbol--requested"/>Запрашиваемая</span><span><i className="pump-chart__point-symbol pump-chart__point-symbol--actual"/>Фактическая</span></div>
      {!chart.point && <p>Пересечение характеристик в расчётном диапазоне не найдено.</p>}
    </> : <p>{circuit.message}</p>}
  </section>;
}

function PositionActions({ data, project, toolId, disabled }: { data: StationResults; project: {id:string;name:string}; toolId: string; disabled: boolean }) {
  const pendingSave = useContext(ResultsPendingSave);
  const [record, setRecord] = useState<StationPosition | null>(), [url, setUrl] = useState(""), [attempt, retry] = useState(0);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const writing = useRef(false);
  // This component is keyed by project, tool and execution. Superseded reads cannot enable a write.
  useEffect(() => {
    const controller = new AbortController();
    async function lookup() {
      const key = await stationPositionKey(data.identity), path = "/api/station-positions?key=" + key;
      const response = await fetch(path, {signal: controller.signal, cache:"no-store"}), body = await response.json();
      if (!response.ok) throw Error(body.error || "Не удалось проверить позицию.");
      if (!controller.signal.aborted) { setUrl(path); setRecord(body.position); }
    }
    void lookup().catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [data.identity, attempt]);
  function reload() { setRecord(undefined); setError(""); retry(n => n + 1); }
  async function write() {
    if (writing.current || data.price === null || record === undefined || !url || pendingSave || disabled) return;
    writing.current = true; setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(url, {method:"POST", headers:{"Content-Type":"application/json","X-Engineering-Version":currentPublication().version}, body: JSON.stringify({
        action: record ? "refresh" : "create", projectId: project.id, projectName: project.name, toolId, priceKopecks: Math.round(data.price * 100), revision: record?.revision,
      })});
      const body = await response.json();
      if (!response.ok) { if (response.status === 409) reload(); throw Error(body.error || "Не удалось сохранить позицию."); }
      setRecord(body.position); setMessage(record ? "Стоимость обновлена." : "Позиция создана в базе.");
    } catch (e) { setError(e instanceof Error ? e.message : "Не удалось сохранить позицию."); }
    finally { writing.current = false; setBusy(false); }
  }
  return <section className="nt-result-position" aria-label="Позиция насосной установки в базе">
    <button type="button" className="button button--primary" disabled={disabled || pendingSave || data.price === null || record === undefined || busy} onClick={() => void write()}>
      {busy ? "Сохранение…" : record ? "Обновить стоимость" : "Создать позицию"}</button>
    {record && <span>Цена в базе · {money(record.price)}</span>}
    {data.price === null ? <small>Для записи позиции нужна полная стоимость.</small> : pendingSave ? <small>Запись станет доступна после сохранения проекта.</small> : record === undefined && !error && <small>Проверка позиции в базе…</small>}
    {message && <span role="status">{message}</span>}{error && <span role="alert">{error} <button type="button" className="button" onClick={reload}>Проверить снова</button></span>}
  </section>;
}

function Options({ options }: { options: string[] }) {
  const field = useRef<HTMLTextAreaElement>(null), [status, setStatus] = useState("");
  const value = options.map(option => "- " + option).join("\n");
  async function copy() {
    try { await navigator.clipboard.writeText(value); setStatus("Опции скопированы."); }
    catch {
      field.current?.focus(); field.current?.select();
      setStatus(document.execCommand("copy") ? "Опции скопированы." : "Текст выделен. Нажмите Ctrl+C.");
    }
  }
  return <section><div className="nt-result-heading"><h4>Опции</h4><button className="button" type="button" disabled={!value} onClick={() => void copy()}>Копировать опции</button></div>
    <textarea ref={field} aria-label="Опции насосной установки" readOnly rows={Math.min(9, Math.max(2, options.length))} value={value} placeholder="Опции не выбраны"/>
    {status && <small role="status">{status}</small>}</section>;
}

export function StationResultsView({view, disabled}: {view: View; disabled: boolean}) {
  const project = useContext(ProductIdentityContext), data = view.stationResults;
  const [exporting, setExporting] = useState(false), [exportError, setExportError] = useState("");
  if (!data) return <p>Подключите спецификацию и расчётные данные установки.</p>;
  const name = project?.name ?? data.projectName, dims = data.dimensions;
  const length = dims.L1[0] === dims.L1[1] ? size(dims.L1[0]) : `вс. ${size(dims.L1[0])} / нап. ${size(dims.L1[1])}`;
  const measurements = [
    ["B", "Максимальная ширина установки", size(dims.B)], ["B1", "Ширина между осями коллекторов", size(dims.B1)],
    ["L", "Максимальная длина установки", size(dims.L)], ["L1", "Длина коллектора", length],
    ["H", "От низа тела виброопоры до верха установки", size(dims.H)], ["Hp", "От низа тела виброопоры до оси всасывающего коллектора", size(dims.Hp)],
    ["H2", "Высота между осями коллекторов", size(dims.H2)],
  ];
  const diameters = [["DN(вс)", "Всасывающий коллектор", data.suctionDn], ["DN(нап)", "Напорный коллектор", data.dischargeDn],
    ...data.circuits.flatMap((c, i) => [[`DNa(вс${i+1})`, `Арматура на всасе контура ${i+1}`, c.suctionValveSize], [`DNa(нап${i+1})`, `Арматура на напоре контура ${i+1}`, c.dischargeValveSize]])];
  const toolId = view.node.split("/")[0];
  async function exportFile() {
    if (!data || exporting) return;
    setExporting(true); setExportError("");
    try { await downloadSpecification(data.specification, "xlsx", "Спецификация — " + name); }
    catch { setExportError("Не удалось выгрузить спецификацию. Повторите операцию."); }
    finally { setExporting(false); }
  }
  return <div className="nt-station-results">
    <h3>{name}</h3>
    <div className="nt-result-overview">
      <div><small>{data.price === null ? "Стоимость по заполненным позициям" : "Цена насосной установки"}</small><strong>{money(data.price ?? data.knownPrice)}</strong></div>
      <button type="button" className="button" disabled={exporting} onClick={() => void exportFile()}>{exporting ? "Выгрузка…" : "Выгрузить спецификацию"}</button>
      <div><small>{data.estimatedMass ? "Сухая масса НУ, оценка" : "Сухая масса НУ"}</small><strong>{data.dryKg === null ? "Не рассчитана" : number(data.dryKg) + " кг"}</strong></div>
    </div>
    {exportError && <p role="alert">{exportError}</p>}
    <div className="nt-result-circuits">{data.circuits.map((c, i) => <Circuit key={i} circuit={c} index={i}/>)}</div>
    <section><h4>Габариты, мм</h4><table><tbody>{measurements.map(([code, label, value]) => <tr key={code}><th>{code}</th><td>{label}</td><td>{value}</td></tr>)}</tbody></table>{dims.note && <p>{dims.note}</p>}</section>
    <section><h4>Присоединительные размеры</h4><table><tbody>{diameters.map(([code, label, value]) => <tr key={code}><th>{code}</th><td>{label}</td><td>{value ?? "—"}</td></tr>)}</tbody></table></section>
    <Options key={JSON.stringify(data.options)} options={data.options}/>
    {project ? <PositionActions key={JSON.stringify([project.id, toolId, data.identity])} data={data} project={project} toolId={toolId} disabled={disabled}/>
      : <div className="nt-result-position"><button type="button" className="button button--primary" disabled>Создать позицию</button><small>Запись в базу доступна в проекте.</small></div>}
  </div>;
}
