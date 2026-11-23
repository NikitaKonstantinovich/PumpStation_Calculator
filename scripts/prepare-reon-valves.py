"""Prepare unscaled REON STEP assets and dimension-based control-kit layouts."""
import argparse
import json
from hashlib import sha256
from math import sqrt
from pathlib import Path
from shutil import copyfile
from tempfile import TemporaryDirectory

from OCP.Bnd import Bnd_Box
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepGProp import BRepGProp
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCP.GeomAbs import GeomAbs_Plane
from OCP.GProp import GProp_GProps
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt
from OCP.STEPControl import STEPControl_Reader
from OCP.StlAPI import StlAPI_Writer
from OCP.TopAbs import TopAbs_FACE
from OCP.TopExp import TopExp_Explorer
from OCP.TopoDS import TopoDS

from model_assets import valid_stl

FRONTEND = Path(__file__).resolve().parents[1]
ROOT = FRONTEND.parent
SOURCE = ROOT / "Equipment/Valves/3D/REON"
ASSETS = FRONTEND / "public/model-assets"
REFERENCE = "https://reon-armatura.ru/documentation/chertezhi-i-3d-modeli/"
BRACKETS = ROOT / "Equipment/FabricatedParts/3D/Кронштейны"
# The wing seats are at native Y=27. These are the slot midpoints projected
# after turning the native XZ mounting plane into the valve's XY cover plane.
LOCAL_BRACKETS = {50: ("40-80", 61.5, 80), 70: ("100-150", 65.45, 72)}
# Native signed mating planes, transverse bore offset and mounting deck from STEP.
BUTTERFLY = {
    25: (0, 16, 48, 0, None),
    40: (1, 0, 42, 0, 132),
    50: (1, 0, 42, 0, 132),
    65: (0, -22.5, 22.5, 22.5, 140),
    80: (0, -23, 23, 0, 150),
    100: (0, 0, 50, 0, 165),
    125: (0, -27.5, 27.5, 0, 181),
    150: (0, -28, 28, 0, 197),
    200: (0, -30, 30, 0, 225.5),
    250: (0, -34, 34, 0, 258),
    300: (0, 0, 75, 0, 296.5),
}

def read_step(path):
    reader = STEPControl_Reader()
    if reader.ReadFile(str(path)) != 1:
        raise ValueError(f"Invalid STEP {path}")
    reader.SetSystemLengthUnit(1)
    if not reader.TransferRoots():
        raise ValueError(f"Empty STEP {path}")
    return reader.OneShape()

def bounds(shape):
    box = Bnd_Box()
    BRepBndLib.AddOptimal_s(shape, box, False, False)
    return [round(v, 6) for v in (*box.CornerMin().Coord(), *box.CornerMax().Coord())]

def planar_area(shape, axis, coordinate):
    explorer = TopExp_Explorer(shape, TopAbs_FACE)
    area = 0
    while explorer.More():
        face = TopoDS.Face(explorer.Current())
        surface = BRepAdaptor_Surface(face)
        if surface.GetType() == GeomAbs_Plane:
            plane = surface.Plane()
            if abs(plane.Axis().Direction().Coord()[axis]) > .999999 and abs(plane.Location().Coord()[axis]-coordinate) < .002:
                props = GProp_GProps()
                BRepGProp.SurfaceProperties_s(face, props)
                area += props.Mass()
        explorer.Next()
    return round(area, 2)

def publish(shape, source_hash):
    target = ASSETS / f"model-{source_hash}-v1.stl"
    if not valid_stl(target):
        temporary = target.with_suffix(".tmp.stl")
        mesh = BRepMesh_IncrementalMesh(shape, .45, False, .35, False)
        writer = StlAPI_Writer()
        writer.ASCIIMode = False
        if not mesh.IsDone() or not writer.Write(shape, str(temporary)) or not valid_stl(temporary):
            raise ValueError(f"Invalid STL for {source_hash}")
        temporary.replace(target)
    return {"sourceHash": source_hash, "meshHash": sha256(target.read_bytes()).hexdigest(),
            "meshUrl": f"/model-assets/{target.name}", "bounds": bounds(shape)}

def box(x, y, z, width, depth, height):
    return BRepPrimAPI_MakeBox(gp_Pnt(x, y, z), width, depth, height).Shape()

def cylinder(x, y, z, radius, length):
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x, y, z), gp_Dir(0, 0, 1)), radius, length).Shape()

