"""Measure mounting lands and hardware clearance on every individually hashed CDM STEP.

The result describes the unloaded CAD geometry in mm. A reference execution is
kept separate from an exact article, and alternate STEP files retain their own results.
"""
import argparse
from concurrent.futures import ProcessPoolExecutor, as_completed
import json
import math
from pathlib import Path
from runpy import run_path

from OCP.Bnd import Bnd_Box
from OCP.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common, BRepAlgoAPI_Cut
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeVertex
from OCP.BRepClass3d import BRepClass3d_SolidClassifier
from OCP.BRepExtrema import BRepExtrema_DistShapeShape
from OCP.BRepGProp import BRepGProp
from OCP.BRepPrimAPI import BRepPrimAPI_MakeCylinder
from OCP.BRepTools import BRepTools
from OCP.GeomAbs import GeomAbs_Circle, GeomAbs_Line
from OCP.GProp import GProp_GProps
from OCP.IntCurvesFace import IntCurvesFace_ShapeIntersector
from OCP.gp import gp_Ax2, gp_Dir, gp_Lin, gp_Pnt
from OCP.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_IN, TopAbs_ON, TopAbs_OUT, TopAbs_REVERSED, TopAbs_UNKNOWN, TopAbs_WIRE
from OCP.TopExp import TopExp
from OCP.TopoDS import TopoDS
from OCP.collections import IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher

HERE = Path(__file__).resolve().parent
FRONT = HERE.parent
inspect = run_path(str(HERE / "inspect-flange-mounts.py"))["inspect"]
EPS = 1e-4


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def shapes(shape, kind):
    mapped = IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher()
    TopExp.MapShapes_s(shape, kind, mapped)
    return [mapped.FindKey(i) for i in range(1, mapped.Extent() + 1)]


def circle(wire, y, z):
    radius, angle = None, 0
    for raw in shapes(wire, TopAbs_EDGE):
        curve = BRepAdaptor_Curve(TopoDS.Edge(raw))
        if curve.GetType() != GeomAbs_Circle:
            return None
        arc = curve.Circle()
        if abs(arc.Axis().Direction().X()) < .999999 or math.hypot(arc.Location().Y()-y, arc.Location().Z()-z) > .01:
            return None
        if radius is not None and abs(arc.Radius()-radius) > .01:
            return None
        radius = arc.Radius()
        angle += curve.LastParameter() - curve.FirstParameter()
    return radius if abs(angle - 2*math.pi) < 1e-4 else None


def distance(a, b):
    query = BRepExtrema_DistShapeShape(a, b)
    if not query.IsDone() or not query.NbSolution():
        raise ValueError("OCC distance failed")
    return query.Value()


def oriented_faces(planes, x, sign):
    for face in planes.get(round(x, 5), []):
        normal = BRepAdaptor_Surface(face).Plane().Axis().Direction().X()
        if normal * (-1 if face.Orientation() == TopAbs_REVERSED else 1) * sign > .999999:
            yield face


def bearing_land(planes, x, y, z, sign, hole_radius):
    # On this connected planar face find the circular exit of this particular
    # bore and the nearest OTHER boundary, including cast webs and adjacent holes.
    center = BRepBuilderAPI_MakeVertex(gp_Pnt(x, y, z)).Vertex()
    for face in oriented_faces(planes, x, sign):
        wires = shapes(face, TopAbs_WIRE)
        outer = BRepTools.OuterWire_s(face)
        for w in wires:
            if w.IsSame(outer):
                continue
            radius = circle(w, y, z)
            if radius is not None and hole_radius-.02 <= radius <= hole_radius+3:
                return radius, min(distance(center, other) for other in wires if not w.IsSame(other))
    return None


