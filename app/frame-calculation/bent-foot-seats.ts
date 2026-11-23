import type { FrameVariant } from "./types";

/** Native bent-410-v1 template: the straight lower feet start 2 mm beyond
 * the 410 mm body. Their outer edge and underside come from the CAD envelope.
 * Verified on the 3/4/5 mm STL faces; the rounded corners stay in the mesh. */
export function bentFrameFootSeat(variant:FrameVariant){
 const b=variant.boundsMm,inner=variant.widthMm/2+2;
 if(!b||variant.widthMm!==410||![3,4,5].includes(variant.thicknessMm))return null;
 const outer=Math.min(-b[0],b[3]);
 if(!(outer>inner&&b[1]<0))return null;
 return {inner,outer,center:(inner+outer)/2,bottom:b[1],top:b[1]+variant.thicknessMm};
}
