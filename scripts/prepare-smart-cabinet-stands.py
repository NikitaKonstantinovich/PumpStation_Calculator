"""Tessellate the folded SMART stand pair from read-only STEP exports of its SolidWorks parts."""
import argparse
import hashlib
import json
from pathlib import Path
from OCP.Bnd import Bnd_Box
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.GeomAbs import GeomAbs_Cylinder, GeomAbs_Plane
from OCP.STEPControl import STEPControl_Reader
from OCP.StlAPI import StlAPI_Writer
from OCP.TopAbs import TopAbs_FACE
from OCP.TopExp import TopExp_Explorer
from OCP.TopoDS import TopoDS

ROOT = Path(__file__).resolve().parents[1]
PARTS = Path("Equipment/FabricatedParts/3D/Стойки под шкафы/Стойка под ШУ Smart")

def xyz(point):
    return tuple(round(point.Coord(i), 4) + 0 for i in (1, 2, 3))

def bounds(shape):
    box = Bnd_Box()
    BRepBndLib.AddOptimal_s(shape, box, False, False)
    return xyz(box.CornerMin()) + xyz(box.CornerMax())

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def prepare(root, step, side, russian, sign):
    source = PARTS / f"Стойка {russian} 1500х250 WDs.SLDPRT"
    source_hash = sha(root / source)
    reader = STEPControl_Reader()
    assert int(reader.ReadFile(str(step))) == 1 and reader.TransferRoots()
    shape = reader.OneShape()
    slots, cabinet, flats = {}, set(), set()
    faces = TopExp_Explorer(shape, TopAbs_FACE)
    while faces.More():
        face = (getattr(TopoDS, "Face_s", None) or TopoDS.Face)(faces.Current())
        faces.Next()
        bb = bounds(face)
        surface = BRepAdaptor_Surface(face)
        if surface.GetType() == GeomAbs_Plane and bb[0] == bb[3] == 0 and bb[4] - bb[1] > 1000:
            flats.add((bb[2], bb[5]))
        if surface.GetType() != GeomAbs_Cylinder: continue
        cylinder = surface.Cylinder()
        x, y, z = xyz(cylinder.Location())
        axis = xyz(cylinder.Axis().Direction())
        if abs(axis[1]) == 1 and abs(cylinder.Radius()-4.5) < 1e-5 and bb[1] == 0 and bb[4] == 3:
            slots.setdefault(x, set()).add(z)
        if abs(axis[0]) == 1 and abs(cylinder.Radius()-5.75) < 1e-5 and bb[0] == 0 and bb[3] == 3:
            cabinet.add((bb[0], y, z))
    assert sorted(slots) == [21.5,221.5] and len(flats) == 1
    assert all(sorted(ends)[1] - sorted(ends)[0] == 9 and len(ends) == 2 for ends in slots.values())
    foot = [(x,0,sum(ends)/2) for x,ends in sorted(slots.items())]
    assert [p[1] for p in sorted(cabinet)] == [921,1043.5,1479]
    assert all(p[2] == sign * 21 for p in cabinet) and all(p[2] == sign * 20 for p in foot)
    assert bounds(shape) == (0,0,min(0,sign*40),250,1500,max(0,sign*40))
    mesh = ROOT / "public/model-assets" / f"model-{source_hash}-v1.stl"
    assert BRepMesh_IncrementalMesh(shape,.15,False,.15,False).IsDone()
    writer = StlAPI_Writer()
    writer.ASCIIMode = False
    assert writer.Write(shape, str(mesh))
    drilling_source = PARTS / ("PSs2l.step" if side == "left" else "PSs2r.step")
    converted = step.read_bytes()
    try:
        with (root / drilling_source).open("xb") as handle:
            handle.write(converted)
    except FileExistsError:
        if (root / drilling_source).read_bytes() != converted:
            raise ValueError(f"Installed STEP differs: {drilling_source}")
    return dict(componentId=f"frame-hardware-stand-smart-{side}", source=source.as_posix(), sourceHash=source_hash,
                meshUrl="/model-assets/"+mesh.name, meshHash=sha(mesh), bounds=bounds(shape), heightMm=1500, sheetMm=3,
                mountingPoints=foot, mountingCenter=[(a+b)/2 for a,b in zip(*foot)], cabinetPoints=sorted(cabinet),
                cabinetFaceFlatZMm=flats.pop(), cabinetBoreMm=11.5,
                drillingSource=dict(source=drilling_source.as_posix(),sourceHash=hashlib.sha256(converted).hexdigest()))

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("equipment_root",type=Path)
    parser.add_argument("left_step",type=Path)
    parser.add_argument("right_step",type=Path)
    args = parser.parse_args()
    assets = {side:prepare(args.equipment_root,step,side,name,sign) for side,step,name,sign in
              [("left",args.left_step,"левая",-1),("right",args.right_step,"правая",1)]}
    (ROOT/"data/smart-cabinet-stand-models.json").write_text(json.dumps(dict(version=1,revision="smart-stand-wds-v1",assets=assets),
                                                           ensure_ascii=False,indent=2)+"\n",encoding="utf-8")

if __name__ == "__main__":
    main()

