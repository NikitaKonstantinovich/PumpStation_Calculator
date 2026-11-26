import { conduitForSection, electricalBaseValues, PUMP_CABLE_SIZES, validateElectricalBaseValues } from "./electrical-base-values";
import { electricalComponentId, electricalKitCatalog } from "./electrical-kit-catalog";
import type { InputEntity, SettingsEntity, SpecEntity, SpecItem } from "./project-config";
import { MAX_RESERVE_PUMPS, MAX_WORKING_PUMPS } from "./pump-counts";
import { pumpMotorCurrent } from "./pump-motor-current";
import { secondaryStationEnabled } from "./station-input-identity";
import type { StationWork } from "./station-specification";

const prefix = "electrical-kit:";
const format = (n: number) => n.toLocaleString("ru-RU", { maximumFractionDigits: 4 });
const signalLengthM = 2;

function instrumentCounts(items: SpecItem[]) {
  const counts = { sensors: 0, relays: 0, ekf: 0, ukpza: 0, otherSwitches: 0 };
  function count(row: SpecItem, quantity: number) {
    if (!Number.isFinite(quantity) || quantity <= 0) return;
    const role = row.hydraulicPart?.role ?? row.assemblyRole ?? "";
    if (role === "template-suction-instrument" || /-limit-switches-bracket$/.test(role)) return;
    if (row.option === "pressureTransducer" || /^(?:датчик(?:и)?(?:\s|$)|преобразователь\s+давления)/i.test(row.name)) counts.sensors += quantity;
    else if (role === "pressure-switch" || role.endsWith("-sensor-relay") || /^реле(?:\s|$)/i.test(row.name)) counts.relays += quantity;
    else if (role.endsWith("-limit-switches-kit")) counts.ekf += 2 * quantity; // РЕОН KZ-8111, два выключателя в комплекте.
    else if (role.endsWith("-limit-switches-switch") || /^(?:концев(?:ой|ые)\s+выключател|концевик|УКПЗА|устройство\s+контроля\s+положения.*УКПЗА)/i.test(row.name)) {
      const model = [row.name, row.details, row.equipmentId].join(" ");
      if (/УКПЗА/i.test(model)) counts.ukpza += quantity;
      else if (/EKF|[TKТК][ZЗ][-\s]?8111|кипиа-004-r0028/i.test(model)) counts.ekf += quantity;
      else counts.otherSwitches += quantity;
    }
  }
  for (const row of items) {
    if (row.generatedBy === "station" && row.assemblyRole?.startsWith(prefix)) continue;
    count(row, row.quantity);
    // Older projects keep the switches inside the assembly. Newer ones have separate multiplied rows.
    if (row.hydraulicAssembly?.accounting === "assembly") {
      for (const part of row.hydraulicAssembly.parts) if (part.assemblyRole !== "product") count(part, part.quantity * row.quantity);
    }
  }
  return counts;
}