def sealing_face(planes, point, sign):
    x, y, z = point
    center = BRepBuilderAPI_MakeVertex(gp_Pnt(x, y, z)).Vertex()
    rings = []
    for face in oriented_faces(planes, x, sign):
        wires = shapes(face, TopAbs_WIRE)
        for w in wires:
            if w.IsSame(BRepTools.OuterWire_s(face)):
                continue
            inner = circle(w, y, z)
            if inner is None:
                continue
            outer = min(distance(center, other) for other in wires if not w.IsSame(other))
            if outer > inner + .2:
                rings.append([round(2*inner, 3), round(2*outer, 3)])
    return sorted(rings)


def regular_hex(wire):
    edges = [BRepAdaptor_Curve(TopoDS.Edge(e)) for e in shapes(wire,TopAbs_EDGE)]
    if len(edges) != 6 or any(edge.GetType()!=GeomAbs_Line for edge in edges):
        return None
    points = {(round(p.Y(),4),round(p.Z(),4)) for edge in edges
              for p in (edge.Value(edge.FirstParameter()),edge.Value(edge.LastParameter()))}
    if len(points) != 6:
        return None
    y, z = (sum(p[i] for p in points)/6 for i in (0,1))
    radii = [math.hypot(a-y,b-z) for a,b in points]
    angles = sorted(math.atan2(b-z,a-y) for a,b in points)
    if max(radii)-min(radii)>.01 or any(abs((angles[(i+1)%6]-a)%(2*math.pi)-math.pi/3)>.001 for i,a in enumerate(angles)):
        return None
    return round(y,3),round(z,3),round(sum(radii)/6*math.sqrt(3),3)


def other_interface(port, planes, solids):
    point, sign = port["point"], port["axis"][0]
    x,y,z = point
    result = {"point":point, "seal":sealing_face(planes,point,sign), "hex":[]}
    for face in oriented_faces(planes,x,sign):
        wires = shapes(face,TopAbs_WIRE)
        if not any(circle(w,y,z) is not None for w in wires):
            continue
        for w in wires:
            h = regular_hex(w)
            if not h or w.IsSame(BRepTools.OuterWire_s(face)):
                continue
            cy,cz,flats = h
            exits = []
            ray = gp_Lin(gp_Pnt(x,cy,cz),gp_Dir(sign,0,0))
            for box,solid,classifier in solids:
                if not box_hits(box,min(x,x+40*sign),max(x,x+40*sign),cy,cz,.001):
                    continue
                classifier = classifier or BRepClass3d_SolidClassifier(solid)
                classifier.Perform(gp_Pnt(x+.01*sign,cy,cz),1e-6)
                if classifier.State()!=TopAbs_IN:
                    continue
                hit=IntCurvesFace_ShapeIntersector()
                hit.Load(solid,1e-6); hit.Perform(ray,.01,40.)
                if not hit.IsDone():
                    raise ValueError("OCC hex projection failed")
                for t in sorted(hit.WParameter(i) for i in range(1,hit.NbPnt()+1)):
                    classifier.Perform(gp_Pnt(x+(t+.01)*sign,cy,cz),1e-6)
                    if classifier.State()==TopAbs_OUT:
                        exits.append(t)
                        break
            result["hex"].append({"center":[cy,cz],"flats":flats,"cap":round(max(exits),3) if exits else None})
    result["hex"].sort(key=lambda h:h["center"])
    return result


def bounds(shape):
    box = Bnd_Box()
    BRepBndLib.Add_s(shape, box, False)
    lo, hi = box.CornerMin(), box.CornerMax()
    return (lo.X(), lo.Y(), lo.Z(), hi.X(), hi.Y(), hi.Z())


def box_hits(box, lo, hi, y, z, r):
    return (box[3] >= lo and box[0] <= hi and
            math.hypot(max(0, box[1]-y, y-box[4]), max(0, box[2]-z, z-box[5])) < r)


