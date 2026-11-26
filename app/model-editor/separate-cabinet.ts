import type { SpecItem } from "../project-config";
import type { Assembly, Component, EditorState } from "./model";
import { parseChannelFrameAssembly } from "./channel-frame-assembly";

const mountingRole = /^(?:cabinet|stand-(?:left|right)|profile-(?:upper|lower))$/;
const mountingId = /^frame-(?:cabinet$|stand-(?:left|right)$|profile-(?:upper|lower)$|hardware-(?:cabinet|stand|profile)(?:-|$))/;
const dedicatedCatalogPart = /^frame-hardware-(?:stand-(?:left|right)(?:-1800)?|profile-(?:600|800))$/;
const cabinetRowRole = /^frame\/(?:stand-left|stand-right|profile|cabinet-body-mount|bolt-m8-(?:25|35|40)|washer-m8|rivet-m8)$/;

export function isCabinetModelRow(row: SpecItem): boolean {
  return row.option === "controlCabinet" || cabinetRowRole.test(row.assemblyRole ?? "");
}

const stagingKey = (position: string, equipmentId: string) => `spec-${position}-equipment:${equipmentId}`;

function fingerprintFields(fingerprint: string): unknown[] {
  try {
    const fields: unknown = JSON.parse(fingerprint);
    if (Array.isArray(fields)) return fields;
  } catch { /* Older fingerprints may be absent or truncated. */ }
  return [];
}

export function hadSeparateCabinet(assembly: Assembly, frame: Component): boolean {
  if (assembly.separateCabinetEquipmentId !== undefined || frame.channelFrame?.cabinetSeparate === true) return true;
  return fingerprintFields(assembly.sourceFingerprint).some(v => !!v && typeof v === "object" &&
    "kind" in v && v.kind === "settings" && "cabinetSeparate" in v && v.cabinetSeparate === true);
}

// The saved fingerprint includes the specification that produced the staging
// IDs. Use its row and role when the current specification has been renumbered.
function savedStagingRows(fingerprint: string): Map<string, boolean> {
  const result = new Map<string, boolean>();
  const rows = fingerprintFields(fingerprint).find(value => Array.isArray(value) && value.some(r => Array.isArray(r) && r[1] === "controlCabinet"));
  if (Array.isArray(rows)) for (const r of rows) {
    if (Array.isArray(r) && typeof r[0] === "string" && typeof r[4] === "string")
      result.set(stagingKey(r[4], r[0]), r[1] === "controlCabinet" || typeof r[5] === "string" && cabinetRowRole.test(r[5]));
  }
  return result;
}

/** A saved frame predating the change of mounting may still carry dedicated
 * stand rails and drilling. Preserve members that also support another part. */
function withoutCabinetMounting(frame: Component): Component {
  if (frame.id !== "frame" || frame.kind !== "frame") return frame;
  const drilling = frame.frameDrilling;
  const channel = frame.channelFrame;
  const oldPorts = frame.ports ?? [];
  const ports = oldPorts.filter(p => !/^(?:stand-[12]\/|cabinet-hole-\d+$)/.test(p.id));
  const holes = drilling?.holes.filter(h => !/^stand-[12]$/.test(h.owner));
  const changedDrilling = drilling && holes && holes.length !== drilling.holes.length;
  const changedChannel = channel && (channel.cabinet || channel.cabinetAdapter || channel.holes.some(h => h.owner === "cabinet") ||
    channel.members.some(m => m.id.startsWith("cabinet-") && !channel.holes.some(h => h.memberId === m.id && h.owner !== "cabinet")));
  if (!changedDrilling && !changedChannel && ports.length === oldPorts.length) return frame;
  const result = { ...frame, ports };
  if (changedDrilling) result.frameDrilling = { ...drilling, holes };
  if (channel && changedChannel) {
    const otherHoles = channel.holes.filter(h => h.owner !== "cabinet");
    const members = channel.members.filter(m => !m.id.startsWith("cabinet-") || otherHoles.some(h => h.memberId === m.id));
    result.channelFrame = { ...channel, cabinet: null, cabinetSeparate: true, members, holes: otherHoles };
    delete result.channelFrame.cabinetAdapter;
    if (channel.verticalClearances) result.channelFrame.verticalClearances = { ...channel.verticalClearances, standGapsMm: [], motorMm: null };
    if (frame.channelFrameAssembly) result.channelFrameAssembly = parseChannelFrameAssembly(frame.channelFrameAssembly, result.channelFrame);
  }
  return result;
}

