import models from "../data/smart-cabinet-bodies.json";

/** The two IEK TITAN 5 enclosures used by the SMART cabinet catalogue. */
export function smartCabinetBody(widthMm: number, heightMm: number, depthMm?: number) {
  if (depthMm !== 200 || widthMm !== heightMm || (widthMm !== 400 && widthMm !== 500)) return;
  return models.cabinets[widthMm];
}

export function smartCabinetPattern(widthMm: number, heightMm: number, depthMm?: number) {
  const body = smartCabinetBody(widthMm, heightMm, depthMm);
  if (!body) return;
  const lowerLeft = body.mountingPoints[0];
  const upperRight = body.mountingPoints[3];
  return {
    columnsMm: [lowerLeft[0], upperRight[0]] as [number, number],
    rowsMm: [lowerLeft[1], upperRight[1]] as [number, number],
    source: `IEK TITAN 5 ${body.manufacturerArticle}, чертёж задней стенки и заводская STEP-модель`,
    clampMm: body.mountingStackMm, boltDiameterMm: 6,
  };
}
