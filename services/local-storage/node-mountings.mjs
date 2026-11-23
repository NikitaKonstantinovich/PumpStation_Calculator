import { readFileSync } from "node:fs";
import { inlineConnectionReview } from "./node-inline-connections.mjs";

const manifest = JSON.parse(readFileSync(new URL("../../data/pump-mountings-reviewed.json", import.meta.url), "utf8"));
const bindings = new Map(manifest.rows.map(row => [row.variantId, row]));
const fasteners = JSON.parse(readFileSync(new URL("../../data/pump-fasteners-reviewed.json", import.meta.url), "utf8"));
const fastenerBindings = new Map(fasteners.rows.map(row => [row.variantId, row]));
const horizontal = JSON.parse(readFileSync(new URL("../../data/horizontal-frame-mounts.json", import.meta.url), "utf8"));
const horizontalInstallation = JSON.parse(readFileSync(new URL("../../data/horizontal-pump-installation-reviewed.json", import.meta.url), "utf8"));
const horizontalInstallationRows = new Map(horizontalInstallation.rows.map(row => [row.variantId, row]));
const mbl = JSON.parse(readFileSync(new URL("../../data/onis-mbl-fasteners-reviewed.json", import.meta.url), "utf8"));
const horizontalBindings = new Map([...horizontal.rows, ...mbl.rows].map(row => [row.variantId, row]));
const vertical = JSON.parse(readFileSync(new URL("../../data/vertical-pump-mountings-reviewed.json", import.meta.url), "utf8"));
const verticalBindings = new Map(vertical.rows.map(row => [row.variantId, row]));
const inline = JSON.parse(readFileSync(new URL("../../data/inline-pump-assembly-reviewed.json", import.meta.url), "utf8"));
const inlineBindings = new Map(inline.rows.map(row => [row.variantId, row]));
const inlineFasteners = JSON.parse(readFileSync(new URL("../../data/inline-frame-fasteners-reviewed.json", import.meta.url), "utf8"));
const inlineFastenerBindings = new Map(inlineFasteners.rows.map(row => [row.variantId, row]));
const foundationPlates = JSON.parse(readFileSync(new URL("../../data/pump-optional-foundation-plates.json", import.meta.url), "utf8"));
const plateTypesByModel = new Map(Object.entries(foundationPlates.models));
const plateConflicts = foundationPlates.fitConflicts ?? {};
const positive = n => typeof n === "number" && Number.isFinite(n) && n > 0;
const matches = (row, {variant,model,motor,manufacturer,series}) => row && row.modelId === String(model.id) && row.designation === variant.designation && row.article === variant.manufacturer_article && row.manufacturer === manufacturer && row.series === series && Object.entries(row.motor).every(([key,value]) => (motor?.[key]??null) === value);
export function catalogHorizontalInstallation(identity) {
  const row = horizontalInstallationRows.get(String(identity.variant.id));
  return matches(row, identity) && row.evidence?.sha256 ? row : undefined;
}
function validMounting(m, evidence) {
  const b=m?.bounds;
  return m?.verified===true && evidence?.sha256 && m.source && b &&
    [b.minX,b.maxX,b.minY,b.maxY].every(Number.isFinite) && b.minX<b.maxX && b.minY<b.maxY &&
    Array.isArray(m.holes) && m.holes.length>=2 && m.holes.every(h=>Number.isFinite(h.x)&&Number.isFinite(h.y)&&(positive(h.diameterMm)||m.scope==="catalogue_layout"&&h.diameterMm===null)&&h.x>=b.minX&&h.x<=b.maxX&&h.y>=b.minY&&h.y<=b.maxY) &&
    new Set(m.holes.map(h=>`${h.x}/${h.y}`)).size===m.holes.length;
}

// These are measured opening widths in the reviewed ECH and MH STEP bases.
const horizontalClearanceBolts = new Map([[10, 8], [11, 10], [12, 10]]);
function horizontalCadFasteners(row) {
  if (!["ECH", "MH"].includes(row?.series)) return undefined;
  const { holes, clampHeightMm, footThicknessMm } = row.mounting;
  const holeDiameterMm = holes[0].diameterMm;
  const boltDiameterMm = horizontalClearanceBolts.get(holeDiameterMm);
  const clamp = clampHeightMm ?? footThicknessMm;
  if (!boltDiameterMm || !positive(clamp) || !holes.every(h => h.diameterMm === holeDiameterMm)) return undefined;
  return { holeCount: holes.length, holeDiameterMm, boltDiameterMm, clampHeightMm: clamp };
}