def cylinder_clear(solids, faces, y, z, x0, x1, radius, inner=0):
    # Remove coincident contact planes from the interference test. A distance
    # bound prunes remote faces. For a crossing boundary OCC intersects the
    # actual solid with the finite cylinder and measures the common volume.
    lo, hi = min(x0, x1)+EPS, max(x0, x1)-EPS
    r = radius - EPS
    axis = BRepBuilderAPI_MakeEdge(gp_Pnt(lo,y,z), gp_Pnt(hi,y,z)).Edge()
    probe = None
    for index, (box, solid, classifier) in enumerate(solids):
        if not box_hits(box, lo, hi, y, z, r):
            continue
        if classifier is None:
            classifier = BRepClass3d_SolidClassifier(solid)
            solids[index] = (box, solid, classifier)
        classifier.Perform(gp_Pnt((lo+hi)/2,y,z), 1e-6)
        if classifier.State() == TopAbs_UNKNOWN:
            raise ValueError("OCC solid classification indeterminate")
        if not inner and classifier.State() in (TopAbs_IN, TopAbs_ON):
            return False
        if index not in faces:
            faces[index] = [(bounds(f), f) for f in shapes(solid, TopAbs_FACE)]
        if not any(box_hits(b,lo,hi,y,z,r) and distance(axis,f) < r for b,f in faces[index]):
            continue
        if probe is None:
            frame = gp_Ax2(gp_Pnt(lo,y,z),gp_Dir(1,0,0))
            probe = BRepPrimAPI_MakeCylinder(frame,r,hi-lo).Shape()
            if inner:
                cut=BRepAlgoAPI_Cut(probe,BRepPrimAPI_MakeCylinder(frame,inner+EPS,hi-lo).Shape())
                if not cut.IsDone():
                    raise ValueError("OCC washer annulus failed")
                probe=cut.Shape()
        overlap = BRepAlgoAPI_Common(solid, probe)
        if not overlap.IsDone():
            raise ValueError("OCC solid intersection failed")
        properties = GProp_GProps()
        BRepGProp.VolumeProperties_s(overlap.Shape(), properties)
        if abs(properties.Mass()) > 1e-4:
            return False
    return True


def audit(task):
    root, row, gauges = task
    sides, faces = {}, {}

    def check(port, mount, back, planes, solids):
        sign, point = port["axis"][0], port["point"]
        holes, bore = mount["holes"], mount["holeDiameter"]
        result = {"point":point, "back":back, "grip":round(abs(back-point[0]),3),
                  "holes":len(holes), "bore":round(bore,3),
                  "pcd":round(2*math.hypot(holes[0][1]-point[1],holes[0][2]-point[2]),3),
                  "seal":sealing_face(planes,point,sign)}
        sides[port["id"]] = result
        # A test gauge, never a DN/PN assignment. The fitted joint must still
        # match the audited gauge and the drilling of the actual counterpart.
        gauge = next((g for g in gauges if g["d"]+1 <= bore+.001 <= g["d"]+3.1), None)
        if not gauge:
            return
        d, washer, nut = gauge["d"], gauge["washer"], gauge["nut"]
        projection = math.ceil((washer+nut+5)/5)*5+5
        result.update(bolt=d, washer=washer, washerOD=gauge["washerOuter"], flats=gauge["flats"],
                      nut=nut, projection=projection)
        lands, checks, free_lengths, narrow = [], [], [], []
        for _, y, z in holes:
            land = bearing_land(planes, back, y, z, -sign, bore/2)
            lands.append([round(land[0],3),round(land[1],3)] if land else None)
            def clear(start, end, r):
                return cylinder_clear(solids, faces, y, z, back-sign*start, back-sign*end, r)
            def rod_free(length):
                return cylinder_clear(solids,faces,y,z,point[0],back-sign*length,d/2)
            full = rod_free(projection)
            washer_clear = clear(0,washer,gauge["washerOuter"]/2)
            if not washer_clear:
                washer_clear = cylinder_clear(solids,faces,y,z,back,back-sign*washer,gauge["washerOuter"]/2,gauge["washerInner"]/2)
            if d == 16 and land and land[1] < gauge["washerOuter"]/2:
                narrow.append(cylinder_clear(solids,faces,y,z,back,back-sign*2.5,14,8.5))
            checks.append([washer_clear,
                           clear(0,washer+nut,gauge["flats"]/math.sqrt(3)),full])
            if full:
                free_lengths.append(projection)
            elif not rod_free(0):
                free_lengths.append(None)
            else:
                lo, hi = 0, projection
                while hi-lo > 1:
                    mid = (lo+hi)//2
                    if rod_free(mid):
                        lo = mid
                    else:
                        hi = mid
                free_lengths.append(lo)
        result.update(lands=lands, clear=checks, freeProjection=free_lengths, washerID=gauge["washerInner"])
        if len(narrow) == len(holes):
            result["din433Clear"] = all(narrow)

    others = {}
    def other(port, planes, solids):
        others[port["id"]] = other_interface(port, planes, solids)
    key, data, error = inspect((root, row["pumpId"], row), check, other)
    return {**row, "mounts": data["ports"] if data else {}, "seats":sides, "interfaces":others, "error":error}


