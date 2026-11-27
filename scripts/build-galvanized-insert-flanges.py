"""Build the PN16 insertion rings from STEP exports of the library's SOLIDWORKS parts.

Pass --exports with DN25.step, DN32.step, …, DN125.step and DN65-4.step.
All outputs use millimetres, X=0 at the collar seat and the browser's hole clocking.
"""
import argparse
import hashlib
import importlib.util
import json
import math
import re
from pathlib import Path

from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakePolygon, BRepBuilderAPI_Transform
from OCP.BRepPrimAPI import BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakeRevol
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer
from OCP.gp import gp_Ax1, gp_Ax2, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("stamp_measure", ROOT / "scripts/index-stamped-flanges.py")
stamp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stamp)
SERIES = "https://neuer.ru/flantsy-nerzhaveyushchie/flanets-shtampovanniy-din2642/"
FOLDER = "Equipment/Piping/3D/Элементы трубопроводов/Фланцы/Штампованные/"
ROWS = [
    (25, "025х10_ст_20", None), (32, "032х16_ст_20", None), (40, "040х16_Ст_20", None),
    (50, "050х16_Ст20", 65), (65, "065х25_Ст_20", 81), (80, "080х16_Ст_20", None),
    (100, "100х16_Ст_20", 121), (125, "125х16_Ст_20", 145), (150, None, 173),
]
NECK_AND_LIP = {25:(33.7,68), 32:(42.4,78), 40:(48.3,88), 50:(60.3,102), 65:(76.1,122),
                80:(88.9,138), 100:(114.3,158), 125:(139.7,188), 150:(168.3,212)}
X_AXIS = gp_Ax1(gp_Pnt(), gp_Dir(1, 0, 0))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def single(shape):
    body, = stamp.shapes(shape, stamp.TopAbs_SOLID)
    return body


def cut_hole(solid, y, z, diameter, length):
    axis = gp_Ax2(gp_Pnt(-1, y, z), gp_Dir(1, 0, 0), gp_Dir(0, 1, 0))
    tool = BRepPrimAPI_MakeCylinder(axis, diameter / 2, length + 2).Shape()
    cut = BRepAlgoAPI_Cut(solid, tool)
    cut.SimplifyResult()
    return single(cut.Shape())


def dn150_blank():
    # Compatible pressed St20/Zn execution. Two bearing lands, bore, sheet gauge
    # and drilling follow the Neuer table. The bend transitions are layout geometry.
    wire = BRepBuilderAPI_MakePolygon()
    for x, r in [(0,80), (0,96), (22,105), (22,137), (4,137.5), (4,142.5),
                 (22,142.5), (27,138), (27,102), (5,93), (5,80)]:
        wire.Add(gp_Pnt(x, r, 0))
    wire.Close()
    solid = single(BRepPrimAPI_MakeRevol(BRepBuilderAPI_MakeFace(wire.Wire()).Face(), X_AXIS).Shape())
    for i in range(8):
        angle = 2 * math.pi * i / 8
        solid = cut_hole(solid, 120 * math.cos(angle), 120 * math.sin(angle), 21.5, 27)
    return solid


def native_solid(path, dn):
    reader = stamp.STEPControl_Reader()
    assert int(reader.ReadFile(str(path))) == 1
    reader.SetSystemLengthUnit(1)
    assert reader.TransferRoots()
    solid = single(reader.OneShape())
    if dn in (25, 32):
        pose = gp_Trsf()
        pose.SetRotation(gp_Ax1(gp_Pnt(), gp_Dir(0, 1, 0)), math.pi if dn == 25 else -math.pi / 2)
        if dn == 32:
            pose.SetTranslationPart(gp_Vec(6.5, 0, 0))
        solid = single(BRepBuilderAPI_Transform(solid, pose, True).Shape())
    return solid