def layout_asset(name, shape, key):
    return {"name": name, **publish(shape, sha256(f"reon-kv-layout-v1:{key}".encode()).hexdigest())}

def plate(circle, key, square):
    # Approximate two wings based on REON's assembly photo. Only the ISO
    # mounting circle and shaft dimensions are taken from the valve catalogue.
    hub = circle / 2 + 8
    side = hub + 40
    plate_shape = BRepAlgoAPI_Fuse(box(-side, -hub, 0, 2*side, 2*hub, 3),
                                 box(-hub, -side, 0, 2*hub, 2*side, 3)).Shape()
    plate_shape = BRepAlgoAPI_Cut(plate_shape, cylinder(0, 0, -1, square/sqrt(2)+1, 5)).Shape()
    spacing = circle/(2*sqrt(2))
    for x in (-spacing, spacing):
        for y in (-spacing, spacing):
            plate_shape = BRepAlgoAPI_Cut(plate_shape, cylinder(x, y, -1, {50:4,70:5,102:6}[circle], 5)).Shape()
    return layout_asset("Площадка концевых выключателей РЕОН", plate_shape, key)

def reviewed_plate(circle):
    sizes, along, across = LOCAL_BRACKETS[circle]
    path = BRACKETS / f"Кронштейн концевых выключателей для REON RSV811 Dn{sizes}.STEP"
    # OCCT's Windows STEP reader may not accept non-ASCII paths.
    with TemporaryDirectory(prefix="reon-plate-", dir=ASSETS) as temporary:
        ascii_copy = Path(temporary) / "bracket.step"
        copyfile(path, ascii_copy)
        shape = read_step(ascii_copy)
    if planar_area(shape, 1, 0) < 3000 or planar_area(shape, 1, 27) < 5000:
        raise ValueError(f"Mounting planes changed in {path.name}")
    return {"name": path.stem, "source": path.relative_to(ROOT).as_posix(),
            **publish(shape, sha256(path.read_bytes()).hexdigest())}, along, across

