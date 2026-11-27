import type { InputEntity, ProjectConfig, SettingsEntity } from "./project-config";
import type { CollectorsEntity } from "./collector-project";
import { MAX_WORKING_PUMPS } from "./pump-counts";
import { baseSettingsIdentity } from "./base-values";
import { FRAME_RULE_REVISION } from "./frame-selection";
import { FIRE_PUMP_INSTRUMENTS_REVISION, needsFirePumpRelays } from "./fire-pump-instruments";
import { TANK_LAYOUT_REVISION, usesTankInsertion } from "./tank-connection";
import { VALVE_LIMIT_SWITCHES_REVISION } from "./valve-limit-switches";

export const secondaryStationEnabled = (settings: SettingsEntity) => settings.stationType === "combined" || settings.stationType === "fire" && settings.jockeyPump;

export function validStationInput(input: InputEntity) {
  return input.calculated && [input.flowRate, input.head, input.staticHead, input.workingPumpCount, input.reservePumpCount].every(value => typeof value === "number" && Number.isFinite(value)) &&
    input.flowRate! > 0 && input.head! > 0 && input.staticHead! >= 0 && input.staticHead! <= input.head! &&
    Number.isInteger(input.workingPumpCount) && input.workingPumpCount! >= 1 && input.workingPumpCount! <= MAX_WORKING_PUMPS &&
    Number.isInteger(input.reservePumpCount) && input.reservePumpCount! >= 0 && input.reservePumpCount! <= 3;
}

export function specificationSourceFingerprint(project: ProjectConfig) {
  const e = project.entities, settings = e["station-settings"] as SettingsEntity, collectors = e["station-collectors"] as CollectorsEntity;
  return JSON.stringify([FRAME_RULE_REVISION, e["system-input"], secondaryStationEnabled(settings) ? e["system-input-2"] : null, baseSettingsIdentity(settings), e["station-dn"],
    ...[collectors.suction, collectors.discharge].map(card => [card.overrides, card.spacing1, card.spacing2, card.eccentric]),
    ...(settings.dendorValves !== true ? [VALVE_LIMIT_SWITCHES_REVISION] : []),
    ...(usesTankInsertion(settings) ? [TANK_LAYOUT_REVISION] : []),
    ...(needsFirePumpRelays(settings, e["system-input"] as InputEntity) ? [FIRE_PUMP_INSTRUMENTS_REVISION] : [])]);
}
