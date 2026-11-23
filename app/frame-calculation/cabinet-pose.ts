import type { ChannelGeometry } from "./channel-types";

type Cabinet = NonNullable<ChannelGeometry["cabinet"]>;
/** A half-turn about the cabinet centre preserves the handedness of native CAD. */
export const cabinetDirection = (cabinet: Cabinet): 1 | -1 => cabinet.side === "suction" ? -1 : 1;
export function cabinetMountPoint(cabinet: Cabinet, x: number, y: number) {
  const direction = cabinetDirection(cabinet);
  return { x: cabinet.x + direction * x, y: cabinet.y + direction * y };
}