def inventory(root):
    profiles = read(FRONT/"public/model-assets/manifest.json")["profiles"]
    flow = read(FRONT/"artifacts/cdm-flow-audit-2026-10-26/report.json")
    flow_by_hash = {r["normalizedHash"]:r["status"] for r in flow["models"]}
    rows = []
    for item in read(root/"Equipment/Pumps/3D_Normalized/normalization-index.json")["models"]:
        if item.get("series") != "CDM" or item.get("manufacturer") != "CNP":
            continue
        key = item["pumpId"]
        p = profiles.get(key, {})
        digest = item["outputSha256"]
        selected = p.get("flowReview", {}).get("previousNormalizedHash") == digest or p.get("sourceHash") == digest
        if selected:
            source, digest, ports = p["source"], p["sourceHash"], p["ports"]
        else:
            source = item["outputFile"]
            ports = [{"id":"inlet","axis":[-1,0,0],"point":item["normalizedAnchor"]["pointMm"]},
                     {"id":"outlet","axis":[1,0,0],"point":item["outletNormalizedMm"]}]
        rows.append({"pumpId":key,"model":item["catalogueModel"],"execution":item["filenameExecution"],
                     "source":source,"sourceHash":digest,"ports":ports,"selected":selected,
                     "flow":p.get("flowReview",{}).get("status") if selected else flow_by_hash.get(digest)})
    return rows


def gauges():
    items = read(FRONT/"public/binding-components.json")["items"]
    def width(d, kind):
        for item in items:
            if item["catalogId"] != "метизы":
                continue
            fields = {v["headerPath"][-1]:v["value"] for v in item["fields"] if v.get("headerPath")}
            if str(fields.get("Наименование","")).startswith(kind+" ") and fields.get("Диаметр резьбы, мм") == d:
                return fields.get("Ширина, мм")
    result = []
    for g in read(FRONT/"data/fastener-shapes.json")["rows"]:
        w, n = width(g["d"],"Шайба"), width(g["d"],"Гайка")
        if w and n:
            result.append({**g,"washer":w,"nut":n})
    return sorted(result, key=lambda g:g["d"], reverse=True)


def seat_evidence(s):
    if not s.get("seal") or not s.get("clear") or len(s["clear"]) != s["holes"]:
        return None
    if not all(s.get("lands", [])) or len(s.get("lands", [])) != s["holes"]:
        return None
    free = s.get("freeProjection", [s["projection"] if c[2] else None for c in s["clear"]])
    evidence = dict(point=s["point"], bolt=s["bolt"], washerOD=s["washerOD"], washer=s["washer"],
                flats=s["flats"], nut=s["nut"], landRadius=min(l[1] for l in s["lands"]),
                exitRadius=max(l[0] for l in s["lands"]), washerClear=all(c[0] for c in s["clear"]),
                hexClear=all(c[1] for c in s["clear"]), boreClear=all(v is not None for v in free),
                projection=min(free) if all(v is not None for v in free) else 0)
    if s.get("washerID"):
        evidence["washerID"]=s["washerID"]
    if "din433Clear" in s:
        evidence["din433Clear"]=s["din433Clear"]
    if not all(c[2] for c in s["clear"]) and evidence["boreClear"]:
        evidence["blockedProjection"]=evidence["projection"]+1
    return evidence


