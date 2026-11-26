/** Factory drawing axes: +X from the inlet towards the motor, +Z upwards, millimetres. */
export function chlftGeometry(model, offer, technical) {
  const d = model.dimensions, motor = offer.phase === 1 ? d.singlePhase : d.threePhase;
  const source = `CNP · ${technical.file}, стр. ${model.page} · ${model.model}, ${offer.phase} ф.`;
  const datum = d.firstRowFromInletMm + d.holePitchLengthMm / 2;
  const halfWidth = Math.max(d.baseWidthMm / 2, motor.motorDiameterMm / 2, motor.terminalBoxOffsetMm ?? 0);
  // The STEP contributes transverse clearance only. Axial lengths, elevations and bolt rows follow the drawing.
  const left = Math.max(halfWidth, model.spacingReference.leftMm);
  const right = Math.max(halfWidth, model.spacingReference.rightMm);
  const bounds = { minX: -left, maxX: right, minY: -datum, maxY: motor.lengthMm - datum };
  const holes = [];
  for (const x of [-d.holePitchWidthMm / 2, d.holePitchWidthMm / 2]) {
    for (const y of [-d.holePitchLengthMm / 2, d.holePitchLengthMm / 2]) {
      holes.push({ id: `hole-${holes.length + 1}`, owner: offer.article, x, y, diameterMm: d.holeDiameterMm });
    }
  }
  const fastenerSource = `${model.spacingReference.source} · проверка отверстий и опорной поверхности крепежа по STEP ${model.referenceStepHash}`;
  const frame = { verified: true, source, datumFromInletMm: datum, bounds, holes,
    footThicknessMm: null, ...model.baseFasteners, fastenerSource };
  const port = (id, point, axis) => ({ id, point, axis, source });
  return {
    mounting: {
      frameV1: frame,
      frameChannelV1: { verified: true, source, target: "feet", mounting: frame, axisX: 0, flowOffsetMm: datum, bodyBounds: bounds },
      fastenersV1: { holeCount: d.holeCount, holeDiameterMm: d.holeDiameterMm, ...model.baseFasteners, source: fastenerSource },
      holePattern: { count: d.holeCount, shape: "круглые", openingMm: d.holeDiameterMm, axialMm: d.holePitchLengthMm,
        transverseMm: d.holePitchWidthMm, firstRowFromInletMm: d.firstRowFromInletMm, firstRowBasis: "L2", source },
    },
    spatialData: {
      version: 1, units: "mm", coordinateSystem: "inlet", source, issues: [],
      rule: "Продольные размеры и отметки патрубков по чертежу CNP. Поперечная зона компоновки учитывает ширину основания, двигатель, клеммную коробку и поперечные границы справочной модели STEP.",
      boundsMm: [0, -left, -d.inletAxisHeightMm, motor.lengthMm, right, motor.heightMm - d.inletAxisHeightMm],
      ports: [port("inlet", [0, 0, 0], [-1, 0, 0]), port("outlet", [d.inletToOutletAxisMm, 0, d.outletFaceHeightMm - d.inletAxisHeightMm], [0, 0, 1])],
    },
    dimensions: {
      scope: "catalog_model_default", overall_length: motor.lengthMm, overall_height: motor.heightMm, motor_diameter: motor.motorDiameterMm,
      base_length: d.baseLengthMm, base_width: d.baseWidthMm, mounting_hole_pitch_x: d.holePitchLengthMm,
      mounting_hole_pitch_y: d.holePitchWidthMm, mounting_hole_count: d.holeCount, mounting_hole_diameter: d.holeDiameterMm,
      first_row_from_inlet: d.firstRowFromInletMm, inlet_axis_height: d.inletAxisHeightMm,
      outlet_face_height: d.outletFaceHeightMm, inlet_to_outlet_axis: d.inletToOutletAxisMm,
    },
  };
}
