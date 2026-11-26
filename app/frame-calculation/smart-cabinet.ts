import stands from "../../data/smart-cabinet-stand-models.json";
import { smartCabinetBody, smartCabinetPattern } from "../smart-cabinet-mounting";
import { FRAME_PROFILE_SLOT_RADIUS_MM, frameProfileSlots, type FrameHardware } from "../model-editor/frame-hardware";
import { readCabinetDimensions, type CabinetDimensions } from "../control-cabinet-dimensions";
import type { SpecEntity, SettingsEntity } from "../project-config";
import type { StationWork } from "../station-specification";

type Pair = [number, number];
type Side = "left" | "right";
type Frame = "bent" | "channel";
export type SmartCabinetSize = CabinetDimensions & { standsOnly?: true };
export type SmartCabinetMount = {
  mode: "direct" | "drilled" | "profiles"; stand: "smart-1500x250";
  standColumnsMm: Pair; cabinetColumnsMm: Pair; levelsMm: Pair; cabinetCenterHeightMm: number;
  cabinetSize?: CabinetDimensions; profileRivetBoreMm?: 9;
  profileThroughOnly?: true; cabinetThroughAccess?: boolean; cabinetRivetHeadMaxMm?: number; cabinetFasteningIssue?: string;
  cabinetPointsMm: [number,number,number][]; clampMm: number | null; profileLengthMm?: number;
  newHoles: { side: Side; columnMm: number; heightMm: number; diameterMm: number }[]; source: string;
  cabinetFastening?: Omit<FrameHardware,"centers">; standFastening?: Omit<FrameHardware,"centers">;
};
export const smartStandPair = [stands.assets.left, stands.assets.right] as const;
const sides = ["left","right"] as const;
export const SMART_STAND_BASE_PITCH = 200;
export const SMART_STAND_MIN_SPAN = 560;
export const SMART_STAND_REVISION = "smart-pss2-rivet-m6-v4";
const boreMm = 9, webMm = 3, tolerance = .001;

export function selectedSmartCabinet(work: StationWork): SmartCabinetSize | undefined {
  const row = (work.next.entities["station-spec"] as SpecEntity).items.find(r=>r.option==="controlCabinet" && r.quantity>0);
  if (!row?.equipmentId) return;
  const smart = work.resources.smartCabinets?.find(c=>c.id===row.equipmentId);
  if (!smart && ((work.next.entities["station-settings"] as SettingsEntity).stationType !== "smart" ||
    !/^SMART-[23]-\d+(?:[.,]\d+)?(?:-\d+(?:[.,]\d+)?)?$/i.test(row.equipmentId) ||
    work.resources.cabinets?.some(c=>c.id===row.equipmentId))) return;
  const dims = smart?.enclosureDimensions?.match(/^\s*(\d+)\s*[xх×]\s*(\d+)\s*[xх×]\s*(\d+)\s*(?:мм)?\s*$/i);
  const specSize = readCabinetDimensions(row.cabinetDimensions);
  const catalogSize = dims && {widthMm:+dims[1],heightMm:+dims[2],depthMm:+dims[3]};
  const size = specSize ?? catalogSize;
  if (!size) return;
  const body = smartCabinetBody(size.widthMm,size.heightMm,size.depthMm);
  const enclosure = smart?.items?.find(i=>i.role==="enclosure");
  if (enclosure && enclosure.component?.article?.trim().toUpperCase() !== body?.manufacturerArticle ||
      catalogSize && (size.widthMm !== catalogSize.widthMm || size.heightMm !== catalogSize.heightMm || size.depthMm !== catalogSize.depthMm)) {
    return {...size,standsOnly:true};
  }
  return size;
}

function standFace(frame:Frame, side:Side, baseX:number) {
  const channel = frame==="channel";
  const part = smartStandPair[(side==="left") !== channel ? 0 : 1];
  const column = (z:number)=>baseX+(channel?1:-1)*(z-part.mountingCenter[2]);
  const axis = column(part.cabinetPoints[0][2]);
  const edges = part.cabinetFaceFlatZMm.map(column).sort((a,b)=>a-b);
  const bounds = [part.bounds[2],part.bounds[5]].map(column).sort((a,b)=>a-b);
  const heights = part.cabinetPoints.map(p=>p[1]-part.mountingCenter[1]).sort((a,b)=>a-b);
  return {axis,edges,bounds,heights,factoryBore:part.cabinetBoreMm};
}

