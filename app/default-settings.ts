import type { SettingsEntity } from "./project-config";
import type { AppliedBaseValues } from "./base-values";

export const defaultProjectSettings = (baseValues?: AppliedBaseValues): SettingsEntity => ({
  kind: "settings", manualOptions: [], inletHead: null, pressureChecksEnabled: false, geometryEnabled: false, stationType: "utility", combinedCircuitsSimultaneous: false,
  cabinetSize: undefined,
  membraneTank: false, membraneTankVolume: 8, cabinetSeparate: false, vibrationCompensators: false, dendorValves: false, collectorPlugs: false,
  isolatingValves: false, jockeyPump: false, usdRate: 85, cnyRate: 13,
  manufacturerDiscounts: { cnp: 45, aquastrong: 55, onis: 0, vandjord: 25, wellmix: 35 },
  ...(baseValues ? { baseValues, usdRate: baseValues.values.financial.usdRate, cnyRate: baseValues.values.financial.cnyRate, manufacturerDiscounts: { ...baseValues.values.financial.discounts } as SettingsEntity["manufacturerDiscounts"] } : {}),
});
