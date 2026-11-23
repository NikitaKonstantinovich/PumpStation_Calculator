"""Combine drawing reviews and measured normalized STEP without assigning flow roles."""

import argparse
from collections import Counter
from functools import lru_cache
from hashlib import sha256
from itertools import product
import json
from pathlib import Path
from runpy import run_path


APP = Path(__file__).resolve().parents[1]
ROOT = APP.parents[2]
VERSION = 'inline-pump-assembly-2026-11-18-v1'
REVIEWS = APP / 'data/pump-fastener-dimension-reviews.json'

# Selector IDs read on their individual bottom views. Each row records a
# square pitch, bore and base outside width. Motor/volute outlines are separate.
EPP_BOTTOM_VIEWS = [
    (150, 14, 195, [*range(327, 343)]),
    (195, 18, 255, [*range(343, 359), *range(3139, 3150), 15353, 15354]),
    (290, 18, 380, [*range(359, 380), *range(3150, 3162), *range(3164, 3170)]),
    (330, 18, 410, [380, 381, 382, 3162, 3163, *range(3170, 3179), 15361]),
    (440, 24, 550, [*range(3179, 3184)]),
    (290, 19, 350, [15358, 15359, 15360]),
    (400, 19, 460, [15362, 15363]),
    (440, 28, 520, [15367, 15368]),
    (480, 28, 530, [*range(15369, 15374)]),
]


