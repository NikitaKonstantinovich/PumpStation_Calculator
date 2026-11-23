"""Bind the user's 37 reconstructed MBL STEP files and their measured foot grids.

This verifies placement geometry, not factory fastening or structural approval.
The original catalogue dimensions and older saved snapshots remain unchanged.
"""
from hashlib import sha256
import json
from pathlib import Path

from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepClass3d import BRepClass3d_SolidClassifier
from OCP.Bnd import Bnd_Box
from OCP.GeomAbs import GeomAbs_Cylinder
from OCP.STEPControl import STEPControl_Reader
from OCP.TopAbs import TopAbs_FACE, TopAbs_SOLID, TopAbs_IN, TopAbs_ON
from OCP.TopExp import TopExp_Explorer
from OCP.TopoDS import TopoDS
from OCP.gp import gp_Pnt

APP = Path(__file__).resolve().parents[1]
ROOT = APP.parents[2]
STATE = ROOT / 'work/onis-mbl-integration-2026-11-17'


def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def explore(shape, kind):
    it = TopExp_Explorer(shape, kind)
    while it.More():
        yield it.Current()
        it.Next()


def bbox(shape):
    box = Bnd_Box()
    BRepBndLib.AddOptimal_s(shape, box, False, False)
    lo, hi = box.CornerMin(), box.CornerMax()
    return [lo.X(), lo.Y(), lo.Z(), hi.X(), hi.Y(), hi.Z()]


def measure(row):
    source = ROOT / row['source']
    assert digest(source) == row['sourceHash']
    assert digest(ROOT / row['dwgSource']) == row['dwgSha256']
    mesh = ROOT / 'frontend/public/model-assets' / Path(row['meshUrl']).name
    assert digest(mesh) == row['meshHash']
    reader = STEPControl_Reader()
    assert int(reader.ReadFile(str(source))) == 1 and reader.TransferRoots()
    shape = reader.OneShape()
    solids = [TopoDS.Solid(s) for s in explore(shape, TopAbs_SOLID)]
    assert len(solids) == 62
    bounds = bbox(shape)
    assert all(abs(a-b) < .001 for a, b in zip(bounds, row['bounds']))
    p, d = row['parameters'], row['parameters']['dimensions']
    floor = -d['H1']
    cylinders = []
    for f in explore(shape, TopAbs_FACE):
        surf = BRepAdaptor_Surface(TopoDS.Face(f))
        if surf.GetType() != GeomAbs_Cylinder:
            continue
        cyl = surf.Cylinder()
        if abs(cyl.Axis().Direction().Z()) < .99999:
            continue
        b = bbox(f)
        if abs(b[2]-floor) < .001 and abs(b[5]-floor-12) < .001:
            cylinders.append((cyl.Location().X(), cyl.Location().Y(), 2*cyl.Radius()))
    assert len(cylinders) == 4, (row['model'], cylinders)
    points = []
    for x in p['footX']:
        for y in [-d['E']/2, d['E']/2]:
            matches = [c for c in cylinders if abs(c[0]-x-3) < .001 and abs(c[1]-y) < .001 and abs(c[2]-d['S']) < .001]
            assert len(matches) == 1
            cx, cy, diameter = matches[0]
            for z in [floor+.5, floor+6, floor+11.5]:
                occupied = lambda a,b: any(BRepClass3d_SolidClassifier(s, gp_Pnt(a,b,z), 1e-6).State() in (TopAbs_IN, TopAbs_ON) for s in solids)
                assert not occupied(cx, cy), (row['model'], 'blocked foot bore')
                assert occupied(cx+diameter/2+1, cy), (row['model'], 'missing foot material')
            points.append([round(cx, 5), round(cy, 5), floor])
    points.sort(key=lambda v: (v[1], v[0]))
    return [round(n, 5) for n in bounds], points, d['S']


def main():
    report = load(ROOT / 'frontend/data/onis-mbl-step-import.json')
    snapshot = load(STATE / 'catalog-before.json')
    identities = load(APP / 'data/pump-mountings-reviewed.json')['rows']
    result = {'version':'onis-mbl-dwg-mounts-2026-11-17-v1', 'rows':[], 'models':{}}
    for row in report['models']:
        candidates = [r for r in snapshot['items'] if r['pump']['manufacturer'] == 'ONIS' and r['pump']['series'] == 'MBL' and r['pump']['model'] == row['model']]
        assert len(candidates) == 1, row['model']
        item = candidates[0]
        pump, variant = item['pump'], item['variantId']
        identity, = [r for r in identities if r['variantId'] == variant]
        assert identity['designation'] == pump['execution'] == row['model']
        assert identity['article'] == pump['article']
        assert identity['modelId'] == item['modelId']
        assert identity['motor']['power_kw'] == pump['power'] == float(row['model'].split('-')[-1].split('/')[0])
        assert identity['motor']['frequency_hz'] == pump['frequencyHz'] == 50
        bounds, points, diameter = measure(row)
        anchor = [(bounds[0]+bounds[3])/2, 0, bounds[2]]
        source = f"{row['model']}: монтажная сетка по восстановленному STEP v2 и DWG пользователя. {row['dwgSource']}"
        note = 'Сетка совпадает с четырьмя отверстиями в лапах 3D-модели. Задняя опора двигателя без крепёжных отверстий. Заводское исполнение креплений и длина болтов не подтверждены.'
        mounting = dict(verified=True, scope='catalogue_layout', source=source, note=note,
            bounds=dict(minX=bounds[1],maxX=bounds[4],minY=bounds[0]-anchor[0],maxY=bounds[3]-anchor[0]),
            holes=[dict(x=y,y=round(x-anchor[0],5),diameterMm=diameter) for x,y,z in points],
            cad=dict(sourceHash=row['sourceHash'],anchorMm=anchor,boundsMm=bounds,pointsMm=points),
            footThicknessMm=None,clampHeightMm=None,boltDiameterMm=None)
        result['rows'].append({**{k:identity[k] for k in ('variantId','modelId','manufacturer','series','designation','article','motor')},
            'legacyPumpId':row['pumpId'],
            'evidence':dict(kind='reconstructed_step_mount',path=row['source'],sha256=row['sourceHash'],scope='drawing_reconstructed_layout',
                drawing=row['dwgSource'],drawingSha256=row['dwgSha256'],modelFootThicknessMm=12,
                validation='Four analytic through bores; free axis and adjacent foot material at three depths; source and mesh SHA-256 checked'),
            'mounting':mounting})
        fields=['source','sourceHash','units','bounds','ports','mapping','warnings','meshUrl','meshHash','drilling','stepStructure']
        profile={k:row[k] for k in fields}
        profile.update(pumpId=variant,key='pump:'+variant)
        result['models'][variant]=dict(manufacturer='ONIS',series='MBL',model=pump['model'],article=pump['article'],execution=pump['execution'],
            powerKw=pump['power'],frequencyHz=pump['frequencyHz'],scope='drawing_reference',profile=profile)
        print('VERIFIED',pump['article'],row['model'],flush=True)
    assert len(result['rows']) == len(result['models']) == 37
    output = APP / 'data/onis-mbl-dwg-mounts.json'
    output.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print('WROTE',output,flush=True)


if __name__ == '__main__':
    main()