/** Match the complete execution identity. Catalogue layout does not approve fasteners or lifting. */
export function catalogMounting({ variant, model, motor, manufacturer, series }, rows = bindings, supplements = fastenerBindings, verticalRows = verticalBindings) {
  const row = rows.get(String(variant.id));
  const identity={variant,model,motor,manufacturer,series};
  if (!matches(row,identity)) return undefined;
  const candidate=supplements.get(String(variant.id));
  const supplement=matches(candidate,identity)&&candidate.evidence?.sha256 ? candidate : null;
  const horizontalCandidate=horizontalBindings.get(String(variant.id));
  const horizontalMount=matches(horizontalCandidate,identity)&&validMounting(horizontalCandidate.mounting,horizontalCandidate.evidence)
    ? horizontalCandidate : undefined;
  const horizontalReview=catalogHorizontalInstallation(identity);
  const drawingMount=!horizontalMount && validMounting(horizontalReview?.mounting,horizontalReview?.evidence) ? horizontalReview : undefined;
  const supplementValid=supplement&&validMounting(supplement.mounting,supplement.evidence);
  const priorValid = row.status === "catalogue_grid" && validMounting(row.mounting,row.evidence);
  const inlineRow=inlineBindings.get(String(variant.id));
  const inlineCandidate=matches(inlineRow,identity)?inlineRow:undefined;
  const connection=inlineConnectionReview(identity);
  const cadConnection=connection?.sourceHash&&connection.sourceHash===inlineCandidate?.cad?.sourceHash?connection:undefined;
  const verticalCandidate=verticalRows.get(String(variant.id))??inlineCandidate;
  const verticalValid=matches(verticalCandidate,identity)&&validMounting(verticalCandidate.mounting,verticalCandidate.evidence);
  // Preserve existing exact CAD/user-reviewed placement. A new grid is a
  // fallback for this complete execution, never an inferred family substitution.
  const verticalMount=!horizontalMount&&!drawingMount&&!supplementValid&&!priorValid&&verticalValid
    ? verticalCandidate : undefined;
  let m = horizontalMount?.mounting ?? (supplementValid ? supplement.mounting : priorValid ? row.mounting : drawingMount?.mounting ?? verticalMount?.mounting);
  const enrichment=!horizontalMount&&!drawingMount&&supplementValid&&verticalValid&&verticalCandidate.mode==="fill_missing_fastener_dimensions"&&
    JSON.stringify(m.bounds)===JSON.stringify(verticalCandidate.mounting.bounds)&&m.holes.length===verticalCandidate.mounting.holes.length&&
    m.holes.every((h,i)=>h.x===verticalCandidate.mounting.holes[i].x&&h.y===verticalCandidate.mounting.holes[i].y&&h.diameterMm===null)
    ? verticalCandidate : undefined;
  if(enrichment)m={...m,holes:m.holes.map((h,i)=>({...h,diameterMm:enrichment.mounting.holes[i].diameterMm})),
    footThicknessMm:m.footThicknessMm??enrichment.mounting.footThicknessMm,clampHeightMm:m.clampHeightMm??enrichment.mounting.clampHeightMm,
    boltDiameterMm:m.boltDiameterMm??enrichment.mounting.boltDiameterMm,fastenerSource:enrichment.mounting.fastenerSource};
  const inlineFastenerRow=inlineFastenerBindings.get(String(variant.id));
  const reviewedInline=matches(inlineFastenerRow,identity)&&validMounting(inlineFastenerRow.mounting,inlineFastenerRow.evidence)
    ? inlineFastenerRow : undefined;
  const fitsExisting=m&&reviewedInline&&m.holes.length===reviewedInline.mounting.holes.length
    && m.holes.every(h=>reviewedInline.mounting.holes.some(r=>h.x===r.x&&h.y===r.y&&h.diameterMm===r.diameterMm));
  const inlineFastenerMount=reviewedInline&&(!m||!positive(m.boltDiameterMm)&&fitsExisting)?reviewedInline:undefined;
  if(inlineFastenerMount){
    const mount=inlineFastenerMount.mounting;
    m=m?{...m,boltDiameterMm:mount.boltDiameterMm,clampHeightMm:m.clampHeightMm??mount.clampHeightMm,fastenerSource:mount.fastenerSource}:mount;
  }
  const valid = !!(horizontalMount || drawingMount || supplementValid || priorValid || verticalMount || inlineFastenerMount);
  const mblMount=horizontalMount&&mbl.rows.some(r=>r.variantId===horizontalMount.variantId)?horizontalMount:undefined;
  const facts=mblMount??inlineFastenerMount??verticalMount??enrichment??supplement;
  const plateType = manufacturer === foundationPlates.manufacturer && series === foundationPlates.series
    ? plateTypesByModel.get(model.designation) : undefined;
  const plate = plateType && foundationPlates.plates[plateType];
  const pitch = cadConnection?.pumpMountingPitch;
  const plateFit = plate && pitch && plate.pumpMountingHolePairs.some(pair=>pair.pitchMm===pitch.valueMm) ? pitch : undefined;
  const fitConflict = plate && !plateFit && plateConflicts[model.designation];
  const plateSpan = inlineCandidate?.cad?.layoutDimensions?.[0];
  const plateFastener=plate?.anchorFasteners;
  const plateMount = plate && !fitConflict && {
    verified: true,
    source: `CNP TD, стр. ${foundationPlates.source.page}, отдельно заказываемая плита ${plateType}. Сетка крепления плиты к раме.`,
    bounds: {minX:-plate.widthMm/2,maxX:plate.widthMm/2,minY:-plate.lengthMm/2,maxY:plate.lengthMm/2},
    holes: [-1, 1].flatMap(x => [-1, 1].map(y => ({
      x:x*plate.anchorHoles.pitchXMm/2,y:y*plate.anchorHoles.pitchYMm/2,diameterMm:plate.anchorHoles.diameterMm,
    }))),
    ...(positive(plateSpan) ? {flangeFaceToFaceMm:plateSpan} : {}),
    ...(plateFastener ? {boltDiameterMm:plateFastener.boltDiameterMm,
      clampHeightMm:plateFastener.clampHeightMm,fastenerSource:plateFastener.source} : {}),
    foundationPlate: {type:plateType,heightMm:plate.heightMm},
  };
  const usePlate=!valid&&plateMount&&plateFastener;
  const drawingFasteners=m===drawingMount?.mounting ? drawingMount?.fasteners : undefined;
  const cadFasteners=horizontalCadFasteners(horizontalMount);
  if (cadFasteners) m={...m,boltDiameterMm:cadFasteners.boltDiameterMm,clampHeightMm:cadFasteners.clampHeightMm,
    fastenerSource:`${m.source}. М${cadFasteners.boltDiameterMm} по проходному размеру ${cadFasteners.holeDiameterMm} мм, ISO 273.`};
  const selectedFasteners=usePlate?{holeCount:plate.anchorHoles.count,holeDiameterMm:plate.anchorHoles.diameterMm,
    boltDiameterMm:plateFastener.boltDiameterMm,clampHeightMm:plateFastener.clampHeightMm}:cadFasteners??drawingFasteners??facts?.fasteners;
  const reviewedStatus=selectedFasteners?.boltDiameterMm&&selectedFasteners.clampHeightMm?"dimensions_ready":"partial";
  return {
    ...(valid ? { frameV1: structuredClone(m) } : {}),
    ...(horizontalReview?.holePattern ? {holePattern:structuredClone(horizontalReview.holePattern)} : {}),
    ...(selectedFasteners ? {fastenersV1:structuredClone(selectedFasteners)} : {}),
    ...(inlineCandidate?.cad?.ports ? {cadConnectionFaces:{sourceHash:inlineCandidate.cad.sourceHash,
      flowRolesConfirmed:!!cadConnection?.inletFace,layoutMatchesDrawing:Array.isArray(inlineCandidate.cad.layoutDimensions),
      ...(cadConnection?.inletFace?{inletFace:cadConnection.inletFace}:{}),
      ports:inlineCandidate.cad.ports.map(port=>({...structuredClone(port),...cadConnection?.drilling?.[port.id]}))}} : {}),
    ...(inlineCandidate?.mountingThreadReference ? {mountingThreadReference:structuredClone(inlineCandidate.mountingThreadReference)} : {}),
    ...(plate ? {optionalFoundationPlate: structuredClone({
      type: plateType, ...plate, source: foundationPlates.source,
      ...(fitConflict ? {fitConflict} : {frameV1:plateMount}),
      ...(plateFit ? {pumpMountingPitch:{...plateFit,sourceHash:cadConnection.sourceHash}} : {}),
    })} : {}),
    frameAssessment: { status: valid||usePlate ? "catalogue_grid" : row.status === "catalogue_grid" ? "invalid" : row.status,
      missing: usePlate ? (plateFastener.missing ? [plateFastener.missing] : []) : horizontalReview?.missing ?? (cadFasteners ? [] : facts?.missing??row.missing),
      version: inlineFastenerMount||usePlate ? inlineFasteners.version : horizontalMount ? (mblMount?mbl.version:horizontal.version) :
        horizontalReview ? horizontalInstallation.version : verticalMount||enrichment ? (facts===inlineCandidate?inline.version:vertical.version) : fasteners.version,
      fastenerStatus: mblMount?.status ?? drawingMount?.fastenerStatus ?? (cadFasteners||inlineFastenerMount||usePlate||verticalMount||drawingFasteners ? reviewedStatus : supplement?.status??"missing"),
      ...(mblMount?{assumptions:structuredClone(mblMount.assumptions),fastenerBasis:mblMount.fasteners.basis}:{}),
      ...((horizontalMount??drawingMount??verticalMount)?.mounting.note?{note:(horizontalMount??drawingMount??verticalMount).mounting.note}:{}),
      ...((usePlate ? foundationPlates.source : horizontalMount?.evidence??horizontalReview?.evidence??facts?.evidence??row.evidence)
        ? {evidence:structuredClone(usePlate ? foundationPlates.source : horizontalMount?.evidence??horizontalReview?.evidence??facts?.evidence??row.evidence)} : {}),
    },
  };
}
