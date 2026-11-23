import { readFileSync } from "node:fs";

const manifest = JSON.parse(readFileSync(new URL("../../data/inline-pump-connections-reviewed.json", import.meta.url), "utf8"));
const rows = new Map(manifest.rows.map(row => [row.variantId, row]));
const factory = JSON.parse(readFileSync(new URL("../../data/inline-pump-factory-followup.json", import.meta.url), "utf8"));
const eppFlangePnPolicy = JSON.parse(readFileSync(new URL("../../data/epp-flange-pn-policy.json", import.meta.url), "utf8"));

export function inlineConnectionReview({variant,model,motor,manufacturer,series}) {
  const row=rows.get(String(variant.id));
  if (!(row && row.modelId===String(model.id) && row.designation===variant.designation &&
    row.article===(variant.manufacturer_article??null) && row.powerKw===(motor?.power_kw??null) &&
    row.manufacturer===manufacturer && row.series===series)) return;
  const followup=factory.rows[row.variantId];
  return row.sourceHash&&row.sourceHash===followup?.sourceHash ? {...row,...followup} : row;
}

export function inlineCatalogDimensions(dimensions, review) {
  const pitch=review?.pumpMountingPitch;
  if (!pitch||!Array.isArray(dimensions?.sourceValues)) return dimensions;
  const original=dimensions.sourceValues.find(item=>item.symbol===pitch.symbol);
  if (original?.valueMm!==pitch.reportedValueMm) return dimensions;
  return {...dimensions,mountingPitchReview:{...pitch,sourceHash:review.sourceHash},
    sourceValues:dimensions.sourceValues.map(item=>item!==original?item:{...item,valueMm:pitch.valueMm,
      catalogueReportedValueMm:pitch.reportedValueMm,method:`${pitch.source.title}, стр. ${pitch.source.page}. Шаг проверен по STEP.`})};
}

export function inlineCatalogPort(port, review, workingPressure, epp = false, workingPressureSourceId) {
  if (port.connection_type!=="round_flange") return port;
  const accepted = Number.isFinite(workingPressure)&&workingPressure>0;
  const pressureEvidence=epp&&port.pn_nominal_bar==null ? {
    ...(accepted ? {
      pn_nominal_bar:workingPressure,
      pn_designation:`PN${workingPressure}`,
      pn_status:eppFlangePnPolicy.status,
      max_working_pressure_bar:port.max_working_pressure_bar??workingPressure,
      pn_note:"По решению пользователя расчётный PN обоих фланцев EPP принят равным максимальному рабочему давлению выбранного насоса.",
    } : {pn_note:"Для расчётного PN фланцев EPP требуется максимальное рабочее давление этого исполнения."}),
    flange_pn_evidence:{...factory.eppPressureEvidence,...(accepted?{assignment:{...eppFlangePnPolicy,workingPressureSourceId}}:{})},
  } : {};
  if (!review || port.dn!==review.dn) return Object.keys(pressureEvidence).length ? {...port,...pressureEvidence} : port;
  const d=review.replacementDrawing??review.drawing, measured=review.drilling && Object.values(review.drilling);
  const conflicts = !!d && (d.dn!==port.dn || measured?.some(m=>
    ["boltCircleMm","boltHoles","boltHoleMm"].some(k=>Math.abs(m[k]-d[k])>.05)));
  const drilling = !conflicts && (d || measured?.[0]);
  return {...port,
    ...pressureEvidence,
    ...(review.flangePn ? {pn_nominal_bar:review.flangePn,pn_designation:`PN${review.flangePn}`,pn_status:"confirmed_series_flange",
      max_working_pressure_bar:port.max_working_pressure_bar??workingPressure??null,
      pn_note:`Класс фланцев по каталогу CNP TD, стр. ${manifest.cnpSource.pnPage}. Рабочее давление насоса зависит от исполнения.`} : {}),
    ...(d ? {drawing_drilling:{...d}} : {}),
    ...(review.replacementDrawing&&review.drawing ? {superseded_drawing_drilling:{...review.drawing}} : {}),
    ...(review.stepReferenceDrawing ? {step_drilling_reference:{...review.stepReferenceDrawing,sourceHash:review.sourceHash}} : {}),
    ...(drilling ? {flange_drilling:{boltCircleMm:drilling.boltCircleMm,boltHoles:drilling.boltHoles,boltHoleMm:drilling.boltHoleMm,
      source:d ? `${d.title??"Заводской размерный чертёж"}, стр. ${d.page}${review.replacementDrawing?" и обмер STEP":""}` : "Обмер STEP"}} : {}),
    ...(conflicts ? {flange_drilling_conflict:true} : {}),
  };
}
