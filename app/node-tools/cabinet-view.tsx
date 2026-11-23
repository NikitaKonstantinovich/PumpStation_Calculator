"use client";

import type { CabinetResult } from "./cabinet-nodes";

const number = (value: number) => value.toLocaleString("ru-RU", { maximumFractionDigits: 2 });
const money = (value: number | null) => value === null ? "Требует уточнения" : `${number(value)} ₽`;
export function CabinetNodeView({ data }: { data?: CabinetResult }) {
  if (!data) return <p role="status">Подключите результат подбора шкафа.</p>;
  const cabinet = data.cabinet;
  return <div className="cabinet-configurator nt-cabinet-configurator">
    <section className="cabinet-configurator__inputs"><header><div><small>ДАННЫЕ ИЗ ПРОЕКТА</small><b>{data.pumpName}</b></div><span>НУ SMART</span></header><div>
      <span><small>Количество насосов</small><b>{data.pumpCount === null ? "—" : `${data.pumpCount} шт.`}</b></span>
      <span><small>Мощность одного насоса</small><b>{data.pumpPower === null ? "—" : `${number(data.pumpPower)} кВт`}</b></span>
      <span><small>Источник</small><b>Параметры установки</b></span>
    </div></section>
    {data.status !== "ready" || !cabinet ? <div className="cabinet-configurator__state" role="status"><b>{data.status === "unsupported" ? "Конфигуратор НУ SMART" : "Шкаф не подобран"}</b><p>{data.message}</p></div> : <>
      <section className="cabinet-configurator__result"><header><div><small>ГОТОВАЯ МОДЕЛЬ В БАЗЕ</small><h3>{cabinet.name}</h3><p>Подбор по количеству насосов и диапазону мощности.</p></div><span className="cabinet-configurator__badge">Есть в базе</span></header>
        <div className="cabinet-configurator__parameters">{[
          ["Автомат", `${cabinet.breakerCurrentA} А`], ["Рубильник", `${cabinet.incomingSwitchCurrentA} А`],
          ["ПЧ", `${cabinet.vfdCount} × ${number(cabinet.vfdPowerKw)} кВт`], ["Контакторы", `${cabinet.contactorCount} шт.`],
          ["Корпус", cabinet.enclosureDimensions], ["Комплект", cabinet.assemblyKitType]
        ].map(([label, value]) => <span key={label}><small>{label}</small><b>{value}</b></span>)}</div>
        <div className="cabinet-configurator__price"><span><small>Стоимость в базе</small><b>{money(cabinet.cachedTotal)}</b></span><span><small>По комплектующим проекта</small><b>{money(data.price)}</b></span></div>
      </section>
      {data.issues.map(issue => <p key={issue.key} role="status" className="cabinet-configurator__notice">{issue.message}</p>)}
      <div className="cabinet-configurator__bom">{(["dynamic", "static"] as const).map(group => {
        const items = cabinet.items.filter(item => (item.componentGroup ?? (item.sortOrder >= 8 ? "static" : "dynamic")) === group);
        const subtotal = items.every(item => item.currentCost !== null) ? items.reduce((sum, item) => sum + item.currentCost!, 0) : null;
        return <section className={`cabinet-configurator__bom-group cabinet-configurator__bom-group--${group}`} key={group}><header><div><b>{group === "dynamic" ? "Динамические комплектующие" : "Статические комплектующие"}</b><small>{group === "dynamic" ? "Зависят от количества и мощности насосов" : "Постоянная часть шкафа"}</small></div><span>{items.length} поз. · {money(subtotal)}</span></header>
          <table><thead><tr><th>Комплектующее</th><th>Артикул</th><th>Кол-во</th><th>Стоимость</th></tr></thead><tbody>{items.map(item => <tr key={item.role}><td><b>{item.component.name}</b></td><td>{item.component.article || "—"}</td><td>{item.quantity}</td><td>{money(item.currentCost)}</td></tr>)}</tbody></table>
        </section>;
      })}</div>
    </>}
    <p className="cabinet-configurator__database-note">Цены соответствуют сохранённым справочникам проекта. Для пересчёта используйте «Обновить справочники комплектации». Выход инструмента можно подключить к спецификации.</p>
  </div>;
}
