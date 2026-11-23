"""Prepare manufacturer RSV12-EU STEP meshes and verify their assembly datums."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from hashlib import sha256
from math import atan2, degrees
import json

from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepGProp import BRepGProp
from OCP.GeomAbs import GeomAbs_Plane
from OCP.GProp import GProp_GProps
from OCP.TopAbs import TopAbs_FACE, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopoDS import TopoDS

HERE = Path(__file__).resolve().parent
FRONTEND = HERE.parent
ROOT = FRONTEND.parent
SOURCE = "Equipment/Piping/3D/REON/RSV12-EU"

def script(name):
    spec = spec_from_file_location(name, HERE / f"{name}.py")
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

assets = script("prepare-reon-valves")
flange_audit = script("inspect-flange-mounts")

def shapes(shape, kind):
    explorer = TopExp_Explorer(shape, kind)
    while explorer.More():
        yield explorer.Current()
        explorer.Next()

def sealing_planes(shape, bounds, dn):
    areas = {}
    for raw in shapes(shape, TopAbs_FACE):
        face = TopoDS.Face(raw)
        surface = BRepAdaptor_Surface(face)
        if surface.GetType() != GeomAbs_Plane:
            continue
        plane = surface.Plane()
        if abs(plane.Axis().Direction().X()) < .999999:
            continue
        point = round(plane.Location().X(), 6)
        if min(abs(point - bounds[i]) for i in (0, 3)) > 3:
            continue
        props = GProp_GProps()
        BRepGProp.SurfaceProperties_s(face, props)
        areas[point] = areas.get(point, 0) + props.Mass()
    candidates = [max((p for p in areas if abs(p-bounds[i]) <= 3), key=areas.get) for i in (0, 3)]
    if min(areas[p] for p in candidates) < dn * dn * .1:
        raise ValueError(f"Insufficient sealing faces DN{dn}")
    return candidates, [round(areas[p], 2) for p in candidates]

def main():
    catalog = json.loads((FRONTEND / "data/reon-vibration-catalog.json").read_text("utf-8"))
    nominal_lengths = {item["dn"]: item["lengthMm"] for item in catalog["rows"]}
    rows = []
    for item in catalog["rows"]:
        dn = item["dn"]
        source = f"{SOURCE}/RSV12-EU-DN{dn}.step"
        path = ROOT / source
        if not path.is_file():
            continue
        shape = assets.read_step(path)
        bounds = assets.bounds(shape)
        center = [round((bounds[i]+bounds[i+3])/2,6) for i in (1, 2)]
        planes, areas = sealing_planes(shape, bounds, dn)
        rings = sorted((b for solid in shapes(shape, TopAbs_SOLID) if
                        abs((b := assets.bounds(solid))[4] - b[1] - item["outerMm"]) < .01
                        and abs(b[5] - b[2] - item["outerMm"]) < .01), key=lambda b: b[0])
        if len(rings) != 2 or not planes[0] < rings[0][0] < rings[0][3] < rings[1][0] < rings[1][3] < planes[1]:
            raise ValueError(f"Cannot identify the two separate steel rings for DN{dn}")
        ring_grip = [round(rings[0][3]-planes[0],3), round(planes[1]-rings[1][0],3)]
        cad = {**assets.publish(shape, sha256(path.read_bytes()).hexdigest()), "source": source,
               "planesMm": planes, "matingAreasMm2": areas, "lengthMm": round(planes[1]-planes[0],3),
               "center": center, "gripMm": ring_grip}
        ports = [{"id": name, "axis": [sign,0,0], "point": [planes[i], *center]}
                 for i,(name,sign) in enumerate((("left",-1),("right",1)))]
        _, audited, error = flange_audit.inspect((ROOT, f"RSV12-EU-DN{dn}",
            {**cad,"ports":ports,"mountingSearchDepth":18,"mountingMaxRadius":300,"allowRelievedHoles":True,"useSealingFace":True}))
        if error:
            raise ValueError(error)
        mounts = {}
        for side,mount in audited["ports"].items():
            circle = sum(((h[1]-center[0])**2 + (h[2]-center[1])**2)**.5 * 2 for h in mount["holes"]) / len(mount["holes"])
            if (len(mount["holes"]) == item["holes"] and abs(circle-item["boltCircleMm"]) < .2
                    and mount["holeDiameter"]+.02 >= item["holeMm"]
                    and abs(mount["thickness"]-ring_grip[0 if side=="left" else 1]) < .02):
                mounts[side] = mount
        clock = [degrees(atan2(m["holes"][0][2]-center[1], m["holes"][0][1]-center[0])) for m in mounts.values()]
        period = 360 / item["holes"]
        differs = len(clock) == 2 and abs((clock[0]-clock[1]+period/2) % period - period/2) > .01
        rows.append({"dn": dn, **cad, "flangeClockingDiffers": differs, "mounts": mounts})
        print(f"DN{dn}: PN16, catalogue/CAD {item['lengthMm']}/{cad['lengthMm']} mm, grip {ring_grip}; verified holes: {len(mounts)} flange(s)", flush=True)
    assets.put_json("reon-vibration-models.json", {"version": 1, "rows": rows})
    assets.put_json("reon-vibration-registry.json", {"version":1, "models":[
        {"key":f"equipment:reon:rsv12-eu-dn{row['dn']}", "source":row["source"], "sourceHash":row["sourceHash"],
         "units":"mm", "mapping":"series_geometry_review",
         "ports":[{"id":side,"axis":[sign,0,0],"point":[row["planesMm"][i],*row["center"]],"provisional":False}
                  for i,(side,sign) in enumerate((("left",-1),("right",1)))],
         "warnings":["STEP производителя, уплотнительные торцы проверены."] +
                    (["Монтажная длина по STEP отличается от паспорта."] if
                     abs(row["lengthMm"]-nominal_lengths[row["dn"]])>.01 else [])}
        for row in rows]})
    assets.publish_library(rows)

if __name__ == "__main__":
    main()
