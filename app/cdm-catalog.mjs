/** Apply the station catalogue's CDM execution scope to imports and older pins. */
export function applyCdmCatalogScope(snapshot) {
  const removed = new Set();
  for (const { variantId, pump } of snapshot.items) {
    if (pump.manufacturer !== "CNP" || pump.series !== "CDM") continue;
    if ([pump.inlet, pump.outlet].some(port => port?.connection_type === "oval_flange" ||
      port?.type === "oval_flange" || port?.flange_shape === "oval")) removed.add(variantId);
  }
  if (!removed.size) return snapshot;
  const items = snapshot.items.filter(item => !removed.has(item.variantId));
  return { ...snapshot, items, status: items.length ? "ready" : "empty",
    issues: snapshot.issues.filter(issue => !removed.has(issue.variantId)) };
}
