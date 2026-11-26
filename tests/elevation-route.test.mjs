import {test} from "node:test";
import assert from "node:assert/strict";
import {loadTs} from "./load-ts.mjs";
const {elevationRoute, minimumElevationRun} = await loadTs(new URL("../app/elevation-route.ts",import.meta.url));
const close = (a,b) => assert.ok(Math.abs(a-b)<1e-8, `${a} ≠ ${b}`);

test("the two cut bends meet with a horizontal outlet for any small nonzero rise",()=>{
  for(const dz of [-20,-2,0.2,8,20]){
    const route=elevationRoute(180,dz,48,38), a=route.angleDeg*Math.PI/180;
    assert.equal(route.issue,undefined);
    assert.ok(route.angleDeg>0 && route.angleDeg<45);
    assert.equal(route.diagonalMm,0);
    close(Math.sign(dz)*2*route.radiusMm*(1-Math.cos(a)),dz);
    close(minimumElevationRun(route)+route.horizontalPipeMm,180);
  }
});

test("full 45 degree bends take a straight diagonal only above their combined rise",()=>{
  const radius=48, threshold=2*radius*(1-Math.SQRT1_2);
  for(const dz of [threshold,65,-97.8]){
    const route=elevationRoute(230,dz,radius,38);
    close(route.angleDeg,45);
    close(threshold+route.diagonalMm*Math.SQRT1_2,Math.abs(dz));
    close(minimumElevationRun(route)+route.horizontalPipeMm,230);
  }
  assert.ok(elevationRoute(70,65,radius,38).issue);
});
