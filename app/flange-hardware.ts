import stock from "../data/flange-hardware-supplement.json";
import frameStock from "../data/frame-fasteners-import.json";
import type { AssemblyComponent } from "./suction-catalog";

// Older component snapshots lack the priced M12 lengths used on CDM bases
// and small flange joints. Existing catalogue entries retain their own price.
export const cdmM12Bolts = frameStock.items.filter(item=>item.id.startsWith("frame-hardware-bolt-m12-"));
export const flangeHardware: AssemblyComponent[] = [...stock,...cdmM12Bolts];
export function missingFlangeHardware(items: AssemblyComponent[], currentFasteners = items.some(item => item.productCard === "fastener")): AssemblyComponent[] {
  const known = new Set(items.map(item => item.id));
  // Current product cards own the three stock supplements. Older snapshots still need the historical fallback.
  return (currentFasteners ? cdmM12Bolts : flangeHardware).filter(item => !known.has(item.id));
}