export function smartStandPitch(size:SmartCabinetSize, frame:Frame) {
  const pattern = !size.standsOnly && smartCabinetPattern(size.widthMm,size.heightMm,size.depthMm);
  const span = pattern ? pattern.columnsMm[1]-pattern.columnsMm[0] : size.widthMm;
  return Math.max(SMART_STAND_MIN_SPAN,span - standFace(frame,"right",0).axis + standFace(frame,"left",0).axis);
}
function nearestShift(columns:Pair,length:number,margin:number,limits:number[][]) {
  const shifts=[0,...limits.flatMap(([lo,hi])=>[Math.floor(lo),Math.ceil(hi)])].sort((a,b)=>Math.abs(a)-Math.abs(b)||a-b);
  return shifts.find(dx=>columns.every(x=>Math.abs(x+dx)<=length/2-margin)&&limits.every(([lo,hi])=>dx<=lo||dx>=hi));
}

/** Hole coordinates stay in the cabinet view, centred between the two feet. */
export function smartCabinetMount(size:SmartCabinetSize, spacing:number, frame:Frame): SmartCabinetMount | undefined {
  if (size.standsOnly) return;
  const pattern = smartCabinetPattern(size.widthMm,size.heightMm,size.depthMm);
  if (!pattern || !Number.isFinite(spacing) || spacing < SMART_STAND_MIN_SPAN) return;
  const faces = sides.map((side,i)=>standFace(frame,side,(i-.5)*spacing));
  const cabinetColumnsMm:Pair=[...pattern.columnsMm];
  const direct = cabinetColumnsMm[1]-cabinetColumnsMm[0]>=SMART_STAND_MIN_SPAN && faces.every((f,i)=>cabinetColumnsMm[i]-boreMm/2-webMm>=f.edges[0] &&
    cabinetColumnsMm[i]+boreMm/2+webMm<=f.edges[1]);
  // Both the foot grid and each actual row on the upright must span 560 mm.
  // At 560..562 mm the factory bores are too close, so drill separate seats.
  const factorySpanOK=faces[1].axis-faces[0].axis>=SMART_STAND_MIN_SPAN;
  const standColumnsMm:Pair = direct ? [...cabinetColumnsMm] : factorySpanOK?[faces[0].axis,faces[1].axis]:[-spacing/2,spacing/2];
  const span=2*Math.max(...standColumnsMm.map(x=>Math.abs(x)+8+webMm),...cabinetColumnsMm.map(x=>Math.abs(x)+9+webMm));
  const profileLengthMm=span<=600?600:span<=800?800:Math.ceil(span/50)*50;
  let profileThroughOnly=false;
  // An Ø18 washer bridges an Ø11 slot. Reserve 2 mm around it for the
  // nut socket and keep the blind side open beyond the folded post.
  const toolRadius=11;
  const accessLimits=cabinetColumnsMm.flatMap(x=>faces.map(f=>[f.bounds[0]-toolRadius-x,f.bounds[1]+toolRadius-x]));
  let cabinetThroughAccess=faces.every((f,i)=>cabinetColumnsMm[i]>=f.edges[0]+toolRadius&&cabinetColumnsMm[i]<=f.edges[1]-toolRadius);
  if (!direct) {
    const slotClearance=FRAME_PROFILE_SLOT_RADIUS_MM+boreMm/2+2;
    const slots=frameProfileSlots({version:1,length:profileLengthMm,holes:standColumnsMm.map(x=>profileLengthMm/2-x)});
    // Keep the Ø13 rivet head completely on the flat 2 mm web. Moving the
    // cabinet along the pair of profiles preserves its factory bolt pattern.
    const limits=cabinetColumnsMm.flatMap(x=>[
      ...faces.map(f=>[f.bounds[0]-6.5-x,f.bounds[1]+6.5-x]),
      ...slots.map(([a,b])=>[profileLengthMm/2-x-b-slotClearance,profileLengthMm/2-x-a+slotClearance])
    ]);
    let shift=nearestShift(cabinetColumnsMm,profileLengthMm,6.5,limits);
    if(shift===undefined){
      shift=nearestShift(cabinetColumnsMm,profileLengthMm,toolRadius,accessLimits);
      profileThroughOnly=true;
    }
    if(shift===undefined)return;
    cabinetThroughAccess=cabinetColumnsMm.every(x=>Math.abs(x+shift)<=profileLengthMm/2-toolRadius)&&accessLimits.every(([lo,hi])=>shift<=lo||shift>=hi);
    for(const i of [0,1])cabinetColumnsMm[i]+=shift;
  }
  let cabinetRivetHeadMaxMm=2*Math.min(...faces.flatMap((f,i)=>[cabinetColumnsMm[i]-f.edges[0],f.edges[1]-cabinetColumnsMm[i]]));
  if(!direct&&!profileThroughOnly){
    const slots=frameProfileSlots({version:1,length:profileLengthMm,holes:standColumnsMm.map(x=>profileLengthMm/2-x)});
    const centers=cabinetColumnsMm.map(x=>profileLengthMm/2-x);
    cabinetRivetHeadMaxMm=2*Math.min(10,...centers.flatMap(z=>[z,profileLengthMm-z,...slots.map(([a,b])=>Math.max(a-z,z-b)-FRAME_PROFILE_SLOT_RADIUS_MM)]));
  }
  // Preserve the factory top hole where possible. If a new bore would overlap an
  // existing one, move both rows together; the rear pattern of the cabinet is fixed.
  const candidates = new Set<number>();
  for (const [i,face] of faces.entries()) {
    const dx = Math.abs(face.axis-standColumnsMm[i]);
    const clearance = Math.sqrt(Math.max(0,((boreMm+face.factoryBore)/2+webMm)**2-dx**2));
    for (const h of face.heights) for (const offset of pattern.rowsMm) {
      for(const delta of [0,clearance,-clearance]) candidates.add(h-offset+delta);
    }
  }
  let best:SmartCabinetMount|undefined;
  for(const center of [...candidates].sort((a,b)=>b-a)) {
    const levelsMm = pattern.rowsMm.map(y=>center+y) as Pair;
    const newHoles:SmartCabinetMount["newHoles"]=[];
    const fits=faces.every((face,i)=>levelsMm.every(heightMm=>{
      if (heightMm < face.heights[0]-tolerance || heightMm > face.heights.at(-1)!+tolerance) return false;
      const columnMm=standColumnsMm[i],dx=columnMm-face.axis;
      // A profile's through-bolt M8 fits the existing Ø11.5. The M6 rivet
      // requires a new Ø9 seat even when the cabinet aligns with a factory hole.
      if (!direct && factorySpanOK && face.heights.some(h=>Math.hypot(dx,h-heightMm)<=(face.factoryBore-8)/2-.25)) return true;
      if (face.heights.some(h=>Math.hypot(dx,h-heightMm)<(boreMm+face.factoryBore)/2+webMm-tolerance)) return false;
      newHoles.push({side:sides[i],columnMm,heightMm,diameterMm:boreMm});
      return true;
    }));
    if (!fits || best && best.newHoles.length<=newHoles.length) continue;
    best={mode:direct?(newHoles.length?"drilled":"direct"):"profiles",stand:"smart-1500x250",
      cabinetSize:{widthMm:size.widthMm,heightMm:size.heightMm,depthMm:size.depthMm},
      standColumnsMm,cabinetColumnsMm,levelsMm,cabinetCenterHeightMm:center,clampMm:pattern.clampMm,
      cabinetPointsMm:pattern.columnsMm.flatMap(x=>pattern.rowsMm.map(y=>[x,y,0] as [number,number,number])),
      newHoles,source:pattern.source,cabinetThroughAccess,...(!profileThroughOnly?{cabinetRivetHeadMaxMm}:{}),
      ...(direct?{}:{profileLengthMm,...(profileThroughOnly?{profileThroughOnly:true}:{profileRivetBoreMm:9})})};
  }
  return best;
}