def build(dn, file_code, target, row, pump_side, exports, library):
    entry = "DN" + str(dn) + ("-4" if pump_side else "")
    name = f"Фланец свободный штампованный оцинкованный Ст20 DN{dn} PN16"
    notes = []
    if file_code:
        suffix = " ТУ_3742_LD" if dn == 32 else ""
        filename = f"Фланец_1_{file_code}_штампованный{suffix}.SLDPRT"
        source = FOLDER + filename
        original_hash = sha(library / source)
        solid = native_solid(exports / (entry + ".step"), dn)
        notes.append(f"Компоновочная геометрия из библиотеки: {filename}. Материал и PN изделия — по листу «Фланцы».")
        if dn == 25:
            notes.append("Для компоновки применён профиль Ст20 DN25 с маркировкой PN10 и сверловкой 4 отверстия на Ø85.")
        if dn == 65:
            notes.append("Наименование 1С в CAD относится к ПФСОР DN65 PN16 с отверстием Ø81.")
    else:
        solid = dn150_blank()
        source, original_hash = SERIES, None
        notes.append(f"Проектное исполнение DN150 по таблице оцинкованных фланцев Neuer: D285, высота 27 мм, лист 5 мм, 8×Ø21,5 на Ø240. Профиль гиба упрощён. {SERIES}")
    _, raw, _ = stamp.measure_solid(solid)
    if target:
        assert target > raw["innerMm"]
        solid = cut_hole(solid, 0, 0, target, raw["lengthMm"])
    _, dims, angle = stamp.measure_solid(solid)
    assert dims["innerMm"] == (target or raw["innerMm"])
    neck, lip = NECK_AND_LIP[dn]
    assert neck < dims["innerMm"] < lip
    pcd = {25:85,32:100,40:110,50:125,65:145,80:160,100:180,125:210,150:240}[dn]
    assert dims["boltCircleMm"] == pcd and dims["boltHoles"] == (4 if dn <= 50 or pump_side else 8)
    spin = gp_Trsf()
    spin.SetRotation(X_AXIS, angle)
    solid = single(BRepBuilderAPI_Transform(solid, spin, True).Shape())
    filename = "pfsor-" + entry.lower() + ".step"
    cad_path = ROOT / "data/galvanized-flange-models" / filename
    cad_path.parent.mkdir(exist_ok=True)
    writer = STEPControl_Writer()
    assert int(writer.Transfer(solid, STEPControl_AsIs)) == 1 and int(writer.Write(str(cad_path))) == 1
    # OCCT writes the translation date to the STEP header. Keep asset IDs stable.
    cad_path.write_bytes(re.sub(rb"'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d'", b"'2026-11-27T00:00:00'", cad_path.read_bytes(), count=1))
    _, measured, clock = stamp.measure(cad_path)
    assert measured == dims and abs(clock) < 1e-5
    digest = sha(cad_path)
    mesh_path = ROOT / "public/model-assets" / f"stamped-{digest}.stl"
    mesher = stamp.BRepMesh_IncrementalMesh(solid, .13, False, .19, False)
    assert mesher.IsDone()
    stl = stamp.StlAPI_Writer()
    stl.ASCIIMode = False
    assert stl.Write(solid, str(mesh_path))
    if pump_side:
        name += " · 4 отверстия"
    return dict(id=f"фланцы-004-r{row:04}" + (":4-hole" if pump_side else ""), dn=dn, pumpSide=pump_side,
        name=name, stockBoreMm=raw["innerMm"], dimensions=dims, basis=" ".join(notes),
        originalSource=source, originalHash=original_hash, source="galvanized-flange-models/" + filename,
        sourceHash=digest, meshUrl="/model-assets/" + mesh_path.name, meshHash=sha(mesh_path),
        placement=[1,0,0,0,1,0,0,0,1,0,0,0,1,0,0,0])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--exports", type=Path, required=True)
    parser.add_argument("--library-root", type=Path, required=True)
    args = parser.parse_args()
    rows = [build(dn, code, target, row, False, args.exports, args.library_root)
            for row, (dn, code, target) in enumerate(ROWS, 75)]
    rows.append(build(65, "065х16_Ст_20", 81, 79, True, args.exports, args.library_root))
    workbook_hash = sha(args.library_root / "Equipment/Калькулятор по ОБВЯЗКЕ.xlsm")
    output = dict(sourceSha256=workbook_hash, parts=rows)
    (ROOT / "data/galvanized-insert-flanges.json").write_text(json.dumps(output, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
