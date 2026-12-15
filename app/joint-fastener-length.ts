import { engineeringOperation, registerOperation } from "./engineering/runtime";

export function minimumStandardBoltLength(calculatedLengthMm: number): number {
  return Number((calculatedLengthMm - 2).toFixed(9));
}
/** M12 DIN 975 stock is cut to the first whole millimetre that fits both ends. */
export function m12StudCutLength(name: string, diameter: number, stockLength: number | null, minimum: number | null): number | null {
  if (diameter !== 12 || stockLength !== 1000 || !/^Шпилька .*\bDIN\s*975\b/i.test(name) ||
      minimum === null || !Number.isFinite(minimum) || minimum <= 0 || minimum > stockLength) return null;
  return Math.ceil(minimum);
}
/** Existing station rule: one nut/washer/protrusion for a bolt, two for a stud.
 * grip is the entire physical stack including actual gaskets and collar lips. */
export function coreJointFastenerLength(grip: number, nut: number, washer: number, ends: 1 | 2): number {
  return grip + ends * (nut + washer + 5);
}

export function jointFastenerLength(...args: Parameters<typeof coreJointFastenerLength>): ReturnType<typeof coreJointFastenerLength> {
  return engineeringOperation("jointFastenerLength", coreJointFastenerLength, args);
}

registerOperation("jointFastenerLength", ["grip","nut","washer","ends"], coreJointFastenerLength);
