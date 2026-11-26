"use client";
import { assemblyMarkupCoefficient } from "./markup-base-values";

export function MarkupSettingsEditor({ value, onChange }: { value?: number; onChange: (value: number) => void }) {
  return <section aria-label="Базовые значения наценки">
    <h2>Наценка</h2>
    <p>Наценка = стоимость сборочного комплекта гидравлики и рамы × коэффициент наценки. Метизы и выбранные комплекты крепежа входят в базу после указания цены.</p>
    <div className="base-table-scroll"><table className="base-table"><thead><tr><th>Коэффициент наценки</th></tr></thead><tbody><tr><td>
      <input aria-label="Коэффициент наценки" type="number" min="0" step="0.01" value={assemblyMarkupCoefficient(value)} onChange={event => onChange(Number(event.target.value))}/>
    </td></tr></tbody></table></div>
    <p>По умолчанию — 0,3 (30%). Наценка показывается отдельной строкой спецификации и включается в итоговую стоимость.</p>
    <p>После публикации новые проекты получают эти настройки автоматически. Для существующего проекта используйте «Обновить справочники комплектации».</p>
  </section>;
}