def publish(rows, out, registry):
    data = read(registry)
    for row in sorted(rows, key=lambda r:r["sourceHash"]):
        if not row["selected"]:
            continue
        digest = row["sourceHash"]
        r = read(out/(digest+".json"))
        if r.get("error") or r["source"] != row["source"] or r["sourceHash"] != digest:
            raise ValueError("Incomplete audit: "+row["source"])
        for side, mount in r["mounts"].items():
            seat = seat_evidence(r["seats"].get(side, {}))
            data["models"].setdefault(digest,{})[side] = {**mount, **({"seat":seat} if seat else {})}
    tmp = registry.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data,ensure_ascii=False,indent=2)+"\n",encoding="utf8")
    tmp.replace(registry)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root",type=Path,required=True)
    parser.add_argument("--out",type=Path,required=True)
    parser.add_argument("--workers",type=int,default=4)
    parser.add_argument("--pump-id")
    parser.add_argument("--narrow-washers",action="store_true",help="Recheck the DIN 433 annulus on the constrained M16 seats of CDM42")
    parser.add_argument("--refine",action="store_true",help="Only refine projection limits on previously scanned obstructed shafts")
    parser.add_argument("--unresolved-ports",action="store_true",help="Re-examine source files missing a measured through-hole pair")
    parser.add_argument("--registry",type=Path,help="Publish audited selected STEP mounts to this working-copy registry")
    args = parser.parse_args()
    stocks = gauges()
    if not stocks:
        raise ValueError("Missing hardware catalogue")
    rows = [r for r in inventory(args.root) if not args.pump_id or r["pumpId"]==args.pump_id]
    if args.narrow_washers:
        rows = [r for r in rows if r["selected"] and r["model"].startswith("CDM42-")]
    rows.sort(key=lambda r:(r["pumpId"]!="95",not r["selected"],int(r["pumpId"])))
    args.out.mkdir(exist_ok=True,parents=True)
    def target(row):
        return args.out / (row["sourceHash"]+".json")
    def needs_work(row):
        if not target(row).exists():
            return not args.refine
        result = read(target(row))
        if args.narrow_washers:
            return len(result["seats"]) != 2 or any("din433Clear" not in s for s in result["seats"].values())
        if args.unresolved_ports:
            return len(result["seats"]) < len(row["ports"])
        return (result.get("error") or (len(result["seats"])<len(row["ports"]) and "interfaces" not in result)
                or any(h["cap"] is None for port in result.get("interfaces",{}).values() for h in port["hex"])
                or any(("freeProjection" not in s and any(not c[2] for c in s.get("clear",[]))) or
                       ("washerID" not in s and any(not c[0] for c in s.get("clear",[]))) for s in result["seats"].values()))
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        jobs = {pool.submit(audit,(str(args.root),r,stocks)):r for r in rows
                if needs_work(r)}
        for i, future in enumerate(as_completed(jobs),1):
            row = jobs[future]
            try:
                result = future.result()
            except Exception as exc:
                result = {**row,"error":f"{type(exc).__name__}: {exc}","seats":{},"mounts":{}}
            dest = target(row)
            tmp = dest.with_suffix(".tmp")
            tmp.write_text(json.dumps(result,ensure_ascii=False,allow_nan=False),encoding="utf8")
            tmp.replace(dest)
            if i%20==0 or row["pumpId"]=="95" or result["error"]:
                print(i,len(jobs),row["model"],len(result["seats"]),result["error"] or "",flush=True)
    if args.registry:
        publish(rows,args.out,args.registry)


if __name__ == "__main__":
    main()
