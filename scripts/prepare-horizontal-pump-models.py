"""Prepare drawing-reference STEP and browser meshes for EDH and VCM."""
import hashlib
import json
import re
from pathlib import Path

from OCP.Bnd import Bnd_Box
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCP.IFSelect import IFSelect_RetDone
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Reader, STEPControl_Writer
from OCP.StlAPI import StlAPI_Writer
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt

APP = Path(__file__).resolve().parents[1]
SNAPSHOT = Path('outputs/horizontal-multistage-geometry-2026-11-18/source-snapshot.json')
AUDIT = Path('outputs/horizontal-pump-mounting-audit-2026-11-14/horizontal-pump-mounting-audit.json')
AXIAL = (1, 0, 0)
UP = (0, 0, 1)


def box(x, y, z, dx, dy, dz):
    return BRepPrimAPI_MakeBox(gp_Pnt(x, y, z), dx, dy, dz).Shape()


def cylinder(radius, length, point, axis):
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(*point), gp_Dir(*axis)), radius, length).Shape()


def boolean(operation, left, right):
    result = operation(left, right)
    if not result.IsDone() or result.Shape().IsNull():
        raise ValueError(operation.__name__)
    return result.Shape()


def fuse(left, right):
    return boolean(BRepAlgoAPI_Fuse, left, right)


def cut(left, right):
    return boolean(BRepAlgoAPI_Cut, left, right)


def drill(radius, x, y, floor, thickness):
    return cylinder(radius, thickness + 2, (x, y, floor - 1), UP)


def slot(radius, span, x, y, floor, thickness, axial):
    dx, dy = (span / 2, 0) if axial else (0, span / 2)
    middle = box(x - dx - (0 if axial else radius), y - dy - (radius if axial else 0), floor - 1,
                 span if axial else 2 * radius, 2 * radius if axial else span, thickness + 2)
    return fuse(fuse(middle, drill(radius, x - dx, y - dy, floor, thickness)),
                drill(radius, x + dx, y + dy, floor, thickness))


def shape_for(length, width, floor, top, outlet, base_width, foot, points, opening, bore_r):
    # The contour between the reference interfaces is schematic.
    # The plate holes and nozzle planes are positioned from the drawings.
    outlet_x, _, outlet_z = outlet
    front, rear = min(p[0] for p in points), max(p[0] for p in points)
    plate_margin = (base_width - 2 * max(abs(p[1]) for p in points)) / 2
    plate_start = front - plate_margin
    plate_end = rear + plate_margin
    base = box(plate_start, -base_width / 2, floor, plate_end - plate_start, base_width, foot)
    radius = min(-floor * .83, width * .42)
    body_radius = min(radius * .91, outlet_z - bore_r)
    junction = plate_start + (front - plate_start) * .4
    body = cylinder(body_radius, junction - 10, (14, 0, 0), AXIAL)
    for x, depth, r in ((10, 13, body_radius * .88), (junction - 7, 10, min(width / 2, -floor - .25, top - .25)),
                        (junction, 29, radius * .72), (junction + 26, length - junction - 40, radius),
                        (length - 17, 17, radius * .92)):
        body = fuse(body, cylinder(r, depth, (x, 0, 0), AXIAL))
    body = fuse(body, cylinder(bore_r + 6, 15, (0, 0, 0), AXIAL))
    body = fuse(body, cylinder(bore_r + 6, outlet_z - body_radius / 2, (outlet_x, 0, body_radius / 2), UP))
    body = cut(body, cylinder(bore_r, 10, (-1, 0, 0), AXIAL))
    body = cut(body, cylinder(bore_r, 10, (outlet_x, 0, outlet_z - 9), UP))
    terminal_x = max(junction + 32, (junction + length) / 2)
    terminal_l = min((length - terminal_x) * .7, width * .55)
    body = fuse(body, box(terminal_x, -width * .26, radius * .78, terminal_l, width * .52, top - radius * .78 - 4))
    body = fuse(body, box(terminal_x - 3, -width * .29, top - 5, terminal_l + 6, width * .58, 5))
    support_x = max(front + 13, junction + 25)
    support_l = rear - support_x - 14
    body = fuse(body, box(support_x, -base_width * .24, floor + foot - 1, support_l, base_width * .48, -radius * .65 - floor - foot + 1))
    body = fuse(body, base)
    # Mild ribs describe the motor without claiming details of the casting.
    for side in (-1, 1):
        for fraction in (-.44, -.22, 0, .22, .44):
            z = radius * fraction
            y = side * (radius ** 2 - z ** 2) ** .5
            body = fuse(body, box(junction + 34, min(y - side * 3, y + side * 4),
                                  z - 1.25, length - junction - 59, 7, 2.5))
    for x, y, _ in points:
        opening_shape = drill(opening / 2, x, y, floor, foot) if isinstance(opening, (int, float)) else slot(
            min(opening) / 2, max(opening) - min(opening), x, y, floor, foot, x > front)
        body = cut(body, opening_shape)
    return body


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def export(shape, destination, mesh_dir, expected):
    if not BRepCheck_Analyzer(shape).IsValid():
        raise ValueError(f'Invalid shape: {destination.name}')
    writer = STEPControl_Writer()
    if writer.Transfer(shape, STEPControl_AsIs) != IFSelect_RetDone or writer.Write(str(destination)) != IFSelect_RetDone:
        raise ValueError(f'Could not write {destination.name}')
    # Omit the clock from content-addressed assets so repeated builds are stable.
    data = destination.read_bytes()
    destination.write_bytes(re.sub(rb"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d", b'2026-11-19T00:00:00', data, count=1))
    reader = STEPControl_Reader()
    if reader.ReadFile(str(destination)) != IFSelect_RetDone or not reader.TransferRoots():
        raise ValueError(f'Could not reopen {destination.name}')
    solid = reader.OneShape()
    bounds = Bnd_Box()
    BRepBndLib.AddOptimal_s(solid, bounds, False, False)
    actual = (*bounds.CornerMin().Coord(), *bounds.CornerMax().Coord())
    if not BRepCheck_Analyzer(solid).IsValid() or any(abs(actual[i] - expected[i]) > .01 for i in (0, 2, 3, 5)):
        raise ValueError(f'Incorrect extents: {destination.name} {actual} vs {expected}')
    step_hash = digest(destination)
    mesh = mesh_dir / f'model-{step_hash}-v1.stl'
    BRepMesh_IncrementalMesh(solid, .28, False, .35, False)
    stl = StlAPI_Writer()
    stl.ASCIIMode = False
    if not stl.Write(solid, str(mesh)):
        raise ValueError(f'Could not write {mesh.name}')
    return step_hash, mesh, [round(n, 4) for n in actual]


