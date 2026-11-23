"""Build the project-mounted square cabinet and stand STEP files and matching STL."""

import argparse
from hashlib import sha256
import json
from math import pi
from pathlib import Path

from OCP.Bnd import Bnd_Box
from OCP.BRep import BRep_Builder
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepBuilderAPI import BRepBuilderAPI_Transform
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepGProp import BRepGProp
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRepPrimAPI import BRepPrimAPI_MakeCylinder
from OCP.GProp import GProp_GProps
from OCP.gp import gp_Ax2, gp_Dir, gp_Lin, gp_Pnt, gp_Trsf, gp_Vec
from OCP.IFSelect import IFSelect_RetDone
from OCP.IntCurvesFace import IntCurvesFace_ShapeIntersector
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Reader, STEPControl_Writer
from OCP.StlAPI import StlAPI_Writer
from OCP.TopAbs import TopAbs_FACE, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopoDS import TopoDS_Compound

FRONTEND = Path(__file__).resolve().parents[1]
PARTS = Path("Equipment/Electrical/3D/Шкафы")
GENERATED = PARTS / "PumpStation-600-800-square-v1"
DKC_PRODUCT = "https://www.dkc.ru/ru/catalog/165/r5st0883/"
DKC_CAD = "https://cdn.promelec.ru/upload/grab/cdn.etm.ru/ipro/138/r5st0883.step"
CAD_600_SHA = "bd7b3276245bc31f455dd8bc9b5fa7560979ffef518bdeb6234deaa755c4c993"
DKC_SHA = "bd3d406f9d8cf18b91f8939a2ab131462c32ea4ff68ec320a6c18ca9eda2dd3d"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def step(path):
    reader = STEPControl_Reader()
    require(reader.ReadFile(str(path)) == IFSelect_RetDone and reader.TransferRoots(), f"Cannot read {path.name}")
    return reader.OneShape()


def solids(shape):
    explorer = TopExp_Explorer(shape, TopAbs_SOLID)
    while explorer.More():
        yield explorer.Current()
        explorer.Next()


def face_count(shape):
    explorer = TopExp_Explorer(shape, TopAbs_FACE)
    count = 0
    while explorer.More():
        count += 1
        explorer.Next()
    return count


def compound(shapes):
    result = TopoDS_Compound()
    builder = BRep_Builder()
    builder.MakeCompound(result)
    for shape in shapes:
        builder.Add(result, shape)
    return result


def bounds(shape):
    box = Bnd_Box()
    BRepBndLib.AddOptimal_s(shape, box, False, False)
    return [round(getattr(point, axis)(), 6) for point in (box.CornerMin(), box.CornerMax()) for axis in ("X", "Y", "Z")]


def volume(shape):
    properties = GProp_GProps()
    (getattr(BRepGProp, "VolumeProperties_s", None) or BRepGProp.VolumeProperties)(shape, properties)
    return properties.Mass()


def cylinder(point, axis, radius, length):
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(*point), gp_Dir(*axis)), radius, length).Shape()


def cut(shape, cutters, removed_mm3):
    operation = BRepAlgoAPI_Cut(shape, compound(cutters))
    body = operation.Shape()
    require(operation.IsDone() and BRepCheck_Analyzer(body).IsValid(), "Machining produced an invalid solid")
    require(abs(volume(shape) - volume(body) - removed_mm3) < .5, "Cut intersects unexpected material")
    return body


def check_bores(shape, points, axis, travel, radius, radial_offset):
    intersector = IntCurvesFace_ShapeIntersector()
    intersector.Load(shape, 1e-6)
    for point in points:
        for offset in (0, radius - .25, radius + .25):
            probe = gp_Pnt(*(v + offset * r for v, r in zip(point, radial_offset)))
            intersector.Perform(gp_Lin(probe, gp_Dir(*axis)), -.05, travel)
            require((intersector.NbPnt() == 0) == (offset < radius), f"Invalid bore at {point}")


def grid(half_pitch):
    return [[x, y, 0] for x in (-half_pitch, half_pitch) for y in (-half_pitch, half_pitch)]


def small_cabinet(input_file):
    pieces = list(solids(step(input_file)))
    require(len(pieces) == 7 and bounds(pieces[0]) == [-300, -300, 0, 300, 300, 266], "Unexpected 600 cabinet")
    points = grid(279)
    holes = [cylinder((x, y, -.1), (0, 0, 1), 4.5, 1.2) for x, y, _ in points]
    pieces[0] = cut(pieces[0], holes, 4 * pi * 4.5 ** 2)
    result = compound(pieces)
    check_bores(result, points, (0, 0, 1), 1.1, 4.5, (1, 0, 0))
    return result, points


