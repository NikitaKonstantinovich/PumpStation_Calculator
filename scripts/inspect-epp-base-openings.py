"""Verify drawing-aligned EPP bores on planar STEP trims, including B-spline faces."""

from concurrent.futures import ProcessPoolExecutor
from hashlib import sha256
import json
from math import cos, pi, sin
from pathlib import Path
import sys


def verify(task):
    from OCP.IFSelect import IFSelect_RetDone
    from OCP.IntCurvesFace import IntCurvesFace_ShapeIntersector
    from OCP.STEPControl import STEPControl_Reader
    from OCP.gp import gp_Dir, gp_Lin, gp_Pnt

    try:
        path = Path(task['path'])
        if sha256(path.read_bytes()).hexdigest() != task['id']:
            raise ValueError('STEP digest changed')
        reader = STEPControl_Reader()
        if reader.ReadFile(str(path)) != IFSelect_RetDone or not reader.TransferRoots():
            raise ValueError('STEP transfer failed')
        shape = reader.OneShape()
        floor, height, radius = task['floor'], task['clamp'], task['diameter']/2
        intersector = IntCurvesFace_ShapeIntersector()
        intersector.Load(shape, 1e-5)

        def ray(x, y):
            line = gp_Lin(gp_Pnt(x, y, floor), gp_Dir(0, 0, 1))
            intersector.Perform(line, -.2, height+.2)
            if not intersector.IsDone():
                raise ValueError('B-rep intersection failed')
            return [intersector.WParameter(i) for i in range(1, intersector.NbPnt()+1)]

        # Verify the exact drawing circle with points bracketing its edge. Each
        # outer ray must also intersect the coplanar seat and the support face.
        for x, y in task['centers']:
            if ray(x, y):
                return dict(id=task['id'], status='through_passage_not_confirmed')
            for step in range(8):
                angle = step*pi/4
                dx, dy = cos(angle), sin(angle)
                if ray(x+(radius-.2)*dx, y+(radius-.2)*dy):
                    return dict(id=task['id'], status='bore_size_does_not_match_drawing')
                seat = ray(x+(radius+.2)*dx, y+(radius+.2)*dy)
                if not any(abs(z) < .15 for z in seat) or not any(abs(z-height) < .15 for z in seat):
                    return dict(id=task['id'], status='bearing_seat_does_not_match_drawing')
        holes = [dict(center=[x, y, floor], diameterMm=2*radius, footThicknessMm=height, bearingOffsetMm=0)
                 for x, y in task['centers']]
        return dict(id=task['id'], status='verified_openings', holes=holes)
    except Exception as exc:
        return dict(id=task['id'], status='error', error=str(exc))


if __name__ == '__main__':
    tasks = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
    with ProcessPoolExecutor(max_workers=6) as pool, Path(sys.argv[2]).open('w', encoding='utf-8') as output:
        for result in pool.map(verify, tasks):
            output.write(json.dumps(result) + '\n')
            output.flush()