/** Remove the station cabinet and its own attachments, including superseded
 * catalogue staging rows. Keep independently inserted library components. */
export function removeSeparateCabinet(assembly: Assembly, cabinetSeparate: boolean, items: readonly SpecItem[] = []): Assembly {
  if (!cabinetSeparate) return assembly;
  const cabinetIds = new Set(items.filter(r => r.option === "controlCabinet").map(r => r.equipmentId));
  if (assembly.separateCabinetEquipmentId) cabinetIds.add(assembly.separateCabinetEquipmentId);
  for (const c of assembly.components) {
    if (c.id === "frame-cabinet" || c.frameMount?.role === "cabinet") cabinetIds.add(c.equipmentId);
    if (c.channelFrame?.cabinet) cabinetIds.add(c.channelFrame.cabinet.data.equipmentId);
  }
  const staging = new Map(items.filter(r => r.equipmentId).map(r => [stagingKey(r.position, r.equipmentId!), isCabinetModelRow(r)]));
  let previousRows: Map<string, boolean> | undefined;
  const removed = new Set<string>();
  for (const c of assembly.components) {
    if (c.kind !== "equipment") continue;
    const mount = c.frameMount;
    if (mountingId.test(c.id) || mountingRole.test(mount?.role ?? "") || mount && mountingId.test(mount.parentId) || c.sourceKey === "cabinet-envelope") {
      removed.add(c.id);
      continue;
    }
    if (!c.id.startsWith("spec-") || !c.equipmentId || c.sourceKey !== `equipment:${c.equipmentId}`) continue;
    const key = c.id.replace(/-\d+$/, "");
    if (!staging.has(key)) previousRows ??= savedStagingRows(assembly.sourceFingerprint);
    const cabinetRow = staging.get(key) ?? previousRows?.get(key);
    if (cabinetRow ?? (cabinetIds.has(c.equipmentId) || dedicatedCatalogPart.test(c.equipmentId))) removed.add(c.id);
  }
  const attached = (c: Component) => c.frameMount && removed.has(c.frameMount.parentId) || c.fastener?.members.some(id => removed.has(id));
  for (let before = -1; before !== removed.size; ) {
    before = removed.size;
    for (const c of assembly.components) if (attached(c)) removed.add(c.id);
  }
  const frame = assembly.components.find(c => c.id === "frame" && c.kind === "frame");
  const cleanFrame = frame && withoutCabinetMounting(frame);
  if (!removed.size && frame === cleanFrame) return assembly;
  return { ...assembly, components: assembly.components.filter(c => !removed.has(c.id)).map(c => c === frame && cleanFrame ? cleanFrame : c),
    ...(assembly.lineJoints ? { lineJoints: assembly.lineJoints.filter(j => !removed.has(j.a.componentId) && !removed.has(j.b.componentId)) } : {}) };
}

export function editorWithoutSeparateCabinet(editor: EditorState, cabinetSeparate: boolean, items?: readonly SpecItem[]): EditorState {
  if (!cabinetSeparate || !editor.assembly) return editor;
  const assembly = removeSeparateCabinet(editor.assembly, true, items);
  if (assembly === editor.assembly) return editor;
  const keptIds = new Set(assembly.components.map(c => c.id));
  const removedIds = new Set(editor.assembly.components.filter(c => !keptIds.has(c.id)).map(c => c.id));
  const next = { ...editor, assembly, referencePoints: (editor.referencePoints ?? []).filter(p => !removedIds.has(p.componentId)) };
  if (next.selectedId && removedIds.has(next.selectedId)) {
    next.selectedId = null;
    delete next.selectedPieceId;
  } else if (next.selectedId === "frame" && next.selectedPieceId?.startsWith("cabinet-")) {
    const frame = assembly.components.find(c => c.id === "frame");
    if (!frame?.channelFrame?.members.some(m => m.id === next.selectedPieceId)) delete next.selectedPieceId;
  }
  if (editor.objectSnaps?.face && removedIds.has(editor.objectSnaps.face.componentId)) {
    next.objectSnaps = { ...editor.objectSnaps, plane: editor.objectSnaps.plane === "face" ? "XY" : editor.objectSnaps.plane };
    delete next.objectSnaps.face;
  }
  return next;
}
