"use client";
import { useEffect, useState } from "react";
import { artifactUrl, useCadBuild, useCadComponentBuild } from "./cad-build-state";
import { cadJobActive, digestSnapshot, type CadComponentRow, type CadFormat, type CadJob } from "./cad-export";
import "./cad-export.css";

function CadFormats({ job, canSave, save, label }: {
  job?: CadJob | null; canSave: boolean; save: (format: CadFormat) => Promise<void>; label: string;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if(!open)return;
    const close = (event: KeyboardEvent) => { if(event.key === "Escape")setOpen(false); };
    window.addEventListener("keydown",close);
    return () => window.removeEventListener("keydown",close);
  },[open]);
  const saveHint = canSave ? "Скачать готовую сборку" : "Сначала соберите модель в SOLIDWORKS";
  const fileOption = (format: CadFormat, name: string, detail: string) => {
    const status = job?.artifacts?.[format];
    const label = <>{name} <small>{status === "expired" ? "Сформировать заново" : detail}</small></>;
    return status === "ready" && job
      ? <a className="cad-export__file" href={artifactUrl(job, format)} download>{label}</a>
      : <button type="button" className="cad-export__file" onClick={() => { setOpen(false); void save(format); }}>{label}</button>;
  };
  return <div className="cad-export__menu" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false); }}>
    <button className="cad-export__action" type="button" disabled={!canSave} aria-expanded={canSave && open} title={saveHint}
      onClick={() => setOpen(!open)}>{label} ⌄</button>
    {canSave && open && <div className="cad-export__options" role="group" aria-label="Форматы экспорта сборки">
      {fileOption("solidworks", "Проект SOLIDWORKS", "ZIP · сборка и детали")}
      {fileOption("edrawings", "Сборка eDrawings", "EASM")}
      {fileOption("edrawings-exe", "Автономный eDrawings", "EXE · Windows x64, со встроенным просмотрщиком")}
      {job && <a href={artifactUrl(job, "report")} download>Скачать отчёт о составе</a>}
    </div>}
  </div>;
}

const componentLabels = { collector: "Коллектор", insertion: "Вставка", frame: "Рама", "channel-frame": "Швеллерная рама" };

function ComponentLine({ row }: { row: CadComponentRow }) {
  const cad = useCadComponentBuild(row);
  const active = cadJobActive(cad.job);
  const assembled = cad.ready;
  const status = cad.error || cad.job?.error || cad.exportJob?.exportError ||
    (cad.busy ? cad.stage : assembled ? cad.exportJob?.status === "partial" ? "Собран с предупреждениями" : "Собран" : cad.stage) || "Ожидает сборки";
  return <tr>
    <th scope="row">{row.name}<small>{componentLabels[row.kind]}</small></th>
    <td>{row.quantity}</td>
    <td className="cad-components__state"><div role="status">{status}
      {cad.ready && cad.exportJob?.status === "partial" && <small>Пропущено деталей: {cad.exportJob.omissions?.length ?? 0}</small>}</div></td>
    <td><button type="button" className="cad-export__action" disabled={!cad.canBuild} aria-busy={active}
      onClick={() => void cad.build()}>{active ? "Идёт сборка…" : assembled ? "Пересобрать" : "Собрать в SOLIDWORKS"}</button></td>
    <td><CadFormats job={cad.exportJob} canSave={cad.ready && !cad.busy} save={cad.save} label="Экспорт 3D"/></td>
  </tr>;
}

export function CadComponents() {
  const { components } = useCadBuild();
  const [keys, setKeys] = useState<{ rows: CadComponentRow[]; hashes: string[] }>();
  useEffect(() => {
    let current = true;
    void Promise.all(components.map(row => digestSnapshot(row.canonical))).then(hashes => {
      if (current) setKeys({ rows: components, hashes });
    }).catch(() => {
      if (current) setKeys({ rows: components, hashes: [] });
    });
    return () => { current = false; };
  }, [components]);
  return <div className="cad-components">
    {!components.length ? <p>В текущей 3D-модели нет рам, коллекторов или вставок.</p> :
      keys?.rows !== components ? <p role="status">Подготовка списка…</p> :
      !keys.hashes.length ? <p role="alert">Не удалось проверить идентификаторы комплектующих.</p> :
      <table>
        <thead><tr><th scope="col">Комплектующее</th><th scope="col">Кол-во</th><th scope="col">Состояние</th><th scope="col">SOLIDWORKS</th><th scope="col">Файлы</th></tr></thead>
        <tbody>{components.map((row, index) => <ComponentLine key={row.kind + keys.hashes[index]} row={row}/>)}</tbody>
      </table>}
  </div>;
}

