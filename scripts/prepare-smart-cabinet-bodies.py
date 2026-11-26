"""Place the two IEK TITAN 5 enclosures on their measured rear mounting datum."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepBuilderAPI import BRepBuilderAPI_Transform
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.Bnd import Bnd_Box
from OCP.GeomAbs import GeomAbs_Cylinder
from OCP.gp import gp_Trsf, gp_Vec
from OCP.IFSelect import IFSelect_RetDone
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Reader, STEPControl_Writer
from OCP.StlAPI import StlAPI_Writer
from OCP.TopAbs import TopAbs_FACE
from OCP.TopExp import TopExp_Explorer
from OCP.TopoDS import TopoDS

FRONTEND = Path(__file__).resolve().parents[1]
SOURCES = {
    400: "54a27701b5eaaab6658ef034a02c3e2db261e038095fedb70bec352d09c854e7",
    500: "05ae66921309364553f90e5d88269fdebf244fd20a306934d9760a74e960f92a",
}
DRAWING = "https://cdn-01.iek.ru/media/original/2f5b8a7622c3db843c4944756e94d3692373f6dad9188f6bd52fc0f8fcfb7396.pdf"


def bounds(shape):
    box = Bnd_Box()
    BRepBndLib.AddOptimal_s(shape, box, False, False)
    return [round(getattr(p, axis)(), 6) for p in (box.CornerMin(), box.CornerMax()) for axis in ("X", "Y", "Z")]


def publish_file(target, content):
    target.parent.mkdir(parents=True, exist_ok=True)
    if not target.exists():
        with target.open("xb") as output:
            output.write(content)
    elif target.read_bytes() != content:
        raise ValueError(f"Immutable CAD asset differs: {target}")


def prepare(size, original, installation, temporary):
    digest = SOURCES[size]
    if sha256(original.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Unexpected IEK STEP for {size}")
    reader = STEPControl_Reader()
    if reader.ReadFile(str(original)) != IFSelect_RetDone or not reader.TransferRoots():
        raise ValueError("Cannot read IEK STEP")
    shape = reader.OneShape()
    lowest_z = bounds(shape)[2]
    # Rear fixing bores (not the internal mounting-panel studs) are Ø8 through
    # 1 mm sheet. The 500 enclosure's rear sheet is recessed by 0.4 mm.
    holes = set()
    faces = TopExp_Explorer(shape, TopAbs_FACE)
    while faces.More():
        face = TopoDS.Face(faces.Current())
        surface = BRepAdaptor_Surface(face)
        if surface.GetType() == GeomAbs_Cylinder:
            cylinder = surface.Cylinder()
            if abs(cylinder.Radius() - 4) < 1e-5 and abs(cylinder.Axis().Direction().Z()) > 0.99999:
                box = bounds(face)
                if box[2] - lowest_z < 0.5 and abs(box[5] - box[2] - 1) < 1e-5:
                    p = cylinder.Axis().Location()
                    holes.add((round(p.X(), 6), round(p.Y(), 6), box[2]))
        faces.Next()
    xs, ys, zs = (sorted(set(p[i] for p in holes)) for i in range(3))
    pitch = size - 65  # H1 and B1 in the manufacturer's rear-view drawing, sheet 2.
    if len(holes) != 4 or len(xs) != 2 or len(ys) != 2 or len(zs) != 1 or any(abs(a[1]-a[0]-pitch)>1e-5 for a in (xs,ys)):
        raise ValueError("Rear fixing grid does not match the IEK drawing")
    transform = gp_Trsf()
    transform.SetTranslation(gp_Vec(-sum(xs)/2, -sum(ys)/2, -zs[0]))
    mounted = BRepBuilderAPI_Transform(shape, transform, False).Shape()
    article = f"TI5-10-N-0{size//10}-0{size//10}-020-66"
    relative = Path("Equipment/Electrical/3D/IEK-TITAN5-SMART") / (article + ".step")
    step = temporary / (article + ".step")
    writer = STEPControl_Writer()
    if writer.Transfer(mounted, STEPControl_AsIs) != IFSelect_RetDone or writer.Write(str(step)) != IFSelect_RetDone:
        raise ValueError("Cannot export mounted enclosure")
    # The translator puts its run time and a process sequence number in output.
    content = re.sub(rb"'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d'", b"'2000-01-01T00:00:00'", step.read_bytes(), count=1)
    content = re.sub(rb"Open CASCADE STEP translator [\d.]+ \d+(?=')", article.encode("ascii"), content)
    publish_file(installation / relative, content)
    source_hash = sha256(content).hexdigest()
    mesh_name = f"model-{source_hash}-v1.stl"
    mesh = temporary / mesh_name
    BRepMesh_IncrementalMesh(mounted, .15, False, .16, False)
    stl = StlAPI_Writer()
    stl.ASCIIMode = False
    if not stl.Write(mounted, str(mesh)):
        raise ValueError("Cannot tessellate mounted enclosure")
    mesh_bytes = mesh.read_bytes()
    publish_file(FRONTEND / "public/model-assets" / mesh_name, mesh_bytes)
    return dict(widthMm=size, heightMm=size, depthMm=200, mountingStackMm=1,
                mountingPoints=[[x, y, 0] for x in (-pitch/2, pitch/2) for y in (-pitch/2, pitch/2)],
                manufacturerArticle=article, originalSourceHash=digest, drawingUrl=DRAWING,
                source=relative.as_posix(), sourceHash=source_hash, meshUrl="/model-assets/"+mesh_name,
                meshHash=sha256(mesh_bytes).hexdigest(), bounds=bounds(mounted))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("installation", type=Path)
    parser.add_argument("step400", type=Path)
    parser.add_argument("step500", type=Path)
    args = parser.parse_args()
    with TemporaryDirectory() as directory:
        assets = {size: prepare(size, source, args.installation, Path(directory))
                  for size, source in [(400, args.step400), (500, args.step500)]}
    (FRONTEND / "data/smart-cabinet-bodies.json").write_text(
        json.dumps({"version": 1, "cabinets": assets}, indent=2) + "\n", encoding="utf-8")
