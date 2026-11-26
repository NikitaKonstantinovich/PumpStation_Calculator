"""Index original CHLF(T) STEP solids against the exact display STL (millimetres).

Usage: python prepare-chlft-step-meshes.py EQUIPMENT_ROOT MODEL_ASSET_DIR
Requires cadquery-ocp and numpy. No source mesh is modified or republished.
"""
import argparse
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import numpy as np
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.Bnd import Bnd_Box
from OCP.STEPControl import STEPControl_Reader
from OCP.StlAPI import StlAPI_Writer
from OCP.TopAbs import TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer

ROOT = Path(__file__).resolve().parents[1]
RECORD = np.dtype([("normal", "<f4", (3,)), ("v", "<f4", (3, 3)), ("attr", "<u2")])

def json_at(path):
    return json.loads(path.read_text(encoding="utf-8"))

def coordinates(raw):
    n = int.from_bytes(raw[80:84], "little")
    assert n > 0 and len(raw) == 84 + n * 50, "Invalid binary STL"
    return np.frombuffer(raw, offset=84, dtype=RECORD)["v"]

def fnv32(points):
    result = 2166136261
    for byte in points.tobytes(order="C"):
        result = (result ^ byte) * 16777619 & 0xffffffff
    return format(result, "08x")

def limits(solid):
    box = Bnd_Box()
    BRepBndLib.AddOptimal_s(solid, box, False, False)
    return [round(p.Coord(i), 4) for p in (box.CornerMin(), box.CornerMax()) for i in (1, 2, 3)]

def index_model(model, entry, root, assets, scratch):
    source_hash = model["referenceStepHash"]
    src = root / entry["evidence"]["path"]
    assert hashlib.sha256(src.read_bytes()).hexdigest() == source_hash
    mount = entry["mounting"]
    assert mount["cad"]["sourceHash"] == source_hash
    meta = json_at(src.with_suffix(".normalization.json"))
    assert meta["outputSha256"] == source_hash and meta["connectionPlaneAtOriginVerified"]
    assert meta["units"] == "mm" and meta["verticalNormalized"] == "+Z"
    raw = (assets / ("model-" + source_hash + "-v1.stl")).read_bytes()
    triangles = coordinates(raw)
    reader = STEPControl_Reader()
    assert int(reader.ReadFile(str(src))) == 1
    reader.SetSystemLengthUnit(1.0)
    assert reader.TransferRoots()
    shape = reader.OneShape()
    outer = limits(shape)
    mesher = BRepMesh_IncrementalMesh(shape, .6, False, .45, False)
    assert mesher.IsDone()
    explorer = TopExp_Explorer(shape, TopAbs_SOLID)
    writer = StlAPI_Writer()
    writer.ASCIIMode = False
    solids = []
    start = 0
    while explorer.More():
        solid = explorer.Current()
        box = limits(solid)
        assert writer.Write(solid, str(scratch))
        part = coordinates(scratch.read_bytes())
        stop = start + len(part)
        # A span is valid only when all original STL triangles match this STEP solid.
        actual = triangles[start:stop]
        if part.shape != actual.shape or not np.allclose(part, actual, atol=.001, rtol=0):
            raise ValueError(f"STEP tessellation/order differs at {model['model']} triangle {start}")
        if abs(box[3] - outer[3]) < .01:
            kind = "motor"
        elif abs(box[0] - outer[0]) < .01:
            kind = "hydraulic"
        elif abs(box[2] - outer[2]) < .01:
            kind = "base"
        else:
            kind = "hardware"
        if kind != "hardware":
            solids.append(dict(kind=kind, first=start, end=stop, bounds=box))
        start = stop
        explorer.Next()
    assert start == len(triangles)
    assert [s["kind"] for s in solids].count("motor") == [s["kind"] for s in solids].count("hydraulic") == 1
    motor = next(s for s in solids if s["kind"] == "motor")
    motor_points = triangles[motor["first"]:motor["end"]].reshape(-1,3)
    motor["meshBounds"] = [round(float(v), 4) for v in [*motor_points.min(0), *motor_points.max(0)]]
    # Fan cover gives the radial reference. Its rear portion excludes the terminal box and feet.
    mx = motor["bounds"][3]
    rear = motor_points[(motor_points[:,0] > mx - 45) & (np.abs(motor_points[:,2]) < 9)]
    motor_radius = float(np.max(np.abs(rear[:,1])))
    assert 55 < motor_radius < 140, (model["model"], motor_radius)
    rings = sorted(mount["cad"]["pointsMm"])
    assert len(rings) == 4 and len({round(p[1],2) for p in rings}) == 2
    vertices = triangles.reshape(-1,3)
    floor_points = vertices[np.abs(vertices[:,2] - outer[2]) < .01]
    half_width = round(float(np.max(np.abs(floor_points[:,1]))), 3)
    return dict(meshSha256=hashlib.sha256(raw).hexdigest(), triangleCount=len(triangles),
                positionFnv32=fnv32(triangles), bounds=outer, outlet=[round(n,4) for n in meta["outletNormalizedMm"]],
                feet=rings, bore=mount["holes"][0]["diameterMm"], baseHalfWidth=half_width,
                motorRadius=round(motor_radius,3), solids=solids)

def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("equipment_root", type=Path, help="Parent of the Equipment directory")
    cli.add_argument("assets", type=Path)
    cli.add_argument("--output", type=Path, default=ROOT / "data/chlft-step-meshes.json")
    args = cli.parse_args()
    models = json_at(ROOT / "data/pump-catalog/chlft.json")["models"]
    entries = {r["evidence"]["sha256"]: r for r in json_at(ROOT / "data/horizontal-frame-mounts.json")["rows"] if r["series"] == "CHLF"}
    with TemporaryDirectory() as folder:
        result = {m["referenceStepHash"]: index_model(m, entries[m["referenceStepHash"]], args.equipment_root,
                  args.assets, Path(folder) / "solid.stl") for m in models}
    assert len(result) == 28
    args.output.write_text(json.dumps(dict(version=1, models=result), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

if __name__ == "__main__":
    main()

