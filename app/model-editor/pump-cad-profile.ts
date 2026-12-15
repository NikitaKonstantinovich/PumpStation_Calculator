import type { Pump } from "../pump-catalog";
import type { PumpProfile } from "./model";
import { cdm15_6CadProfile } from "./cdm15-6-cad";
import { chlftExecution, matchedChlftExecution } from "./chlft-layout";
import { crvPreparedProfile } from "./crv-mounting";
import { isCrv } from "../crv-connections";
import { onisMvCadSource } from "./onis-mv-cad";
import { isRegisteredEvr, pinnedEvrProfile, preparedPumpCadModel } from "./prepared-pump-cad";

export function pumpCadProfile(pump: Pump, prepared?: PumpProfile, mountingSource?: string) {
  if (chlftExecution(pump.id)) {
    const entry = matchedChlftExecution(pump);
    const direct = entry?.offer.phase === 3 ? preparedPumpCadModel({ ...pump, id: "CNP:CHLFT:" + entry.offer.article }) : undefined;
    return { profile: direct?.profile, scope: direct?.scope };
  }
  const crv = crvPreparedProfile(pump);
  if (crv) return { profile: crv };
  const cdm = cdm15_6CadProfile(pump);
  const registered = cdm ? undefined : preparedPumpCadModel(pump);
  if (isCrv(pump) || onisMvCadSource(pump.id)) {
    return { profile: registered?.profile, scope: registered?.scope };
  }
  const reviewed = cdm ?? registered?.profile;
  if (isRegisteredEvr(pump.id)) {
    if (!registered) return { profile: undefined };
    if (prepared && prepared.sourceHash !== registered.profile.sourceHash) {
      const pinned = pinnedEvrProfile(pump.id, prepared, registered.profile);
      if (pinned) return { profile: pinned, scope: registered.scope };
    }
    return { profile: registered.profile, scope: registered.scope };
  }
  if (mountingSource && reviewed?.sourceHash === mountingSource) return {profile:reviewed,scope:registered?.scope};
  if (prepared && prepared.sourceHash !== reviewed?.sourceHash) return { profile: prepared };
  return { profile: reviewed, scope: registered?.scope };
}
