import type { Pump } from "../pump-catalog";
import type { PumpProfile } from "./model";
import { cdm15_6CadProfile } from "./cdm15-6-cad";
import { chlftExecution, matchedChlftExecution } from "./chlft-layout";
import { crvPreparedProfile } from "./crv-mounting";
import { onisMvCadProfile } from "./onis-mv-cad";
import { preparedPumpCadModel } from "./prepared-pump-cad";

export function pumpCadProfile(pump: Pump, prepared?: PumpProfile, mountingSource?: string) {
  if (chlftExecution(pump.id)) {
    const entry = matchedChlftExecution(pump);
    const direct = entry?.offer.phase === 3 ? preparedPumpCadModel({ ...pump, id: "CNP:CHLFT:" + entry.offer.article }) : undefined;
    return { profile: direct?.profile, scope: direct?.scope };
  }
  const crv = crvPreparedProfile(pump);
  if (crv) return { profile: crv };
  const cdm = cdm15_6CadProfile(pump), onis = onisMvCadProfile(pump);
  const registered = cdm || onis ? undefined : preparedPumpCadModel(pump);
  const reviewed = cdm ?? registered?.profile;
  if (mountingSource && reviewed?.sourceHash === mountingSource) return {profile:reviewed,scope:registered?.scope};
  if (prepared && prepared.sourceHash !== reviewed?.sourceHash) return { profile: prepared };
  return { profile: reviewed ?? onis, scope: registered?.scope };
}
