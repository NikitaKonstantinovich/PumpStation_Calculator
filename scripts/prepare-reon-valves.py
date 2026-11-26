"""Prepare unscaled REON STEP assets and dimension-based control-kit layouts."""
import argparse
import json
import sys
from hashlib import sha256
from pathlib import Path
from shutil import copyfile
from tempfile import TemporaryDirectory

from OCP.Bnd import Bnd_Box
from OCP.BRep import BRep_Builder, BRep_Tool
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepBuilderAPI import BRepBuilderAPI_Copy
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepGProp import BRepGProp
from OCP.BRepLib import BRepLib
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRepTools import BRepTools
from OCP.GeomAbs import GeomAbs_Cone, GeomAbs_Plane
from OCP.GProp import GProp_GProps
from OCP.STEPControl import STEPControl_Reader
from OCP.ShapeFix import ShapeFix_Shape
from OCP.ShapeUpgrade import ShapeUpgrade_ShapeDivideClosed
from OCP.StlAPI import StlAPI_Writer
from OCP.TopAbs import TopAbs_FACE
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS, TopoDS_Compound

from model_assets import valid_stl

FRONTEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(FRONTEND / "services/solidworks-export"))
from prepare import generate

ROOT = FRONTEND.parent
SOURCE = ROOT / "Equipment/Valves/3D/REON"
ASSETS = FRONTEND / "public/model-assets"
REFERENCE = "https://reon-armatura.ru/documentation/chertezhi-i-3d-modeli/"
BRACKETS = ROOT / "Equipment/FabricatedParts/3D/Кронштейны"
# The wing seats are at native Y=27. These are the slot midpoints projected
# after turning the native XZ mounting plane into the valve's XY cover plane.
LOCAL_BRACKETS = {50: ("40-80", 61.5, 80), 70: ("100-150", 65.45, 72)}
# RSV81 is the geometric representation of the existing RSV811 product rows.
# Z is the native bore axis, Y is the stem axis. Flat annular mating planes
# define insertion length; projecting details remain in the unscaled mesh.
# Tuple: mating Z faces, lower mounting deck Y, outer Z faces, bore center XY.
RSV81 = {
    25: (-17.5, 17.5, 92.606155, -19, 19, 0, 0),
    40: (-18.09, 18.09, 90.550653, -20, 20, -18.08555, -12.428535),
    50: (-21.5, 21.5, 133.633699, -22, 22, 0, 0),
    65: (-23, 23, 139.418975, -24, 24, 0, 0),
    80: (-23, 23, 155.918975, -24, 24, 0, 0),
    100: (-26, 26, 168.628462, -26.5, 26.5, 0, 0),
    125: (-28, 28, 184.169126, -28.5, 28.5, 0, 0),
    150: (-28, 28, 197.628462, -28.5, 28.5, 0, 0),
    200: (-30, 30, 237.746299, -31.5, 31.5, 0, 0),
    250: (-34, 34, 268.051001, -34.5, 34.5, 0, 0),
    300: (-39, 39, 305.451001, -40, 40, 0, 0),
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

def split_conical_mesh_face(face):
    # Some imported periodic cones fail OCCT's wire triangulation. Split only
    # a render copy along its seam; the source STEP and native BRep stay intact.
    copied = BRepBuilderAPI_Copy(face, True, False).Shape()
    splitter = ShapeUpgrade_ShapeDivideClosed(copied)
    splitter.SetNbSplitPoints(1)
    if not splitter.Perform():
        raise ValueError("Unable to split unmeshed periodic cone")
    fixer = ShapeFix_Shape(splitter.Result())
    fixer.Perform()
    result = fixer.Shape()
    BRepLib.SameParameter_s(result, 1e-7, True)
    before, after = GProp_GProps(), GProp_GProps()
    BRepGProp.SurfaceProperties_s(face, before)
    BRepGProp.SurfaceProperties_s(result, after)
    if (not BRepCheck_Analyzer(result).IsValid() or
        abs(before.Mass() - after.Mass()) > max(1e-6, abs(before.Mass()) * 1e-8) or
        before.CentreOfMass().Distance(after.CentreOfMass()) > 1e-5 or
        max(abs(a-b) for a, b in zip(bounds(face), bounds(result))) > .001):
        raise ValueError("Periodic cone render repair changed its geometry")
    mesh = BRepMesh_IncrementalMesh(result, .3, False, .25, False)
    if not mesh.IsDone():
        raise ValueError("Split periodic cone triangulation failed")
    faces = []
    explorer = TopExp_Explorer(result, TopAbs_FACE)
    while explorer.More():
        faces.append(TopoDS.Face(explorer.Current()))
        explorer.Next()
    if len(faces) != 2:
        raise ValueError("Unexpected periodic cone patch count")
    return faces

def publish(shape, source_hash):
    target = ASSETS / f"model-{source_hash}-v1.stl"
    if not valid_stl(target):
        temporary = target.with_suffix(".tmp.stl")
        mesh = BRepMesh_IncrementalMesh(shape, .45, False, .35, False)
        if not mesh.IsDone():
            raise ValueError(f"Meshing failed for {source_hash}")
        faces = []
        explorer = TopExp_Explorer(shape, TopAbs_FACE)
        while explorer.More():
            faces.append(TopoDS.Face(explorer.Current()))
            explorer.Next()
        render_faces = []
        split_repaired = False
        for face in faces:
            triangulation = BRep_Tool.Triangulation_s(face, TopLoc_Location())
            if triangulation is not None and triangulation.NbTriangles() > 0:
                render_faces.append(face)
                continue
            properties = GProp_GProps()
            BRepGProp.SurfaceProperties_s(face, properties)
            # Zero-area topology contributes no renderable surface.
            if abs(properties.Mass()) <= 1e-6:
                render_faces.append(face)
                continue
            BRepTools.Clean_s(face)
            retry = BRepMesh_IncrementalMesh(face, .3, False, .25, False)
            triangulation = BRep_Tool.Triangulation_s(face, TopLoc_Location())
            if not retry.IsDone() or triangulation is None or triangulation.NbTriangles() == 0:
                if BRepAdaptor_Surface(face).GetType() == GeomAbs_Cone:
                    render_faces.extend(split_conical_mesh_face(face))
                    split_repaired = True
                    continue
                raise ValueError(f"Missing face triangulation for {source_hash}: {properties.Mass():.9g} mm2")
            render_faces.append(face)
        # Cleaning a shared face must leave every other nonempty face meshed.
        for face in render_faces:
            triangulation = BRep_Tool.Triangulation_s(face, TopLoc_Location())
            if triangulation is None or triangulation.NbTriangles() == 0:
                properties = GProp_GProps()
                BRepGProp.SurfaceProperties_s(face, properties)
                if abs(properties.Mass()) > 1e-6:
                    raise ValueError(f"Incomplete STL surface for {source_hash}: {properties.Mass():.9g} mm2")
        render_shape = shape
        if split_repaired:
            # A flat face compound is used only for STL serialization. Native
            # solids and assembly topology remain available for CAD export.
            render_shape = TopoDS_Compound()
            builder = BRep_Builder()
            builder.MakeCompound(render_shape)
            for face in render_faces:
                builder.Add(render_shape, face)
        writer = StlAPI_Writer()
        writer.ASCIIMode = False
        if not mesh.IsDone() or not writer.Write(render_shape, str(temporary)) or not valid_stl(temporary):
            raise ValueError(f"Invalid STL for {source_hash}")
        temporary.replace(target)
    return {"sourceHash": source_hash, "meshHash": sha256(target.read_bytes()).hexdigest(),
            "meshUrl": f"/model-assets/{target.name}", "bounds": bounds(shape)}

def layout_asset(name, key, geometry, layouts):
    digest = sha256(f"reon-kv-layout-v1:{key}".encode()).hexdigest()
    layouts[digest] = geometry
    return {"name": name, **publish(generate(geometry), digest)}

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
        if row.get("modelSeries") == "RSV81":
            entry = models[key]
            entry.update({field: row[field] for field in ("source", "sourceHash", "meshHash", "meshUrl", "bounds", "ports")})
            entry["name"] = f"РЕОН {Path(source).stem} для позиции RSV811"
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
    global ROOT, SOURCE, BRACKETS
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT, help="Root of the installed Equipment library")
    args = parser.parse_args()
    ROOT = args.root.resolve()
    SOURCE = ROOT / "Equipment/Valves/3D/REON"
    BRACKETS = ROOT / "Equipment/FabricatedParts/3D/Кронштейны"
    if not SOURCE.is_dir():
        parser.error("The Equipment library was not found. Pass its installed root with --root.")
    catalog = json.loads((FRONTEND / "data/reon-valves.json").read_text("utf-8"))
    previous = json.loads((FRONTEND / "data/reon-valve-models.json").read_text("utf-8"))
    previous_registry = json.loads((FRONTEND / "data/reon-valve-registry.json").read_text("utf-8"))
    rows, registry, mounts = [], [], []
    ASSETS.mkdir(parents=True, exist_ok=True)
    layouts = dict(previous.get("controlLayouts", {}))
    switch = layout_asset("Концевой выключатель KZ-8111 РЕОН", "switch", {"kind": "reon-limit-switch"}, layouts)
    plates = {}
    for series in ("RSV811", "RSV30RED-T", "RSV32-T"):
        butterfly = series == "RSV811"
        for item in catalog[series]["items"]:
            dn, length = item["dn"], item["length"]
            native_dn = 25 if butterfly and dn == 32 else dn
            native_series = "RSV81" if butterfly else series
            native_size = "25-32" if butterfly and dn in (25, 32) else str(native_dn)
            path = SOURCE / f"{native_series}-DN{native_size}.step"
            if not path.is_file():
                if butterfly:
                    prior = next((row for row in previous["rows"] if row["series"] == series and row["dn"] == dn), None)
                    if prior is None:
                        raise FileNotFoundError(f"Missing CAD source and existing binding for RSV811 DN{dn}")
                    rows.append(prior)
                    keys = {f"equipment:reon:rsv811-{color}-dn{dn}" for color in ("red", "blue")}
                    registry.extend(row for row in previous_registry["models"] if row["key"] in keys)
                    mounts.extend(row for row in previous["controls"]["rows"] if row["dn"] == dn)
                continue
            shape = read_step(path)
            if butterfly:
                low, high, deck, seal_low, seal_high, bore_x, bore_y = RSV81[native_dn]
                axis = 2
                rotation = [90, 90, 0]
                position = [-low, -bore_x, -bore_y]
                inlet, outlet = [bore_x, bore_y, low], [bore_x, bore_y, high]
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
            model = {"series": series, "dn": dn, "drive": "handle" if butterfly else "none", "source": source,
                     **asset, "length": round(high-low, 3), "catalogLength": length, "position": position, "rotation": rotation,
                     "matingAreas": areas}
            direction = 1 if outlet[axis] > inlet[axis] else -1
            ports = [{"id": name, "point": point, "axis": [direction*sign if k == axis else 0 for k in range(3)], "provisional": not butterfly}
                     for name, point, sign in (("inlet", inlet, -1), ("outlet", outlet, 1))]
            if butterfly:
                model.update({"modelSeries": "RSV81", "bodyPlanes": [low, high],
                              "sealPlanes": [seal_low, seal_high], "ports": ports})
            rows.append(model)
            warnings = ["STEP производителя; геометрия и монтажные торцы проверены."]
            if butterfly:
                warnings.append("Геометрия RSV81 применяется к позиции RSV811. Данные позиции берутся из каталога RSV811.")
            if abs(high-low-length) > .01:
                warnings.append(f"Строительная длина по каталогу {length} мм; по STEP {high-low:.3f} мм.")
            if not butterfly:
                warnings.append("Направление потока проверьте по стрелке на изделии.")
            registry.extend({"key": f"equipment:{id}", "source": source, "sourceHash": asset["sourceHash"], "units": "mm",
                             "mapping": "series_geometry_review", "ports": ports, "warnings": warnings} for id in ids)
            if butterfly and dn not in (25, 32):
                if planar_area(shape, 1, deck) < 500:
                    raise ValueError(f"Missing top mounting plane for RSV811 DN{dn}")
                circle, square = item["boltCircle"], item["stemSquare"]
                mid = (low + high) / 2
                center = [bore_x, deck, mid]
                if circle in LOCAL_BRACKETS:
                    if circle not in plates:
                        plates[circle] = reviewed_plate(circle)
                    bracket, along, across = plates[circle]
                    positions = [[bore_x+across, deck+27, mid-along], [bore_x-along, deck+27, mid+across]]
                    rotations, bracket_rotation = [[-90,0,180],[-90,0,-90]], [0,-90,0]
                else:
                    key = f"plate-{circle}-{square}"
                    if key not in plates:
                        geometry = {"kind": "reon-switch-plate", "boltCircleMm": circle, "stemSquareMm": square}
                        plates[key] = layout_asset("Площадка концевых выключателей РЕОН", key, geometry, layouts)
                    bracket, reach = plates[key], circle / 2 + 20
                    positions = [[bore_x, deck+3, mid+reach], [bore_x-reach, deck+3, mid]]
                    rotations, bracket_rotation = [[-90,0,0],[-90,0,-90]], [-90,0,-90]
                mounts.append({"dn": dn, "valveHash": asset["sourceHash"], "boltCircle": circle, "bracket": bracket,
                               "bracketPosition": center, "bracketRotation": bracket_rotation,
                               "switchPositions": positions, "switchRotations": rotations})
    put_json("reon-valve-models.json", {"version": 1, "source": REFERENCE, "rows": rows, "controlLayouts": layouts,
                                       "controls": {"revision": "reon-kv-rsv81-v4", "switch": switch, "rows": mounts}})
    put_json("reon-valve-registry.json", {"version": 1, "models": registry})
    publish_library(rows)
    replaced = [row["dn"] for row in rows if row.get("modelSeries") == "RSV81"]
    print(f"Prepared {len(rows)} valve bindings and {len(mounts)} control-kit layouts")
    print(f"RSV81 geometry is available for RSV811 DN: {', '.join(map(str, replaced))}")

if __name__ == "__main__":
    main()
