import type { BufferGeometry } from "three";
import { adaptChlftStepMesh } from "./chlft-step-mesh";
import { chlftExecution, chlftMeshUrl, hasChlftDrawing, hasDirectChlftStep } from "./chlft-layout";
import type { Component } from "./model";

/** Both direct and fitted meshes must come from the registered STEP for this model. */
export function chlftDisplayGeometry(component: Component, source: BufferGeometry) {
  const model = chlftExecution(component.equipmentId)?.model;
  if (!model || !component.equipmentId || !component.bounds || !hasChlftDrawing(component) ||
    component.meshUrl !== chlftMeshUrl(model.referenceStepHash)) return;
  const fitted = component.chlftReferenceHash === model.referenceStepHash && !component.cadSource;
  const direct = component.chlftReferenceHash === undefined && component.cadSource?.hash === model.referenceStepHash && hasDirectChlftStep(component.equipmentId);
  if (!direct && !fitted) return;
  return adaptChlftStepMesh(source, component.equipmentId, model.referenceStepHash, component.bounds, component.ports, direct);
}
