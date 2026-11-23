"use client";
import { normalizeProjectManualOptions, type ProjectManualOption } from "./project-manual-options";

export function ProjectManualOptionsEditor({ value, disabled, onChange }: { value: unknown; disabled?: boolean; onChange: (value: ProjectManualOption[]) => void }) {
  const rows = normalizeProjectManualOptions(value);
  const patch = (id: string, change: Partial<ProjectManualOption>) => onChange(rows.map(row => row.id === id ? { ...row, ...change } : row));
  return <fieldset className="project-manual-options" disabled={disabled}>
    <legend>Прочие опции</legend>
    {rows.map((row, index) => <div className="project-manual-options__row" key={row.id}>
      <label>Название<input aria-label={`Название опции ${index + 1}`} value={row.name} onChange={event => patch(row.id, { name: event.target.value })}/></label>
      <label>Цена, ₽<input aria-label={`Цена опции ${index + 1}, ₽`} type="number" min="0" step="0.01" value={row.price ?? ""} onChange={event => patch(row.id, { price: Number.isFinite(event.target.valueAsNumber) && event.target.valueAsNumber >= 0 ? event.target.valueAsNumber : null })}/></label>
      <button type="button" aria-label={`Удалить опцию ${index + 1}`} onClick={() => onChange(rows.filter(option => option.id !== row.id))}>Удалить</button>
    </div>)}
    <button type="button" onClick={() => onChange([...rows, { id: crypto.randomUUID(), name: "", price: null }])}>Добавить опцию</button>
  </fieldset>;
}
