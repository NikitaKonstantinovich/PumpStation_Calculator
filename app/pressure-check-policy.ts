import type { SettingsEntity, SpecItem } from "./project-config";

/** Only an explicit project setting enables pressure validation. */
export const pressureChecksEnabled = (settings: Pick<SettingsEntity, "pressureChecksEnabled">) => settings.pressureChecksEnabled === true;

/** Restore only the status that existed before pressure checks were applied. */
export function withoutPressureChecks(item: SpecItem): SpecItem {
  if (!item.inletPressureCheck && !item.dischargePressureCheck) return item;
  const status = item.inletPressureCheck?.baseStatus ?? item.dischargePressureCheck?.baseStatus ?? item.status;
  return { ...item, status, inletPressureCheck: undefined, dischargePressureCheck: undefined };
}
