import type { Pump } from "./pump-catalog";

export const SECONDARY_VERTICAL_REQUIRED = "При вертикальном насосе первого контура выберите вертикальный насос второго контура.";

export function pumpFrameOrientation(pump?: Pick<Pump, "mounting" | "dimensions"> | null): "horizontal" | "vertical" | undefined {
  const value = pump?.mounting?.orientation ?? pump?.dimensions?.installation_orientation ?? pump?.dimensions?.orientation;
  return value === "horizontal" || value === "vertical" ? value : undefined;
}

/** The catalogue classifies inline pumps as vertical unless the execution specifies horizontal installation. */
export function verticalFramePump(pump: {type?: string; orientation?: "horizontal" | "vertical"}) {
  return pump.type === "vertical_multistage" || (pump.type === "inline" && pump.orientation !== "horizontal");
}

export function isVerticalPump(pump: Pick<Pump, "type" | "mounting" | "dimensions"> | null | undefined): boolean {
  return !!pump && verticalFramePump({type: pump.type, orientation: pumpFrameOrientation(pump)});
}