def main():
    root = next(parent for parent in APP.parents if (parent / SNAPSHOT).is_file())
    snapshot = {r['pump']['id']: r['pump'] for r in read(root / SNAPSHOT)['rows']}
    audit = {r['variantId']: next(e for e in r['evidence'] if e['mounting'])
             for r in read(root / AUDIT)['rows'] if r['series'] in ('EDH', 'VCM')}
    mesh_dir = APP / 'public/model-assets'
    mesh_dir.mkdir(parents=True, exist_ok=True)
    models = {}
    for series in ('EDH', 'VCM'):
        drawing = read(APP / f'data/horizontal-pump-{series.lower()}-drawings.json')
        folder = root / f'Equipment/Pumps/PreparedForAssembly/drawing-reference/{series}'
        folder.mkdir(parents=True, exist_ok=True)
        for row in read(APP / 'data/horizontal-pump-installation-reviewed.json')['rows']:
            if row['series'] != series:
                continue
            id_ = row['variantId']
            pump, geometry = snapshot[id_], drawing['variants'][id_]
            _, _, floor, length, _, top = geometry['boundsMm']
            top = top if top is not None else floor + geometry['catalogueMotorHeightMm']
            outlet = geometry['outletMm']
            top = max(top, outlet[2])
            mounting = row['mounting']
            pattern = row['holePattern']
            points = [[h['y'] + mounting['datumFromInletMm'], h['x'], floor] for h in mounting['holes']]
            pitch = pattern['transverseMm']
            base_width = (230 if pitch > 150 else 130) if series == 'EDH' else mounting['bounds']['maxX'] * 2
            width = audit[id_]['envelopeMm'][1] or base_width
            # The plate thickness is estimated from the scale of the drawing.
            foot = mounting['clampHeightMm']
            thread = pump['inlet']['thread_designation']
            bore_radii = {'1':13.2, '1 1/4':16.6, '1 1/2':19.0, '2':23.8}
            bore_r = bore_radii[thread.strip('G" ').replace('  ', ' ')]
            step = folder / f"{row['article']}-layout-v1.step"
            shape = shape_for(length, width, floor, top, outlet, base_width, foot, points, pattern['openingMm'], bore_r)
            source_hash, mesh, bounds = export(shape, step, mesh_dir, (0, -width / 2, floor, length, width / 2, top))
            src = f"{drawing['source']['url']}#page={geometry['page']}"
            warnings = ['Компоновочная 3D-модель по заводскому чертежу. Контуры двигателя, корпуса и опор упрощены.',
                        'Координаты крепления и патрубков требуют проверки перед монтажом.']
            warnings.append('Толщина опорной пластины оценена по масштабу чертежа.')
            models[id_] = dict(manufacturer=row['manufacturer'], series=series, model=pump['model'], article=row['article'],
                execution=row['designation'], powerKw=pump['power'], frequencyHz=pump.get('frequencyHz'), scope='drawing_reference',
                profile=dict(pumpId=id_, key=f'pump:{id_}', source=step.relative_to(root).as_posix(),
                    sourceHash=source_hash, units='mm', meshUrl=f'/model-assets/{mesh.name}', meshHash=digest(mesh),
                    bounds=bounds, mapping='horizontal_drawing_reference', warnings=warnings, ports=[
                        dict(id='inlet', point=[0, 0, 0], axis=[-1, 0, 0], source=src, provisional=True),
                        dict(id='outlet', point=outlet, axis=[0, 0, 1], source=src, provisional=True)]),
                fastenerPreview=dict(boltDiameterMm=mounting['boltDiameterMm'], clampHeightMm=foot, pointsMm=points))
    (APP / 'data/horizontal-pump-drawing-models.json').write_text(
        json.dumps({'version': 1, 'models': models}, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'{len(models)} STEP и STL для EDH и VCM')


if __name__ == '__main__':
    main()
