"""Measure opposed mating faces in normalized CNP TD and Aquastrong EPP STEP.

An outward normal is a geometric measurement. Hydraulic roles and PN require
separate manufacturer evidence. The result is bound to the exact STEP digest.
"""

import argparse
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor, as_completed
from hashlib import sha256
import json
from math import atan2, dist, hypot, pi
from pathlib import Path


def inspect(task):
    from OCP.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
    from OCP.BRepBndLib import BRepBndLib
    from OCP.Bnd import Bnd_Box
    from OCP.GeomAbs import GeomAbs_Circle, GeomAbs_Plane
    from OCP.IFSelect import IFSelect_RetDone
    from OCP.STEPControl import STEPControl_Reader
    from OCP.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_REVERSED
    from OCP.TopExp import TopExp_Explorer
    from OCP.TopoDS import TopoDS

    path = Path(task['path'])
    if sha256(path.read_bytes()).hexdigest() != task['id']:
        raise ValueError('STEP digest differs from the catalogue binding')
    reader = STEPControl_Reader()
    if reader.ReadFile(str(path)) != IFSelect_RetDone or not reader.TransferRoots():
        raise ValueError('STEP transfer failed')
    as_face = getattr(TopoDS, 'Face_s', None) or TopoDS.Face
    as_edge = getattr(TopoDS, 'Edge_s', None) or TopoDS.Edge

    def explore(shape, kind):
        iterator = TopExp_Explorer(shape, kind)
        while iterator.More():
            yield iterator.Current()
            iterator.Next()

    def drilling(circles, center):
        rings = defaultdict(set)
        for y, z, radius in circles:
            radial = hypot(y - center[0], z - center[1])
            if radial > 20 and 4 <= radius <= 25:
                rings[round(radial, 2), radius].add((y, z))
        choices = []
        for (radial, radius), holes in rings.items():
            if len(holes) not in (4, 8, 12, 16, 20, 24):
                continue
            angles = sorted(atan2(z-center[1], y-center[0]) for y, z in holes)
            gaps = [b-a for a, b in zip(angles, angles[1:] + [angles[0] + 2*pi])]
            if max(abs(gap - 2*pi/len(holes)) for gap in gaps) < 0.003:
                choices.append((len(holes), radial, radius))
        if len(choices) == 1:
            count, radial, radius = choices[0]
            return dict(boltCircleMm=round(2*radial, 2), boltHoles=count, boltHoleMm=round(2*radius, 3))
        return {}

    faces = []
    for item in explore(reader.OneShape(), TopAbs_FACE):
        face = as_face(item)
        surface = BRepAdaptor_Surface(face, True)
        plane = surface.Plane() if surface.GetType() == GeomAbs_Plane else None
        if plane and abs(plane.Axis().Direction().X()) < 0.999999:
            continue
        arcs = defaultdict(float)
        for edge in explore(face, TopAbs_EDGE):
            curve = BRepAdaptor_Curve(as_edge(edge))
            if curve.GetType() != GeomAbs_Circle:
                continue
            circle = curve.Circle()
            if abs(circle.Axis().Direction().X()) < 0.999999:
                continue
            center = circle.Location()
            key = tuple(round(v, 4) for v in (center.Y(), center.Z(), circle.Radius()))
            arcs[key] += abs(curve.LastParameter() - curve.FirstParameter())
        if len(arcs) < 2:
            continue
        if plane:
            x, nx = plane.Location().X(), plane.Axis().Direction().X()
        else:
            # The EPP exporter frequently represents a flat mating face as a
            # B-spline surface. Require the whole trimmed face to lie in X=const.
            box = Bnd_Box()
            BRepBndLib.AddOptimal_s(face, box, False, False)
            if box.IsVoid() or box.CornerMax().X() - box.CornerMin().X() > 0.001:
                continue
            x = (box.CornerMax().X() + box.CornerMin().X()) / 2
            from OCP.gp import gp_Pnt, gp_Vec
            p, du, dv = gp_Pnt(), gp_Vec(), gp_Vec()
            surface.D1((surface.FirstUParameter()+surface.LastUParameter())/2,
                       (surface.FirstVParameter()+surface.LastVParameter())/2, p, du, dv)
            normal = du.Crossed(dv)
            if normal.Magnitude() < 1e-10 or abs(normal.X()) / normal.Magnitude() < 0.999999:
                continue
            nx = normal.X()
        outward = (1 if nx > 0 else -1) * (-1 if face.Orientation() == TopAbs_REVERSED else 1)
        circles = [key for key, sweep in arcs.items() if abs(sweep - 2*pi) < 1e-3]
        centers = defaultdict(list)
        for y, z, radius in circles:
            centers[y, z].append(radius)
        for center, radii in centers.items():
            if len(radii) < 2:
                continue
            bore, outer = 2*min(radii), 2*max(radii)
            if not 0.65*task['dn'] <= bore <= 1.30*task['dn'] or outer-bore < 10:
                continue
            faces.append(dict(x=round(x, 4), center=center, outward=outward,
                              boreMm=round(bore, 3), outerMm=round(outer, 3), **drilling(circles, center)))

    pairs = [(a, b) for a in faces for b in faces if a['outward'] == -1 and b['outward'] == 1
             and abs(b['x'] - a['x'] - task['span']) <= 0.25 and dist(a['center'], b['center']) <= 0.15
             and abs(a['center'][1] - task['axisZ']) <= 0.75]
    # Coincident face splits are one geometric datum. Distinct plausible faces
    # are left for inspection instead of choosing by arbitrary traversal order.
    positions = {(a['x'], b['x'], a['center'], b['center']) for a, b in pairs}
    if len(positions) != 1:
        return dict(**task, status='unresolved_faces', pairCount=len(positions), candidates=faces)
    ports = []
    for side, face in zip(('a', 'b'), pairs[0]):
        circle = {
            tuple(candidate.get(k) for k in ('boltCircleMm', 'boltHoles', 'boltHoleMm'))
            for candidate in faces
            if candidate.get('boltHoles') and candidate['outward'] == face['outward']
            and dist(candidate['center'], face['center']) <= 0.15
            and -0.1 <= (face['x'] - candidate['x']) * face['outward'] <= 6
        }
        drill = dict(zip(('boltCircleMm', 'boltHoles', 'boltHoleMm'), next(iter(circle)))) if len(circle) == 1 else {}
        ports.append(dict(id=f'port-{side}', point=[face['x'], *face['center']], axis=[face['outward'], 0, 0],
                          up=[0, 0, 1], connection='flanged', plane='mating-face', dn=task['dn'],
                          boreMm=face['boreMm'], **drill, provisional=True))
    return dict(**task, status='measured_faces', ports=ports)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('tasks', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--workers', type=int, default=4)
    args = parser.parse_args()
    tasks = json.loads(args.tasks.read_text(encoding='utf-8'))
    with ProcessPoolExecutor(max_workers=args.workers) as pool, args.output.open('w', encoding='utf-8') as output:
        pending = {pool.submit(inspect, task): task for task in tasks}
        for result in as_completed(pending):
            try:
                row = result.result()
            except Exception as exc:
                row = dict(**pending[result], status='error', error=str(exc))
            output.write(json.dumps(row, ensure_ascii=False) + '\n')
            output.flush()


if __name__ == '__main__':
    main()
