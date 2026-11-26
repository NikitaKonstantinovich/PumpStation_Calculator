import { channelBounds, resolveChannelRules } from "./channel-common";
import type { ChannelGeometry, ChannelInputs, ChannelProfile, ChannelPump, ChannelRules } from "./channel-types";
import { pumpRowEnvelope, type FrameEstimate } from "./estimate";
import { positive, type PumpPlan } from "./types";
import { roundVerticalFrameWidth, VERTICAL_FRAME_MIN_WIDTH_MM, verticalFramePump } from "./vertical-channel";

export type ChannelEstimate = FrameEstimate & Pick<ChannelGeometry, "profile" | "heightMm" | "members">;
type EstimatePump = ChannelPump & { plan?: PumpPlan; flangeSpanMm?: number };

export function estimateChannelFrame(
  pumps: EstimatePump[], profile: ChannelProfile, inputs: ChannelInputs, saved?: Partial<ChannelRules>,
): ChannelEstimate | null {
  const vertical = pumps.every(verticalFramePump);
  if (!vertical && pumps.some(p => !["horizontal_multistage", "end_suction"].includes(p.type))) return null;
  const rules = resolveChannelRules(saved), b = profile.width;
  const size = (pump: EstimatePump, axis: "X" | "Y") => {
    const bounds = pump.mounting?.verified && pump.mounting.bodyBounds;
    return (axis === "X" ? pump.plan?.rowMm : pump.plan?.depthMm) ??
      (channelBounds(bounds) ? bounds[`max${axis}`] - bounds[`min${axis}`] : null);
  };
  const row = pumpRowEnvelope(pumps, 32, p => size(p, "X"), (p, _, index, ordinal) => {
    const step = inputs.spacings?.[ordinal - 1] ?? (index > 0 ? p.spacing : null);
    return step?.source && ["confirmed", "conditional"].includes(step.status) ? step.mm : null;
  });
  if (!row) return null;
  const depths = pumps.map(p => {
    const depth = size(p, "Y");
    return positive(depth) ? depth + 2 * rules.edgeMarginMm : null;
  });
  if (!depths.every(positive)) return null;
  const roundHorizontal = (value: number) => Math.ceil(value / rules.roundingMm) * rules.roundingMm;
  const margin = vertical ? rules.edgeMarginMm : Math.max(rules.edgeMarginMm, b + rules.pumpWeldOffsetMm);
  const requiredLength = Math.max(row.spanMm + 2 * margin, 2 * rules.anchorEndMm + 1, vertical ? 2 * b * row.count : 3 * b);
  const lengthMm = vertical ? Number(requiredLength.toFixed(6)) : roundHorizontal(requiredLength);
  const widthMm = vertical ? roundVerticalFrameWidth(Math.max(...depths, VERTICAL_FRAME_MIN_WIDTH_MM)) : roundHorizontal(Math.max(...depths, 4*b));
  // Use nominal member positions to count end joints. This sketch stays in the costing stage.
  const members: ChannelEstimate["members"] = [];
  const add = (id: string, axis: "x" | "y", start: number, end: number, cross: number) =>
    members.push({ id, name: id, axis, start, end, cross, opening: 1, profileCode: profile.code });
  add("front", "x", 0, lengthMm, 0);
  add("rear", "x", 0, lengthMm, widthMm - b);
  if (vertical) {
    const count = 2 * row.count;
    for (let i = 0; i < count; i++) add(`pump-cross-${i}`, "y", b, widthMm - b, i * (lengthMm - b) / (count - 1));
  } else {
    add("left", "y", b, widthMm - b, 0);
    add("right", "y", b, widthMm - b, lengthMm - b);
    for (const i of [1, 2]) add(`pump-rail-${i}`, "x", b, lengthMm - b, i * (widthMm - b) / 3);
  }
  const accessories = [!inputs.cabinetSeparate && "шкаф", inputs.tank && "бак"].filter(Boolean);
  const note = "Предварительный расчёт основания по габаритам насосов и межосевому шагу. " +
    (vertical ? "Приняты две поперечные балки на насос." : "Приняты периметр и две опорные балки под рядом насосов.") +
    (accessories.length ? ` Металл под дополнительное оборудование (${accessories.join(", ")}) требует уточнения.` : "");
  return { lengthMm, widthMm, note, heightMm: profile.height, profile, members };
}