export function electricalKitItems(work: StationWork): SpecItem[] {
  const project = work.next, settings = project.entities["station-settings"] as SettingsEntity;
  const spec = project.entities["station-spec"] as SpecEntity;
  const preferences = settings.baseValues?.values?.preferences?.electrical;
  const errors = validateElectricalBaseValues(preferences);
  if (errors.length) return [{ position: "06.001", section: "electrical", option: "externalElectrical", generatedBy: "station",
    assemblyRole: prefix + "settings", name: "Сборочный комплект электрики", quantity: 1, unit: "компл.", price: null,
    details: "Проверьте базовые значения электрики", status: "clarify", technicalStatus: "incomplete", technicalNotes: errors }];
  const rules = electricalBaseValues(preferences);
  const separate = settings.cabinetSeparate === true;
  const fire = settings.stationType === "fire" || settings.stationType === "combined";
  const pumpCable = (separate ? "ВВГЭнг(А)-" : "ВВГнг(А)-") + (fire ? "FRLS" : "LS");
  const length = separate ? settings.pumpCableLengthM : rules.frameCableLengthM;
  const run = typeof length === "number" && Number.isFinite(length) && length > 0 ? length : undefined;
  const components = new Map(work.resources.components?.items.filter(item => item.catalogId === electricalKitCatalog.id).map(item => [item.id, item]));
  const rows = new Map<string, SpecItem>();
  function add(key: string, name: string, quantity: number, unit: string, detail: string, notes: string[] = [], componentKey = key) {
    let row = rows.get(key);
    if (!row) {
      const material = components.get(electricalComponentId(componentKey));
      const price = material?.prices.find(p => p.currency === "RUB" && Number.isFinite(p.amount) && p.amount > 0)?.amount ?? null;
      const field = (column: string) => material?.fields.find(f => f.column === column)?.value;
      const unitsPerSale = field("unitsPerSale"), retail = field("retailRub");
      const conversion = price !== null && typeof unitsPerSale === "number" && unitsPerSale > 1 && typeof retail === "number"
        ? format(retail) + " ₽ за " + unitsPerSale + " " + unit + " = " + format(price) + " ₽/" + unit : "";
      const source = material && [field("product"), field("etmCode") && "ЭТМ " + field("etmCode"), field("priceStatus"), conversion].filter(Boolean).join(" · ");
      row = { position: "06." + String(rows.size + 1).padStart(3, "0"), section: "electrical", option: "externalElectrical",
        generatedBy: "station", assemblyRole: prefix + key, name, quantity: 0, unit, details: "", price, status: "selected", technicalStatus: "ready",
        ...(material ? { equipmentId: material.id, manufacturer: String(field("manufacturer") ?? ""), listPrice: price,
          priceCurrency: "RUB", description: source } : {}) };
      rows.set(key, row);
    }
    row.quantity = Number((row.quantity + quantity).toFixed(9));
    row.details = [row.details, detail].filter(Boolean).join(" · ");
    if (notes.length) {
      row.status = "clarify";
      row.technicalStatus = "incomplete";
      row.technicalNotes = [...new Set([...(row.technicalNotes ?? []), ...notes])];
    }
  }
  function cable(name: string, section: string | undefined, length: number, detail: string, componentKey?: string, notes: string[] = []) {
    const designation = [name, section].filter(Boolean).join(" ");
    add("cable/" + designation, designation, length, "м", detail, notes, componentKey);
    const rule = conduitForSection(rules.conduits, section), dn = rule?.dn;
    const conduit = dn ? "Гофра DN" + dn : "Гофра для " + (section ?? name) + " (DN уточнить)";
    const basis = rule && rule.section !== section ? " (по сечению " + rule.section + ")" : "";
    add("conduit/" + (dn ?? section ?? name), conduit, length, "м", designation + " — " + format(length) + " м" + basis,
      [...notes, ...(!dn ? [section ? "Укажите DN гофры для " + section + " в базовых значениях." : "Для выбора гофры требуется сечение кабеля."] : [])],
      dn ? "conduit-" + dn : undefined);
  }

  let pumps = 0;
  const countNotes: string[] = [];
  for (const circuit of secondaryStationEnabled(settings) ? [1, 2] : [1]) {
    const input = project.entities[circuit === 1 ? "system-input" : "system-input-2"] as InputEntity;
    const pump = work.resources.pumps?.find(p => p.id === input.selectedPumpId);
    const { workingPumpCount: working, reservePumpCount: reserve } = input;
    const validCount = Number.isInteger(working) && working! >= 1 && working! <= MAX_WORKING_PUMPS &&
      Number.isInteger(reserve) && reserve! >= 0 && reserve! <= MAX_RESERVE_PUMPS;
    const count = validCount ? working! + reserve! : 0;
    pumps += count;
    const current = pump && pumpMotorCurrent(pump);
    const ampacity = current ? current.currentA + rules.currentReserveA : null;
    const rating = separate ? "shieldedA" : "plainA";
    const size = ampacity === null ? undefined : PUMP_CABLE_SIZES.find(row => row[rating] >= ampacity);
    const label = "Контур " + circuit;
    const terminalNotes: string[] = [], notes: string[] = [];
    if (!validCount) {
      const message = label + " — укажите количество рабочих и резервных насосов.";
      notes.push(message);
      terminalNotes.push(message);
      countNotes.push(message);
    }
    if (!pump) notes.push(label + " — выберите насос.");
    else if (!current) notes.push(label + " — у насоса отсутствуют ток и мощность.");
    else if (!size) notes.push(label + " — ток с запасом " + format(ampacity!) + " А превышает диапазон таблицы кабелей.");
    if (run === undefined) notes.push("Укажите длину кабеля на один насос в опросном листе.");
    const detail = [label + (pump ? " — " + pump.model : ""), current && (
      (current.source === "power" ? "расчёт по мощности при " + current.voltageV + " В и cos φ 0,87" : "паспортный ток") +
      " " + format(current.currentA) + " А + " + format(rules.currentReserveA) + " А"),
      size && "допустимо " + size[rating] + " А по таблице " + (separate ? "ВВГЭНГ-LS" : "ВВГнг-LS"),
      (validCount ? count : "?") + " нас. × " + (run == null ? "?" : format(run)) + " м"].filter(Boolean).join(" · ");
    const core = size?.section.slice(2);
    const mm2 = core?.replace(",", ".");
    const family = (separate ? "shielded-" : "") + (fire ? "frls" : "ls");
    cable("Кабель " + pumpCable, size?.section, count * (run ?? 0), detail, mm2 && "power-" + family + "-" + mm2, notes);
    if (!size) terminalNotes.push("Для подбора наконечника требуется сечение жилы силового кабеля.");
    add("ring-terminal/" + (mm2 ?? "?"), core ? "Наконечник под кольцо " + core + " мм²" : "Наконечник под кольцо (сечение уточнить)",
      2 * count, "шт.", label + " · 2 шт. на насос", terminalNotes, mm2 && "ring-" + mm2);
  }
  const devices = instrumentCounts(spec.items);
  const signalDevices = devices.sensors + devices.relays;
  if (signalDevices) cable("Кабель МКЭШнг(А)-LS", "2×0,5", signalDevices * signalLengthM,
    "Датчики — " + devices.sensors + ", реле — " + devices.relays + ". По 2 м на прибор", "signal-pressure");
  if (devices.ekf) cable("Кабель КПСЭнг(А)-FRLS", "1×2×0,5", devices.ekf * signalLengthM, devices.ekf + " концевиков EKF / РЕОН × 2 м", "signal-ekf");
  if (devices.ukpza) cable("Кабель КПСнг(А)-FRLS", "3×2×0,5", devices.ukpza * signalLengthM, devices.ukpza + " концевиков УКПЗА × 2 м", "signal-ukpza");
  if (devices.otherSwitches) cable("Кабель концевого выключателя", undefined, devices.otherSwitches * signalLengthM,
    devices.otherSwitches + " концевиков × 2 м", undefined, ["Уточните исполнение концевика и марку кабеля."]);
  add("heat-shrink", "Трубка термоусаживаемая", 5 * pumps, "шт.", "8/4 мм · отрезок 100 мм · 5 шт. на насос", countNotes);
  add("tie", "Стяжка кабельная", 5 * pumps, "шт.", "5 шт. на насос", countNotes);
  add("kup", "КУП КУП2603-И", 1, "шт.", "1 шт. на станцию");
  const switches = devices.ekf + devices.ukpza + devices.otherSwitches;
  add("tag", "Бирка треугольная на кабель", 2 * (pumps + signalDevices + switches), "шт.",
    "2 × (" + pumps + " нас. + " + devices.sensors + " датч. + " + devices.relays + " реле + " + switches + " конц.)", countNotes);
  add("earth-wire", "Провод ПуГВ 1×2,5 жёлто-зелёный", 2, "м", "2 м на станцию");
  return [...rows.values()];
}

export function applyElectricalKit(work: StationWork): StationWork {
  const spec = work.next.entities["station-spec"] as SpecEntity;
  const items = spec.items.filter(i => !(i.generatedBy === "station" && i.assemblyRole?.startsWith(prefix)));
  return { ...work, next: { ...work.next, entities: { ...work.next.entities,
    "station-spec": { ...spec, items: [...items, ...electricalKitItems(work)] },
  } } };
}
