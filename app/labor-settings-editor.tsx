"use client";
import { laborBaseValues, type LaborBaseValues } from "./labor-base-values";

export function LaborSettingsEditor({ value, onChange }: { value?: LaborBaseValues; onChange: (value: LaborBaseValues) => void }) {
  const settings = laborBaseValues(value);
  const change = (edit: (draft: LaborBaseValues) => void) => { const next = structuredClone(settings); edit(next); onChange(next); };
  return <section aria-label="Базовые значения трудозатрат">
    <h2>Трудозатраты</h2>
    <p>Количество включает рабочие и резервные насосы каждого активного контура. Коэффициент выбирается по массе одного насоса.</p>
    <div className="base-table-scroll"><table className="base-table"><thead><tr><th>Трудоёмкость при K = 1, чел·ч</th><th>Стоимость 1 чел·ч, ₽</th></tr></thead>
      <tbody><tr><td><input aria-label="Трудоёмкость при K = 1, чел·ч" type="number" min="0" step="any" value={settings.hoursPerCoefficient} onChange={e => change(d => { d.hoursPerCoefficient = Number(e.target.value); })}/></td>
        <td><input aria-label="Стоимость 1 чел·ч, ₽" type="number" min="0" step="0.01" value={settings.hourlyRateRub} onChange={e => change(d => { d.hourlyRateRub = Number(e.target.value); })}/></td></tr></tbody></table></div>
    <p>Каждый диапазон начинается свыше предыдущей границы и включает свою верхнюю границу. Например, 20,01 кг относится к диапазону свыше 20 до 30 кг.</p>
    <div className="base-table-scroll"><table className="base-table"><thead><tr><th>Масса насоса свыше, кг</th><th>До включительно, кг</th><th>Коэффициент K</th><th>Действие</th></tr></thead>
      <tbody>{settings.bands.map((band, i) => <tr key={i}><td>{i ? settings.bands[i - 1].upToKg : 0}</td>
        <td><input aria-label={`Верхняя граница массы, строка ${i + 1}`} type="number" min="0" step="any" value={band.upToKg} onChange={e => change(d => { d.bands[i].upToKg = Number(e.target.value); })}/></td>
        <td><input aria-label={`Коэффициент трудозатрат, строка ${i + 1}`} type="number" min="0" step="any" value={band.coefficient} onChange={e => change(d => { d.bands[i].coefficient = Number(e.target.value); })}/></td>
        <td><button className="button" onClick={() => change(d => { d.bands.splice(i, 1); })}>Удалить диапазон</button></td></tr>)}</tbody></table></div>
    <button className="button" disabled={settings.bands.length >= 200} onClick={() => change(d => { const last = d.bands.at(-1); d.bands.push({ upToKg: (last?.upToKg ?? 0) + 200, coefficient: (last?.coefficient ?? 0.5) + 0.5 }); })}>Добавить диапазон</button>
    <p>Стоимость = (число насосов контура 1 × K₁ + число насосов контура 2 × K₂) × трудоёмкость при K = 1 × стоимость 1 чел·ч.</p>
    <p>После публикации новые проекты получают эти настройки автоматически. Для существующего проекта используйте «Обновить справочники комплектации».</p>
  </section>;
}
