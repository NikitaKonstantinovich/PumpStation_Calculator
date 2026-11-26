/** The signed elevation is measured from the raw collector stub to the valve. All lengths are in mm. */
export type ElevationRoute = {
  deltaZMm: number; horizontalMm: number; radiusMm: number; endLengthMm: number;
  angleDeg: number; diagonalMm: number; horizontalPipeMm: number; issue?: string;
};

export function minimumElevationRun(route: Pick<ElevationRoute,"angleDeg"|"radiusMm"|"diagonalMm"|"endLengthMm">) {
  const angle = route.angleDeg * Math.PI / 180;
  return 2 * route.radiusMm * Math.sin(angle) + route.diagonalMm * Math.cos(angle) + route.endLengthMm;
}

export function elevationRoute(horizontalMm: number, deltaZMm: number, radiusMm: number, endLengthMm: number): ElevationRoute {
  const base = { horizontalMm, deltaZMm, radiusMm, endLengthMm, angleDeg: 0, diagonalMm: 0, horizontalPipeMm: 0 };
  if (![horizontalMm, deltaZMm, radiusMm, endLengthMm].every(Number.isFinite) || radiusMm < 0 || (deltaZMm !== 0 && radiusMm === 0) || endLengthMm < 0) {
    return { ...base, issue: "Для расчёта вставки нужны радиус отвода, монтажная длина соединения и координаты обоих торцов." };
  }
  const rise = Math.abs(deltaZMm);
  const nominal = Math.PI / 4;
  const angle = rise === 0 ? 0 : rise >= 2 * radiusMm * (1 - Math.cos(nominal)) ? nominal : Math.acos(1 - rise / (2 * radiusMm));
  const diagonalMm = angle === nominal ? Math.max(0, (rise - 2 * radiusMm * (1 - Math.cos(angle))) / Math.sin(angle)) : 0;
  const layout = { ...base, angleDeg: angle * 180 / Math.PI, diagonalMm };
  const free = horizontalMm - minimumElevationRun(layout);
  return { ...layout, horizontalPipeMm: Math.max(0, free),
    ...(free < -0.01 ? { issue: `Для вставки с отводами не хватает ${(-free).toLocaleString("ru-RU", { maximumFractionDigits: 1 })} мм между патрубком коллектора и арматурой.` } : {}) };
}
