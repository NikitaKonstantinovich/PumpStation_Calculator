"use client";

import { useId } from "react";
import type { View } from "./schema";

const cellValue = (value: unknown) => value == null ? "Неизвестно" : typeof value === "boolean" ? value ? "Да" : "Нет" : typeof value === "number" ? value.toLocaleString("ru", { maximumFractionDigits: 3 }) : typeof value === "string" ? value : "Составные данные";

export function CandidateTable({ view: v, disabled, showOrigin, change }: { view: View; disabled: boolean; showOrigin: boolean; change: (key: string, value: unknown) => void }) {
  const group = useId(), b = v.binding, state = v.selection;
  if (!b || !state) return <p role="alert">Подключите результаты подбора и параметр выбранного насоса</p>;
  const blocked = disabled || !b.editable || !b.active;
  const columns = v.columnsSpec ?? [];
  const hasVariants = v.rows?.some(row => Array.isArray(row.variantOptions) && row.variantOptions.length > 1);
  const diagnosticColumn = columns.find(column => column.key === "pointIssue") ?? columns.find(column => column.key === "model") ?? columns[0];
  const choose = (variantId: unknown) => change(b.key, { variantId, snapshotId: state.snapshotId, requestKey: state.requestKey });
  return <section className="nt-candidates" aria-label={v.label || "Результаты подбора"} data-parameter={b.key}>
    <header><h3>{v.label || "Результаты подбора"}</h3><small>Показано {v.rows?.length ?? 0} из {v.total ?? v.rows?.length ?? 0}</small></header>
    <p role="status" className={state.stale ? "nt-selection-stale" : "nt-selection-status"}>{state.message}{state.stale && state.variantId ? " · " + state.variantId : ""}</p>
    {b.value != null && <button type="button" disabled={blocked} onClick={() => change(b.key, null)}>Сбросить выбор</button>}
    {v.hint && <p>{v.hint}</p>}
    {!!v.rows?.length && <div className="nt-candidate-scroll"><table>
      <thead><tr><th scope="col" className="nt-candidate-choice">Выбор</th>{columns.map(column => <th scope="col" key={column.key} data-column={column.key}>{column.label}{column.unit && <small>{column.unit}</small>}</th>)}{hasVariants && <th scope="col">Двигатель / артикул</th>}</tr></thead>
      <tbody>{v.rows.map(row => {
        const issue = row.selectable !== true ? String(row.pointIssue || "Нет подтверждённой рабочей точки") : undefined;
        const issueId = issue && diagnosticColumn ? `${group}-issue-${row.variantId}` : undefined;
        const variants = Array.isArray(row.variantOptions) ? row.variantOptions as Record<string, unknown>[] : [];
        return <tr key={String(row.variantId)} className={state.variantId === row.variantId ? state.stale ? "nt-candidate-stale" : "nt-candidate-selected" : ""}>
          <td className="nt-candidate-choice"><input type="radio" name={group} aria-label={"Выбрать " + String(row.execution || row.model || row.variantId) + " · " + row.variantId} aria-describedby={issueId} checked={state.valid && state.variantId === row.variantId} disabled={blocked || row.selectable !== true} onChange={() => choose(row.variantId)}/></td>
          {columns.map(column => {
            const displayedIssue = column === diagnosticColumn ? issue : undefined;
            if (column.key === "pointIssue") return <td key={column.key}><div className="nt-candidate-issue" id={displayedIssue ? issueId : undefined}>{displayedIssue ?? cellValue(row.pointIssue)}</div></td>;
            return <td key={column.key} data-column={column.key}>
              {cellValue(row[column.key])}
              {displayedIssue && <small className="nt-candidate-issue" id={issueId}>{displayedIssue}</small>}
            </td>;
          })}
          {hasVariants && <td>{variants.length > 1 ? <select
            className="nt-candidate-variant" title={String(row.variantLabel)}
            aria-label={"Двигатель и артикул " + String(row.execution || row.model)}
            disabled={blocked} value={String(row.variantId)} onChange={event => {
              const chosen = variants.find(variant => variant.variantId === event.target.value);
              if (chosen?.selectable === true) choose(chosen.variantId);
            }}>
            {variants.map(variant => <option key={String(variant.variantId)} value={String(variant.variantId)} disabled={variant.selectable !== true}>{String(variant.variantLabel || variant.variantId)}</option>)}
          </select> : cellValue(row.variantLabel)}</td>}
        </tr>;
      })}</tbody>
    </table></div>}
    {showOrigin && <small className="nt-origin">{b.origin}</small>}
  </section>;
}