def publish_library(rows):
    path = ASSETS / "library.json"
    if not path.is_file():
        return
    library = json.loads(path.read_text("utf-8"))
    models = {model["id"]: model for model in library["models"]}
    for row in rows:
        key, source = row["sourceHash"], row["source"]
        if key in models:
            entry = models[key]
            entry["sources"] = list(dict.fromkeys([*entry["sources"], source]))
            entry["categories"] = list(dict.fromkeys([*entry["categories"], "РЕОН"]))
        else:
            models[key] = {**{key: row[key] for key in ("source", "sourceHash", "meshHash", "meshUrl", "bounds")},
                           "id": key, "sources": [source], "name": f"РЕОН {Path(source).stem}",
                           "categories": ["Арматура", "РЕОН"], "units": "mm", "status": "ready", "ports": [],
                           "bytes": (ASSETS / Path(row["meshUrl"]).name).stat().st_size,
                           "warnings": ["Исходная STEP-модель РЕОН. Автоматическая посадка доступна из спецификации."]}
    library["models"] = list(models.values())
    summary = library["summary"]
    summary["uniqueModels"] = len(models)
    summary["sourceFiles"] = sum(len(model["sources"]) for model in models.values())
    summary["duplicates"] = summary["sourceFiles"] - len(models)
    summary["ready"] = sum(model["status"] == "ready" for model in models.values())
    temporary = path.with_suffix(".reon.tmp")
    temporary.write_text(json.dumps(library, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    temporary.replace(path)

def put_json(name, value):
    dest = FRONTEND / "data" / name
    raw = json.dumps(value, ensure_ascii=False, indent=2) + "\n"
    temporary = dest.with_suffix(".tmp")
    temporary.write_text(raw, encoding="utf-8")
    temporary.replace(dest)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.parse_args()
    catalog = json.loads((FRONTEND / "data/reon-valves.json").read_text("utf-8"))
    rows, registry, mounts = [], [], []
    ASSETS.mkdir(parents=True, exist_ok=True)
    switch_body = BRepAlgoAPI_Fuse(box(-14, -35, 0, 28, 62, 25), box(-14, 25, 0, 28, 14, 26)).Shape()
    switch_shape = BRepAlgoAPI_Fuse(switch_body, box(-3, 38, 9, 6, 8, 7)).Shape()
    switch = layout_asset("Концевой выключатель KZ-8111 РЕОН", switch_shape, "switch")
    plates = {}
    for series in ("RSV811", "RSV30RED-T", "RSV32-T"):
        butterfly = series == "RSV811"
        for item in catalog[series]["items"]:
            dn, length = item["dn"], item["length"]
            native_dn = 25 if butterfly and dn == 32 else dn
            path = SOURCE / f"{series}-DN{native_dn}.step"
            if not path.is_file():
                continue
            shape = read_step(path)
            if butterfly:
                axis, low, high, offset, deck = BUTTERFLY[native_dn]
                rotation = [0, 0, -90] if axis == 1 else [0, 0, 0]
                position = [-low, 0 if axis == 1 else -offset, 0]
                inlet, outlet = ([offset, low, 0], [offset, high, 0]) if axis == 1 else ([low, offset, 0], [high, offset, 0])
                ids = [f"reon:rsv811-{color}-dn{dn}" for color in ("red", "blue")]
            else:
                axis = 2
                measured_bounds = bounds(shape)
                low, high = (round(measured_bounds[i], 3) for i in (2, 5))
                rotation = [0, 90, 0] if dn != 40 else [180, -90, 0]
                direction = 1 if dn != 40 else -1
                position = [-low if direction == 1 else high, 0, 0]
                inlet, outlet = ([0, 0, low], [0, 0, high]) if direction == 1 else ([0, 0, high], [0, 0, low])
                ids = [f"reon:{series.lower()}-dn{dn}"]
            areas = [planar_area(shape, axis, c) for c in (low, high)]
            if min(areas) < dn*dn*.1:
                raise ValueError(f"Missing mating faces for {series} DN{dn}: {areas}")
            source = path.relative_to(ROOT).as_posix()
            asset = publish(shape, sha256(path.read_bytes()).hexdigest())
            rows.append({"series": series, "dn": dn, "drive": "handle" if butterfly else "none", "source": source,
                         **asset, "length": round(high-low, 3), "catalogLength": length, "position": position, "rotation": rotation,
                         "matingAreas": areas})
            direction = 1 if outlet[axis] > inlet[axis] else -1
            ports = [{"id": name, "point": point, "axis": [direction*sign if k == axis else 0 for k in range(3)], "provisional": not butterfly}
                     for name, point, sign in (("inlet", inlet, -1), ("outlet", outlet, 1))]
            warnings = ["STEP производителя; геометрия и монтажные торцы проверены."]
            if abs(high-low-length) > .01:
                warnings.append(f"Строительная длина по каталогу {length} мм; по STEP {high-low:.3f} мм.")
            if not butterfly:
                warnings.append("Направление потока проверьте по стрелке на изделии.")
            registry.extend({"key": f"equipment:{id}", "source": source, "sourceHash": asset["sourceHash"], "units": "mm",
                             "mapping": "series_geometry_review", "ports": ports, "warnings": warnings} for id in ids)
            if butterfly and deck is not None:
                if planar_area(shape, 2, deck) < 500:
                    raise ValueError(f"Missing top mounting plane for RSV811 DN{dn}")
                circle, square = item["boltCircle"], item["stemSquare"]
                mid = (low + high) / 2
                center = [offset, mid, deck] if axis == 1 else [mid, offset, deck]
                x, y, z = center
                if circle in LOCAL_BRACKETS:
                    if circle not in plates:
                        plates[circle] = reviewed_plate(circle)
                    bracket, along, across = plates[circle]
                    positions = [[x-along, y+across, z+27], [x+across, y-along, z+27]]
                    rotations, bracket_rotation = [[0,0,-90],[0,0,0]], [90,0,0]
                else:
                    key = f"plate-{circle}-{square}"
                    if key not in plates:
                        plates[key] = plate(circle, key, square)
                    bracket, reach = plates[key], circle / 2 + 20
                    positions = [[x+reach, y, z+3], [x, y-reach, z+3]]
                    rotations, bracket_rotation = [[0,0,90],[0,0,0]], [0,0,0]
                mounts.append({"dn": dn, "valveHash": asset["sourceHash"], "boltCircle": circle, "bracket": bracket,
                               "bracketPosition": center, "bracketRotation": bracket_rotation,
                               "switchPositions": positions, "switchRotations": rotations})
    put_json("reon-valve-models.json", {"version": 1, "source": REFERENCE, "rows": rows,
                                       "controls": {"revision": "reon-kv-layout-v2", "switch": switch, "rows": mounts}})
    put_json("reon-valve-registry.json", {"version": 1, "models": registry})
    publish_library(rows)
    print(f"Prepared {len(rows)} valve bindings and {len(mounts)} control-kit layouts")

if __name__ == "__main__":
    main()
