"use client";
import { useState } from "react";

/** React owns each render's generation. Updating derived state on a changed
 * input keeps an abandoned/concurrent render from publishing its results. */
export function useIncrementalCalculation<T>(inputs:readonly unknown[], calculate:(previous:T | undefined)=>T):T {
  const [stored,setStored]=useState(()=>({inputs,value:calculate(undefined)}));
  if (stored.inputs.length===inputs.length && inputs.every((v,i)=>Object.is(v,stored.inputs[i]))) return stored.value;
  const value=calculate(stored.value);
  setStored({inputs,value});
  return value;
}