def large_cabinet(input_file):
    pieces = list(solids(step(input_file)))
    require(len(pieces) == 104, "Unexpected 800 cabinet composition")
    back = pieces[2]
    seating = -136.065685
    starter = -139.065685
    require(abs(bounds(back)[2] - starter) < .001, "Unexpected rear plate datum")
    points = grid(379)
    remaining = []
    exterior = []
    excluded = 0
    for index, solid in enumerate(pieces, 1):
        b = bounds(solid)
        # Four plugs ship in the factory fixing openings. They are removed for bolting.
        plug = any(abs((b[0] + b[3]) / 2 - x) < .001 and abs((b[1] + b[4]) / 2 - y) < .001
                   and abs(b[3] - b[0] - 11.5) < .001 and abs(b[2] + 137.565685) < .001
                   for x, y, _ in points)
        if not plug:
            # These vendor screws are inside the housing. Their modeled helical
            # threads dominate STEP and STL sizes and do not affect panel mounting.
            if max(b[k + 3] - b[k] for k in range(3)) < 25 and face_count(solid) >= 350:
                excluded += 1
            else:
                remaining.append(solid)
                if index in {1, 2, 3, 4, 18, 30, 60, 61, 81, 94, 95} or b[1] < -400.001 or b[3] > 400.001 or b[5] > 162.5:
                    exterior.append(solid)
    require(excluded == 12 and len(remaining) == 88, "Unexpected mounting plugs or internal screws")
    holes = [cylinder((x, y, seating - .1), (0, 0, 1), 4.5, 1.4) for x, y, _ in points]
    remaining[2] = cut(back, holes, 4 * pi * (4.5 ** 2 - 4 ** 2) * 1.2)
    exterior[2] = remaining[2]
    for x, y, _ in points:
        spacer = cylinder((x, y, starter), (0, 0, 1), 10, 3)
        bore = cylinder((x, y, starter - .1), (0, 0, 1), 4.5, 3.2)
        fitted = cut(spacer, [bore], pi * 4.5 ** 2 * 3)
        remaining.append(fitted)
        exterior.append(fitted)
    transform = gp_Trsf()
    transform.SetTranslation(gp_Vec(0, 0, -starter))
    result = BRepBuilderAPI_Transform(compound(remaining), transform, False).Shape()
    # The editor shows the exterior of a closed cabinet. The exact mounting
    # plate and internal fittings are retained in the STEP file.
    preview = BRepBuilderAPI_Transform(compound(exterior), transform, False).Shape()
    require(bounds(preview) == bounds(result), "Preview lost the enclosure envelope")
    check_bores(result, points, (0, 0, 1), 4.3, 4.5, (1, 0, 0))
    check_bores(preview, points, (0, 0, 1), 4.3, 4.5, (1, 0, 0))
    return result, points, preview


def stand_variant(root, asset):
    path = root / asset["source"]
    require(digest(path) == asset["sourceHash"], "Stand source changed")
    original = step(path)
    lower, _ = asset["cabinetPoints"]
    x, y, z = lower
    upper = [x, y + 758, z]
    hole = cylinder((x - .1, upper[1], z), (1, 0, 0), 5.5, 3.2)
    result = cut(original, [hole], pi * 5.5 ** 2 * 3)
    require(bounds(result) == asset["bounds"], "Machining changed the stand envelope")
    check_bores(result, [lower, upper], (1, 0, 0), 3.1, 5.5, (0, 1, 0))
    return result, [lower, upper]


def publish(root, shape, name, details, preview=None):
    relative = GENERATED / (name + ".step")
    path = root / relative
    require(not path.exists(), f"CAD file already exists: {path.name}")
    path.parent.mkdir(parents=True, exist_ok=True)
    writer = STEPControl_Writer()
    require(writer.Transfer(shape, STEPControl_AsIs) == IFSelect_RetDone and writer.Write(str(path)) == IFSelect_RetDone,
            f"STEP export failed: {name}")
    box = bounds(shape)
    source_hash = digest(path)
    asset_name = f"model-{source_hash}-v1.stl"
    mesh = FRONTEND / "public/model-assets" / asset_name
    mesh.parent.mkdir(parents=True, exist_ok=True)
    preview = shape if preview is None else preview
    BRepMesh_IncrementalMesh(preview, .12, False, .20, False)
    stl = StlAPI_Writer()
    stl.ASCIIMode = False
    require(stl.Write(preview, str(mesh)) and mesh.stat().st_size > 84, f"STL export failed: {name}")
    print(name, box, flush=True)
    return {**details, "source": relative.as_posix(), "sourceHash": source_hash,
            "meshUrl": f"/model-assets/{asset_name}", "meshHash": digest(mesh), "bounds": box}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("small_step", type=Path, help="Read-only SolidWorks STEP export of the library source")
    parser.add_argument("large_step", type=Path, help="Manufacturer STEP of DKC R5ST0883")
    args = parser.parse_args()
    small_source = PARTS / "ШУ600_600_250.SLDPRT"
    require(digest(args.root / small_source) == CAD_600_SHA and digest(args.large_step) == DKC_SHA, "Source revision changed")
    small, small_points = small_cabinet(args.small_step)
    large, large_points, preview = large_cabinet(args.large_step)
    existing = json.loads((FRONTEND / "data/frame-stand-models.json").read_text(encoding="utf-8-sig"))["assets"]
    adapted = {side: stand_variant(args.root, existing[side + "1800"]) for side in ("left", "right")}
    result = {"version": 1, "revision": "square-cabinet-mounts-v1", "cabinets": {
        "600": publish(args.root, small, "cabinet-600x600x250", dict(widthMm=600, heightMm=600,
                       mountingPoints=small_points, mountingStackMm=1, originalSource=small_source.as_posix(),
                       originalSourceHash=CAD_600_SHA)),
        "800": publish(args.root, large, "cabinet-800x800x300-R5ST0883", dict(widthMm=800, heightMm=800,
                       mountingPoints=large_points, mountingStackMm=4.2, spacerThicknessMm=3,
                       manufacturerArticle="R5ST0883", productUrl=DKC_PRODUCT, cadUrl=DKC_CAD, originalSourceHash=DKC_SHA), preview),
    }, "stands": {}}
    for side, (shape, points) in adapted.items():
        original = existing[side + "1800"]
        result["stands"][side] = publish(args.root, shape, f"stand-1800-{side}-cabinet-800x800",
                                        {**original, "cabinetPoints": points, "originalSource": original["source"],
                                         "originalSourceHash": original["sourceHash"]})
    target = FRONTEND / "data/square-cabinet-models.json"
    target.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