def read(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


@lru_cache(maxsize=None)
def digest(path):
    return sha256((ROOT / path).read_bytes()).hexdigest()


def read_measurements(path):
    return {row['id']: row for line in Path(path).read_text(encoding='utf-8').splitlines() if line
            and (row := json.loads(line))}


def drawing_record(pump, review, epp):
    if not review or review.get('mode') == 'cad_reference_only':
        return None
    ev = review['evidence']
    if pump['series'] == 'EPP':
        base = epp.get(ev.get('selectorId'))
        if not base or ev['scope'] != 'exact_drawing_base_height':
            return None
        pitch, diameter, width = base
        crosscheck = ev.get('verifiedBottomView')
        if crosscheck and (crosscheck['pitchMm'] != [pitch, pitch] or crosscheck['holeDiameterMm'] != diameter):
            raise ValueError(f'Conflicting bottom views for {pump["id"]}')
        return dict(ev, pitchMm=[pitch, pitch], holeDiameterMm=diameter, baseWidthMm=width,
                    faceToFaceMm=pump['dimensions']['flange_face_to_face'],
                    axisHeightMm=pump['dimensions']['flange_center_height'],
                    overallHeightMm=pump['dimensions']['overall_height'])
    if ev['scope'] == 'TD integral four-hole mounting base only':
        article = ev.get('articleDrawing')
        if ev.get('ownerDecision') and (not article or digest(article['path']) != article['sha256']):
            raise ValueError(f'Article drawing changed for {pump["id"]}')
        return ev


def installation_matches(facts, cad, flanges):
    if not facts or not cad or not flanges or flanges['status'] != 'measured_faces':
        return False
    # A previous owner decision confined these dimensions to the base hardware.
    # Its source cannot establish an exact CAD mounting datum.
    if facts.get('ownerDecision') or facts.get('stepDimensionalDifferences'):
        return False
    ports = flanges['ports']
    span = ports[1]['point'][0] - ports[0]['point'][0]
    axis_height = ports[0]['point'][2] - cad['floor']
    height = cad['bounds'][5] - cad['floor']
    expected = [facts.get(key) for key in ('faceToFaceMm', 'axisHeightMm', 'overallHeightMm')]
    return all(expected) and all(abs(actual - design) <= tolerance
                                 for actual, design, tolerance in zip((span, axis_height, height), expected, (.25, .25, 1)))


def attach_cad_anchor(facts, cad, flanges, model, diameter, clamp):
    if not installation_matches(facts, cad, flanges) or len(cad['holes']) != 4:
        return None
    if model['series'] == 'TD' and facts.get('stepCrosscheck', {}).get('sha256') != cad['id']:
        return None
    ports = flanges['ports']
    if any(abs(hole['diameterMm'] - diameter) > .05 or abs(hole['footThicknessMm'] - clamp) > .25
           or hole['bearingOffsetMm'] > .1 for hole in cad['holes']):
        return None
    points = sorted(hole['center'] for hole in cad['holes'])
    flow, row = [sorted({pt[axis] for pt in points}) for axis in (0, 1)]
    if len(flow) != 2 or len(row) != 2 or len({(x, y) for x, y, _ in points}) != 4:
        return None
    if any(abs((levels[1] - levels[0]) - design) > .05 for levels, design in zip((flow, row), facts['pitchMm'])):
        return None
    anchor = [sum(flow)/2, sum(row)/2, cad['floor']]
    if abs((ports[0]['point'][0] + ports[1]['point'][0])/2 - anchor[0]) > .1:
        return None
    if abs(ports[0]['point'][1] - anchor[1]) > .1:
        return None
    return dict(sourceHash=cad['id'], anchorMm=anchor, boundsMm=cad['bounds'], pointsMm=points)


def mounting(pump, facts, review, cad, flanges, entry, choose_bolt):
    if digest(facts['path']) != facts['sha256']:
        raise ValueError(f'Drawing changed for {pump["id"]}')
    span = facts['faceToFaceMm']
    py, px = facts['pitchMm']
    diameter = facts['holeDiameterMm']
    clamp = review['fasteners']['clampHeightMm']
    bolt = review['fasteners']['boltDiameterMm'] or choose_bolt(diameter)
    source = f'{pump["execution"]}: {Path(facts["path"]).name}'
    if facts.get('page'):
        source += f' · стр. {facts["page"]}'
    anchor = attach_cad_anchor(facts, cad, flanges, entry, diameter, clamp) if entry else None
    if anchor:
        f, r, z = anchor['anchorMm']
        b = anchor['boundsMm']
        coords = [(y-r, x-f) for x, y, _ in anchor['pointsMm']]
        bounds = dict(minX=b[1]-r, maxX=b[4]-r, minY=b[0]-f, maxY=b[3]-f)
    else:
        # Only the base drawing and flange span contribute here. The channel
        # planner has a separate check for the complete pump body envelope.
        half_width = facts.get('baseWidthMm', px + 2*diameter)/2
        half_length = max(span, py + 2*diameter)/2
        coords = list(product((-px/2, px/2), (-py/2, py/2)))
        bounds = dict(minX=-half_width, maxX=half_width, minY=-half_length, maxY=half_length)
    holes = [dict(id=f'p{i}', owner='pump', x=round(x, 4), y=round(y, 4), diameterMm=diameter)
             for i, (x, y) in enumerate(coords)]
    note = 'Четыре монтажных отверстия по размерному виду основания.'
    if not anchor:
        note += ' Сетка привязана к чертежу. Соответствие опорной плоскости STEP и полный габарит требуют сверки.'
    if facts.get('ownerDecision'):
        note += ' Согласованная применимость ограничена монтажным основанием.'
    return dict(verified=True, scope='catalogue_layout', source=source, holes=holes, bounds=bounds,
                gridMm=dict(transverse=px, alongFlow=py), footThicknessMm=clamp if anchor else None,
                boltDiameterMm=bolt, clampHeightMm=clamp, flangeFaceToFaceMm=span,
                boundsScope='source_step_envelope' if anchor else 'minimum_layout_from_base_and_flange_span',
                fastenerSource=source, note=note, **({'cad': anchor} if anchor else {}))


def run(baseline, mounting_measurements, flange_measurements):
    candidates = read(APP / 'data/prepared-pump-cad-models.json')['models']
    identities = {r['variantId']: r for r in read(APP / 'data/pump-mountings-reviewed.json')['rows']}
    reviews = {r['variantId']: r for r in read(REVIEWS)['rows']}
    clearance = run_path(str(APP / 'scripts/prepare-pump-fasteners.py'))
    epp_bottoms = {i: (p, d, w) for p, d, w, ids in EPP_BOTTOM_VIEWS for i in ids}
    assert len(epp_bottoms) == sum(len(ids) for *_, ids in EPP_BOTTOM_VIEWS) == 116
    rows, audit = [], []
    for line in baseline:
        p = line['pump']
        ident = p['id']
        if p['type'] != 'inline' or (p['manufacturer'], p['series']) not in {('CNP', 'TD'), ('Aquastrong', 'EPP')}:
            continue
        seed = identities[ident]
        row = {k: seed[k] for k in ('variantId', 'modelId', 'designation', 'article', 'manufacturer', 'series', 'motor')}
        assert (row['article'], row['modelId'], row['motor']['power_kw']) == (p.get('article'), line['modelId'], p['power'])
        entry = candidates.get(ident)
        review = reviews.get(ident)
        facts = drawing_record(p, review, epp_bottoms)
        cad = flanges = None
        if entry:
            profile = entry['profile']
            key, path = profile['sourceHash'], profile['source']
            assert digest(path) == key
            assert {k: entry[k] for k in ('model', 'article', 'execution', 'series', 'manufacturer')} == {k: p.get(k) for k in ('model', 'article', 'execution', 'series', 'manufacturer')}
            assert entry['powerKw'] == p['power'] and p['frequencyHz'] == 50
            cad = mounting_measurements[key]
            flanges = flange_measurements[key]
            assert cad['sha256'] == key and cad['path'] == flanges['path'] == path
            row['cad'] = dict(sourceHash=key, frequencyHz=p['frequencyHz'])
            if flanges['status'] == 'measured_faces':
                assert flanges['dn'] == p['inletDn'] == p['outletDn']
                row['cad']['ports'] = flanges['ports']
                dimensions = p.get('dimensions') or {}
                layout = facts
                if not layout and p['series'] == 'TD' and dimensions.get('dimensionSetId') and review is None:
                    layout = dict(faceToFaceMm=dimensions.get('flange_face_to_face'),
                                  axisHeightMm=dimensions.get('flange_center_height'),
                                  overallHeightMm=dimensions.get('overall_height'))
                if installation_matches(layout, cad, flanges):
                    row['cad']['layoutDimensions'] = [layout[k] for k in ('faceToFaceMm', 'axisHeightMm', 'overallHeightMm')]
        if facts:
            mount = mounting(p, facts, review, cad, flanges, entry, clearance['bolt'])
            row.update(mounting=mount, fasteners=dict(holeCount=4, holeDiameterMm=facts['holeDiameterMm'],
                                                     clampHeightMm=mount['clampHeightMm'], boltDiameterMm=mount['boltDiameterMm']),
                       evidence={k: facts[k] for k in ('kind', 'path', 'sha256', 'scope', 'page') if k in facts},
                       missing=[] if mount['boltDiameterMm'] else ['Не определён подходящий диаметр болта для зазора отверстия'])
        elif p['series'] == 'EPP' and ident.rsplit(':', 1)[-1] in ('325', '326'):
            row['mountingThreadReference'] = dict(count=2, thread='M12', pitchMm=80, source='Индивидуальный чертёж EPP, нижний вид')
        rows.append(row)
        audit.append(dict(id=ident, manufacturer=p['manufacturer'], series=p['series'], designation=p['execution'],
                          article=p['article'], selectable=p['selectable'], massKg=p['weightKg'],
                          massBasis=line['provenance'].get('mass', {}).get('basis', 'catalogue'),
                          drawingMount=bool(facts), cadMount=bool(row.get('mounting', {}).get('cad')),
                          boltDiameterMm=row.get('fasteners', {}).get('boltDiameterMm'),
                          cadSource=row.get('cad', {}).get('sourceHash'),
                          measuredPorts=len(row.get('cad', {}).get('ports', [])),
                          measuredDrilling=sum('boltHoles' in f for f in row.get('cad', {}).get('ports', [])),
                          layoutMatchesDrawing=bool(row.get('cad', {}).get('layoutDimensions')),
                          flangePN=p['inlet'].get('pn_nominal_bar'), flowRolesConfirmed=False,
                          mountingThreadReference=row.get('mountingThreadReference')))
    assert Counter(r['series'] for r in rows) == {'TD': 287, 'EPP': 124}
    assert Counter(r['series'] for r in rows if r.get('mounting')) == {'TD': 90, 'EPP': 116}
    return dict(version=VERSION, rows=rows), audit


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline', type=Path)
    parser.add_argument('mountings', type=Path)
    parser.add_argument('flanges', type=Path)
    parser.add_argument('manifest', type=Path)
    parser.add_argument('report', type=Path)
    args = parser.parse_args()
    data, report = run(read(args.baseline), read_measurements(args.mountings), read_measurements(args.flanges))
    args.manifest.write_text(json.dumps(data, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
