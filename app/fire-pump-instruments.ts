import type { AssemblyComponent } from "./suction-catalog";
import type { InputEntity, ProjectConfig, SettingsEntity } from "./project-config";
import type { lineSpecParts } from "./line-spec-parts";
import { selectDischargeInstruments } from "./suction-instruments";
import { INSTRUMENT_SIDE_FITTINGS } from "./instrument-connection";
import { dischargeInstrumentPressure } from "./instrument-pressure";
import { pressureChecksEnabled } from "./pressure-check-policy";
import type { Pump } from "./pump-catalog";

export const FIRE_PUMP_INSTRUMENTS_REVISION = "fire-pump-air-vent-relay-v1";
export const FIRE_PUMP_RELAY_MOUNT = "Клапан сброса воздуха в патрубке насоса → футорка G1/2 НР–G1/4 ВР → реле давления";
export const FIRE_PUMP_RELAY_SEAL_METRES = .2;

/** The threshold uses working pumps only. Once reached, the reserve pumps also get a relay. */
export function needsFirePumpRelays(settings: SettingsEntity, primary: InputEntity) {
  return (settings.stationType === "fire" || settings.stationType === "combined") && (primary.workingPumpCount ?? 0) >= 2;
}

export function addFirePumpInstruments(parts: ReturnType<typeof lineSpecParts>, items: AssemblyComponent[], project: ProjectConfig, pumps?: readonly Pump[] | null) {
  const primary = project.entities["system-input"] as InputEntity, settings = project.entities["station-settings"] as SettingsEntity;
  if (!primary.calculated || !needsFirePumpRelays(settings, primary)) return;
  const count = primary.workingPumpCount! + (primary.reservePumpCount ?? 0);
  const rating = dischargeInstrumentPressure(project, pumps, "primary");
  const bush = items.find(item => item.id === INSTRUMENT_SIDE_FITTINGS.bush);
  const relay = selectDischargeInstruments(items, rating.headM, rating, pressureChecksEnabled(settings)).find(item => item.role === "pressure-switch")!;
  parts.add("primary-sensor-bush", "Футорка 1/2 НР–1/4 ВР для реле давления насоса", count, FIRE_PUMP_RELAY_MOUNT, bush);
  parts.add("primary-sensor-relay", "Реле давления выхода насоса на рабочую точку", count,
    `${relay.details} · ${FIRE_PUMP_RELAY_MOUNT}`, relay.item, "шт.", undefined, relay.description,
    relay.warning ? "confirmation" : relay.item ? undefined : "clarify");
  parts.flax("primary-sensor-seals", count * FIRE_PUMP_RELAY_SEAL_METRES, `${FIRE_PUMP_RELAY_MOUNT}. Два резьбовых соединения по 0,1 м на насос.`);
}