export function CadExportMenu({ compact = false }: { compact?: boolean }) {
  const cad = useCadBuild();
  const job = cad.job;
  const building = cadJobActive(job);
  const expired = Object.values(job?.artifacts ?? {}).includes("expired");
  const canSave = cad.ready && !cad.busy;
  return <div className={`cad-export${compact ? " cad-export--compact" : ""}`} role="group" aria-label="Сборка и экспорт SOLIDWORKS">
    <button className="cad-export__action" type="button" disabled={!cad.canBuild} aria-busy={building}
      title={building ? "Сервер уже собирает этот проект" : "Собрать текущую компоновку"}
      onClick={() => void cad.build()}>{building ? "Идёт сборка в SOLIDWORKS…" : "Собрать в SOLIDWORKS"}</button>
    <CadFormats job={cad.exportJob} canSave={canSave} save={cad.save} label={compact ? "Экспорт сборки" : "Сохранить 3D"}/>
    <div className="cad-export__status" role="status" title={cad.error || job?.error || job?.exportError || cad.stage}>{cad.error || job?.error || job?.exportError || cad.stage}
      {building && <small>Повторный запуск заблокирован. Сохранение откроется после сборки.</small>}
      {canSave && expired && <small>Срок хранения файлов выгрузки истёк. Выберите нужный формат повторно.</small>}
      {job?.status === "failed" && !cad.error && <small>Исправьте причину ошибки и нажмите «Собрать в SOLIDWORKS» повторно.</small>}
      {job?.status === "partial" && !cad.stale && <p>Сборка неполная. Не включено элементов: {job.omissions?.length}. Подробнее — в предупреждениях SOLIDWORKS</p>}
    </div>
  </div>;
}

const labels: Record<string, string> = { source_missing: "Нет исходной модели", source_changed: "Изменился исходный файл",
  unsupported_geometry: "Неподдерживаемая геометрия", import_error: "Ошибка импорта", part_creation: "Ошибка создания детали" };

export function CadWarnings({ onSelect, contains }: { onSelect: (id: string, pieceId?: string) => void; contains: (id: string) => boolean }) {
  const { job, stale, error, stage, ready } = useCadBuild();
  return <section className="cad-warnings" aria-label="Предупреждения SOLIDWORKS">
    <p role="status">{error || job?.error || stage || "Сначала соберите модель в SOLIDWORKS."}</p>
    {job && <>
      <small>Задание {job.id} · {new Date(job.createdAt).toLocaleString("ru-RU")} · Снимок {job.snapshotKey?.slice(0, 12) ?? "старой версии"}</small>
      {stale && <p>Предупреждения относятся к предыдущей компоновке.</p>}
      {job.omissions && (job.status === "partial" || job.status === "completed" || job.omissions.length === job.total) && <p>Собрано {job.completed} из {job.total} элементов. Не включено {job.omissions.length}</p>}
      {job.omissions?.length ? <ul>{job.omissions.map(p => <li key={p.id}>
        <button type="button" disabled={!contains(p.componentId)} onClick={() => onSelect(p.componentId, p.pieceId)}>{p.name}</button>
        <p>{p.specPosition && `Позиция ${p.specPosition} · `}{p.group} · Экземпляр {p.id}</p>
        <p><strong>{labels[p.code] ?? p.code}</strong>. {p.reason} {p.remedy}</p>
      </li>)}</ul> : ready && <p>Все элементы включены.</p>}
      {job.warnings?.map((w, i) => <p key={i}>{w}</p>)}
      {ready && <a href={artifactUrl(job, "report")} download>Скачать отчёт о составе</a>}
    </>}
  </section>;
}
