"""Build execution-bound installation additions from the catalogue and reviewed drawings."""
import hashlib
import json
import runpy
from pathlib import Path
from onis_mh_registry import write_registry

APP = Path(__file__).resolve().parents[1]
AUDIT_PATH = Path('outputs/horizontal-pump-mounting-audit-2026-11-14/horizontal-pump-mounting-audit.json')
ROOT = next((parent for parent in APP.parents if (parent / AUDIT_PATH).is_file()), None)
if ROOT is None:
    raise FileNotFoundError(AUDIT_PATH)
OUTPUT = ROOT / 'outputs/horizontal-multistage-geometry-2026-11-18'
AUDIT = ROOT / AUDIT_PATH
VERSION = 'horizontal-pump-installation-2026-12-05-v5'

# Individually dimensioned distances from the inlet face to the outlet axis.
ECHS_AXIAL = {
    'ECH2-20S':98.5, 'ECH2-30S':116.5, 'ECH2-40S':134.5, 'ECH2-50S':153.5, 'ECH2-60S':171.5,
    'ECH4-20S':108.5, 'ECH4-30S':136, 'ECH4-40S':163, 'ECH4-50S':190, 'ECH4-60S':217.5,
    'ECH10-10S':121, 'ECH10-20S':121, 'ECH10-30S':151.5, 'ECH10-40S':182, 'ECH10-50S':212,
}
# Individual EDH sheets dimension the base edge and the full base length.
# The sheets show the two rows centred in that length. The calculated offset
# is for layout only. EDH4-50 uses the common factory diagram and the
# EDH4-60 dimensional sheet with the same length, height and mounting pitch.
EDH_EDGE = {
    'EDH2-20':160, 'EDH2-30':160, 'EDH2-40':160, 'EDH2-50':160, 'EDH2-60':160,
    'EDH4-20':160, 'EDH4-30':160, 'EDH4-40':160, 'EDH4-50':160, 'EDH4-60':160,
    'EDH10-10':277, 'EDH10-20':277, 'EDH10-30':277, 'EDH10-40':285.5, 'EDH10-50':285.5,
    'EDH15-10':277, 'EDH15-20':285.5, 'EDH15-30':285.5,
    'EDH20-10':277, 'EDH20-20':285.5, 'EDH20-30':283,
}


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def source(data):
    path = ROOT / data['path']
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if data.get('sha256') and data['sha256'] != digest:
        raise ValueError(f'Изменился источник {path.name}')
    return {**data, 'sha256': digest}


def label(data):
    link = data.get('url') or Path(data['path']).name
    page = f', стр. {data["page"]}' if data.get('page') else ''
    return f'{link}{page} · SHA-256 {data["sha256"]}'


def symbols(pump):
    return {r['symbol']:r['valueMm'] for r in pump.get('dimensions', {}).get('sourceValues', [])}


def grid(row, pump, bolt_for_opening):
    item = next(e for e in row['evidence'] if e['mounting'])
    pattern = {k:v for k,v in item['mounting'][0].items() if k not in ('features', 'group')}
    evidence = source(item['source'])
    length, width, height = item['envelopeMm']
    base_width = item.get('baseWidthMm')
    note = []
    dim = symbols(pump)
    if row['series'] == 'VCM':
        pattern['firstRowFromInletMm'] = dim['L2']
        if row['article'] == '74212010':
            # Figure 20 is the common, dimensioned drawing for the table
            # that explicitly includes VCM 4-6C.
            pattern.update(axialMm=96, transverseMm=125)
            base_width = 158
    if row['series'] == 'MH':
        base_width = dim.get('L8' if 'L9' in dim else 'L7')
        cad = next((e for e in row['evidence'] if e['label'] == 'Обмер пазов STEP'), None)
        review = pump.get('mounting', {}).get('frameAssessment', {}).get('evidence', {})
        if cad:
            measured = cad['mounting'][0]
            if (measured['axialMm'], measured['transverseMm']) == (pattern['axialMm'], pattern['transverseMm']):
                opening_source = label(source(cad['source']))
                if review.get('scope') == 'mounting_base_only_380v_step_and_exact_article_grid_and_axis_height_match':
                    pattern.update(openingMm=measured['openingMm'], openingSource=opening_source, shape='пазы')
                else:
                    pattern.update(referenceSlotWidthMm=min(measured['openingMm']), referenceSlotSource=opening_source)
                    if pump.get('mounting', {}).get('fastenersV1', {}).get('clampHeightMm'):
                        pattern.update(openingMm=measured['openingMm'], openingSource=opening_source, shape='пазы')
                        note.append('Ширина пазов по STEP. Чертёж и STEP различаются по посадочной высоте или привязке. Перед сверлением проверить исполнение.')
    if row['series'] == 'EDH':
        edge = EDH_EDGE.get(row['article'])
        if edge is not None:
            span = 175 if row['article'] == 'EDH20-30' else 165
            pattern['firstRowFromInletMm'] = edge + (span - pattern['axialMm']) / 2
            pattern['firstRowBasis'] = 'По симметрии монтажных рядов на размерном листе'
            note.append('Продольная привязка вычислена по симметрии лап. Размер до оси первого ряда требует проверки.')
            if row['article'] == 'EDH4-50':
                note.append('Продольная привязка предварительно принята по листу EDH4-60 с одинаковыми габаритами и сеткой отверстий.')
                pattern['firstRowBasis'] += '; EDH4-60, одинаковые габариты и монтажная сетка'
    if row['article'] == '11019922' and row['series'] == 'CUC':
        alternate = next(e for e in row['evidence'] if e['label'] == 'Обмер STEP')
        width = alternate['envelopeMm'][1]
        note.append(f'Поперечный габарит {width:g} мм по STEP исполнения с другим уплотнением. {label(source(alternate["source"]))}.')
    pattern['source'] = label(evidence)
    plan_width = width or base_width
    if width is None:
        note.append('Поперечный габарит указан по основанию. Вылет корпуса и двигателя требует проверки.')
    if row['series'] in ('ECH', 'ECHS'):
        note.append('Сетка по заводскому размерному листу. Посадка на раму и возможные выступы под лапами требуют проверки.')
    if not pattern.get('openingMm'):
        note.append('Диаметр отверстий или ширина пазов не указан на подтверждённом чертеже.')
        if pattern.get('referenceSlotWidthMm'):
            note.append(f'Ширина пазов на справочном STEP {pattern["referenceSlotWidthMm"]:g} мм. Размер для крепежа требует подтверждения исполнения.')
    if not all((pattern.get('firstRowFromInletMm'), pattern.get('axialMm'), pattern.get('transverseMm'), length, plan_width)):
        note.append('Нет полной привязки основания к габариту насоса.')
        return evidence, pattern, None, note
    first = pattern['firstRowFromInletMm']
    axial, transverse = pattern['axialMm'], pattern['transverseMm']
    assert 0 < first < first + axial < length and 0 < transverse < plan_width, row['execution']
    opening = pattern.get('openingMm')
    bore = min(opening) if isinstance(opening, list) else opening
    fasteners = pump.get('mounting', {}).get('fastenersV1', {})
    approved_bore = fasteners.get('holeDiameterMm')
    bolt = fasteners.get('boltDiameterMm') if bore and bore == approved_bore else None
    clamp = fasteners.get('clampHeightMm')
    target = row['series'] in ('ECH', 'ECHS', 'EDH', 'MH', 'VCM')
    if target and bore:
        bolt = bolt_for_opening(bore)
    if row['series'] == 'EDH':
        # The thin foot is drawn as two lines about 4 px apart for a
        # 500 px / 245 mm height reference on the individual sheets.
        clamp = 2
        note.append('Высота зажима около 2 мм по масштабу бокового вида. Крепёж предварительный; толщину лап и сверление проверить перед монтажом.')
    if row['series'] == 'VCM':
        # Side views of the two base sizes show a sheet about 3 mm thick
        # when scaled by the dimensioned 75/100 mm shaft height.
        clamp = 3
        note.append('Высота зажима около 3 мм по масштабу бокового вида. Крепёж предварительный; толщину лап и сверление проверить перед монтажом.')
    mounting = dict(verified=True, scope='catalogue_layout', source=pattern['source'],
        bounds=dict(minX=-plan_width/2, maxX=plan_width/2, minY=-length/2, maxY=length/2),
        holes=[dict(x=x, y=y-length/2, diameterMm=bore) for y in (first,first+axial)
               for x in (-transverse/2,transverse/2)], boltDiameterMm=bolt,
        clampHeightMm=clamp, footThicknessMm=None, datumFromInletMm=length/2,
        note=' '.join(note) or 'Четыре монтажные позиции из размерного чертежа исполнения.')
    if note:
        mounting['layoutNote'] = ' '.join(note)
    if target:
        mounting['drillingRequiresReview'] = True
    clamp_source = row['fastenerReview'].get('source')
    if bolt and (target or clamp and clamp_source):
        provenance = pattern.get('openingSource', pattern['source'])
        basis = f'{provenance}. М{bolt} по проходному размеру {bore:g} мм, ISO 273.'
        if row['series'] in ('EDH', 'VCM'):
            basis += ' Оценка высоты зажима по масштабу бокового вида.'
        elif clamp and clamp_source:
            basis += f' Высота зажима: {label(source(clamp_source))}.'
        mounting['fastenerSource'] = basis
    if not bolt or not clamp:
        note.append('Требуется подтверждение комплекта крепежа и монтажной высоты.')
    return evidence, pattern, mounting, note


def spatial(bounds, x, z, reference, rule):
    return dict(version=1, units='mm', coordinateSystem='inlet', boundsMm=bounds,
        source=reference, rule=rule, issues=['Размеры для компоновки. Глубина резьбового зацепления требует проверки.'],
        ports=[dict(id='inlet', point=[0,0,0], axis=[-1,0,0], source=reference, provisional=True),
               dict(id='outlet', point=[x,0,z], axis=[0,0,1], source=reference, provisional=True)])


def apply_mh10_4_fasteners(record, measured, bolt_for_opening):
    assert (record['manufacturer'], record['series'], record['article'], record['designation']) == (
        'ONIS', 'MH', measured['article'], measured['designation'])
    assert measured['geometryScope'] == 'fastener_selection_only' and measured['voltageV'] == 380
    assert record['evidence']['sha256'] == source(measured['drawing'])['sha256']
    original = source(measured['originalStep'])
    normalized = source(measured['normalizedStep'])
    pattern, mounting = record['holePattern'], record['mounting']
    drawing_row = pattern['firstRowFromInletMm']
    step_row = measured['stepFirstRowFromInletMm']
    assert (drawing_row, pattern['axialMm'], pattern['transverseMm']) == (
        measured['drawing']['L2_380V_mm'], measured['drawing']['L3_mm'], measured['drawing']['L6_mm'])
    assert drawing_row != step_row and len(measured['openings']) == len(mounting['holes']) == 4
    assert mounting['bounds']['maxX'] - mounting['bounds']['minX'] == normalized['boundsMm'][4] - normalized['boundsMm'][1]
    width, length, clamp = (measured[key] for key in ('slotWidthMm', 'slotLengthMm', 'clampHeightMm'))
    bolt = bolt_for_opening(width)
    assert bolt and all(slot['m8ShankClear'] for slot in measured['openings'])
    provenance = f'Обмер четырёх сквозных пазов и опорных плоскостей STEP {label(original)}. Нормализованная копия SHA-256 {normalized["sha256"]}.'
    note = (f'По листу ONIS для 380 В первый ряд расположен в {drawing_row:g} мм от входного торца, '
            f'по STEP — в {step_row:g} мм. Сетка оставлена по листу. Перед сверлением требуется подтвердить продольную привязку.')
    pattern.update(shape='пазы', openingMm=[length, width], openingSource=provenance)
    for hole in mounting['holes']:
        hole['diameterMm'] = width
    mounting.update(clampHeightMm=clamp, footThicknessMm=clamp, boltDiameterMm=bolt,
                    fastenerSource=f'{provenance} М{bolt} по ширине паза {width:g} мм, ISO 273.',
                    drillingRequiresReview=True, layoutNote=note, note=note)
    record.update(fasteners=dict(holeCount=4, holeDiameterMm=width, boltDiameterMm=bolt, clampHeightMm=clamp),
                  missing=[note])


def apply_conflicting_step_fasteners(record, profile, opening, clamp, step_centers, note, bolt_for_opening):
    step = source({'path': profile['source'], 'sha256': profile['sourceHash']})
    provenance = f'Обмер сквозных пазов и опорных плоскостей STEP {label(step)}.'
    width = min(opening)
    bolt = bolt_for_opening(width)
    pattern, mounting = record['holePattern'], record['mounting']
    assert bolt and len(step_centers) == len(mounting['holes']) == 4
    pattern.update(shape='пазы', openingMm=opening, openingSource=provenance)
    for hole in mounting['holes']:
        hole['diameterMm'] = width
    mounting.update(clampHeightMm=clamp, footThicknessMm=clamp, boltDiameterMm=bolt,
                    fastenerSource=f'{provenance} М{bolt} по ширине паза {width:g} мм, ISO 273.',
                    drillingRequiresReview=True, layoutNote=note, note=note)
    record.update(fasteners=dict(holeCount=4, holeDiameterMm=width, boltDiameterMm=bolt, clampHeightMm=clamp),
                  missing=[note])


def apply_mh_factory_step(record, measured, dimensions, bolt_for_opening):
    assert (record['manufacturer'], record['series'], record['article'], record['designation']) == (
        measured['manufacturer'], measured['series'], measured['article'], measured['execution'])
    assert (record['motor']['power_kw'], record['motor']['frequency_hz'], measured['voltageV']) == (
        measured['power'], measured['frequencyHz'], 380)
    profile = measured['profile']
    step = source({'path': profile['source'], 'sha256': profile['sourceHash']})
    four_slots = measured['openings']
    if len(four_slots) != 4:
        return None
    xs, ys = (sorted({p['centerMm'][i] for p in four_slots}) for i in (0, 1))
    assert len(xs) == len(ys) == 2
    pad, bearing = sorted({p[key] for p in four_slots for key in ('padZMm', 'bearingZMm')})
    width = min(min(p['axialOpeningMm'], p['transverseOpeningMm']) for p in four_slots)
    lengths = {max(p['axialOpeningMm'], p['transverseOpeningMm']) for p in four_slots}
    clamp = round(bearing - pad, 4)
    bolt = bolt_for_opening(width)
    assert bolt and clamp > 0
    provenance = f'Обмер четырёх сквозных пазов и опорных плоскостей заводского STEP 380 В · {label(step)}.'
    pattern, mounting = record['holePattern'], record['mounting']
    pattern.update(shape='пазы', openingMm=[next(iter(lengths)), width] if len(lengths) == 1 else width, openingSource=provenance)
    differences = []
    for name, expected, actual in (
        ('первый ряд от входа', pattern['firstRowFromInletMm'], xs[0]),
        ('продольный шаг', pattern['axialMm'], xs[1]-xs[0]),
        ('поперечный шаг', pattern['transverseMm'], ys[1]-ys[0]),
        ('смещение сетки от продольной оси', 0, sum(ys)/2),
        ('высота всасывания от опоры', dimensions['H1'], -pad),
    ):
        if abs(expected - actual) > .51:
            differences.append(f'{name} — {expected:g} мм по листу, {actual:g} мм по STEP')
    points = [[*p['centerMm'], p['padZMm']] for p in sorted(four_slots, key=lambda p: p['centerMm'])]
    record['evidence']['factoryStep'] = step
    record['fasteners'] = dict(holeCount=4, holeDiameterMm=width, boltDiameterMm=bolt, clampHeightMm=clamp)
    mounting.update(clampHeightMm=clamp, footThicknessMm=clamp, boltDiameterMm=bolt,
                    fastenerSource=f'{provenance} М{bolt} по ширине паза {width:g} мм, ISO 273.')
    if differences:
        note = ('По заводскому листу и STEP для 380 В различаются размеры: ' + ', '.join(differences) +
                '. Крепёж подобран по STEP. Привязка сверления требует подтверждения.')
        for hole in mounting['holes']:
            hole['diameterMm'] = width
        mounting.update(drillingRequiresReview=True, note=note, layoutNote=note)
        record['missing'] = [note]
        return dict(sourceHash=step['sha256'], boltDiameterMm=bolt, clampHeightMm=clamp, pointsMm=points)
    x0, y0, z0, x1, y1, _ = profile['bounds']
    assert abs(z0 - pad) <= .15
    datum = (x0 + x1) / 2
    note = f'{provenance} Монтажная сетка и высота всасывания сверены с размерным листом {label(record["evidence"])}.'
    mounting.update(scope='catalogue_layout', source=note, note=note,
        bounds=dict(minX=y0,maxX=y1,minY=x0-datum,maxY=x1-datum),
        holes=[dict(x=y,y=x-datum,diameterMm=width) for x,y,_ in points],
        cad=dict(sourceHash=step['sha256'], anchorMm=[datum,0,pad], boundsMm=profile['bounds'], pointsMm=points))
    for key in ('datumFromInletMm','layoutNote','drillingRequiresReview'):
        mounting.pop(key, None)
    record['missing'] = []


def measured_fastener_preview(record, audit_row, model):
    mount, fasteners = record.get('mounting'), record.get('fasteners')
    if not model or not mount or not mount.get('drillingRequiresReview') or not fasteners or not fasteners['clampHeightMm']:
        return None
    profile = model['profile']
    cad = next((item for item in audit_row['evidence']
                if item['label'] in ('Обмер STEP лап ECH', 'Обмер пазов STEP')
                and item['source']['sha256'] == profile['sourceHash']), None)
    if not cad:
        return None
    features = cad['mounting'][0].get('features')
    if not features:
        return None
    points = [[*feature['centerMm'], feature['padZMm']] for feature in features]
    width = min(min(f['axialOpeningMm'], f['transverseOpeningMm']) for f in features)
    clamp = fasteners['clampHeightMm']
    if (len(points) != fasteners['holeCount'] or len({tuple(p) for p in points}) != len(points)
            or width < fasteners['holeDiameterMm']
            or any(abs(f['bearingZMm'] - f['padZMm'] - clamp) > .01 for f in features)):
        return None
    step = source(cad['source'])
    return dict(sourceHash=step['sha256'], boltDiameterMm=fasteners['boltDiameterMm'],
                clampHeightMm=clamp, pointsMm=sorted(points))


def reviewed_ports(pump, row, evidence, layouts, cmi, reverse):
    name = row['execution']
    if name in ECHS_AXIAL:
        donor = layouts[name[:-1]]
        outlet = next(p for p in donor['measured']['ports'] if p['id'] == 'outlet')
        assert abs(outlet['point'][0] - ECHS_AXIAL[name]) <= 3.1
        h1 = 80 if name.startswith('ECH10') and int(name.split('-')[1][:-1]) <= 30 else 90 if name.startswith('ECH10') else 80 if name in ('ECH4-50S','ECH4-60S') else 71
        l, _, h = next(e['envelopeMm'] for e in row['evidence'] if e['mounting'])
        return spatial([0,None,-h1,l,None,h-h1], ECHS_AXIAL[name], outlet['point'][2],
            f'{label(evidence)}. Высота напорного торца по STEP {name[:-1]} {donor["cad"]["sourceHash"]}.',
            'Вынос напора и плоскость основания по чертежу ECHS, высота торца по геометрии общей проточной части ECH/ECHS.')
    if name == 'ECH15-40':
        faces = [f for f in reverse['faces'] if f['axis'] == 2 and f['normal'][2] > .99 and f['radii'][0] > 25]
        face, = faces
        assert abs(face['center'][1]) < .01
        x, _, z = face['center']
        l, _, h = next(e['envelopeMm'] for e in row['evidence'] if e['mounting'])
        return spatial([0,None,-100,l,None,h-100], round(-x,2), round(z,2),
            f'{label(evidence)}. Плоскость выходного торца по развёрнутой оси STEP {reverse["sha256"]}.',
            'Вход по заводскому чертежу, напорная плоскость измерена на STEP с обратным направлением X.')
    if name.startswith(('CMI 1-', 'CMI 2-')):
        alternate = name.replace('BQCE','BACE' if name.startswith('CMI 1-') else 'BASE')
        measured = cmi.get(alternate)
        if measured:
            positions = {(x,z) for x,z,_ in measured['outletCandidatesMm'] if abs(z-86) < 2
                         and 0 < x-symbols(pump)['L4'] < 25}
            if len(positions) == 1:
                x, z = positions.pop()
                l, _, h = next(e['envelopeMm'] for e in row['evidence'] if e['mounting'])
                return spatial([0,None,-75,l,None,h-75], x, z,
                    f'{label(evidence)}. Ось торца измерена по STEP {alternate} {measured["sha256"]}.',
                    'Высоты подтверждены чертежом CMI. Осевой вынос уточнён по совпадающей проточной части STEP с другим уплотнением.')
    return None


def main():
    app_rows = read(OUTPUT/'source-snapshot.json')['rows']
    registration = {row['variantId']:row for row in read(APP/'data/pump-mountings-reviewed.json')['rows']}
    audit = {row['variantId']:row for row in read(AUDIT)['rows'] if row['type'] == 'horizontal_multistage'}
    layouts = {row['execution']:row for row in read(OUTPUT/'layout-baseline.json')}
    reverse = read(OUTPUT/'port-faces.json')['ECH15-40__INLET_ZERO_Z_UP']
    cmi = read(OUTPUT/'cmi-bore-measurements.json')
    mh10_4 = read(ROOT/'outputs/onis-mh10-4-fasteners-2026-11-18/step-measurements.json')
    bolt_for_opening = runpy.run_path(str(APP/'scripts/prepare-pump-fasteners.py'))['bolt']
    profiles = read(APP/'data/prepared-pump-cad-models.json')['models']
    factory_mh = {row['id']:row for row in read(ROOT/'outputs/onis-mh-380v-2026-11-19/measurements.json')}
    assert len(factory_mh) == 8
    previews = {}
    additions = []
    for entry in app_rows:
        pump = entry['pump']
        if pump.get('mounting', {}).get('frameV1'):
            continue
        row = audit[pump['id']]
        identity = registration[pump['id']]
        evidence, pattern, mount, notes = grid(row, pump, bolt_for_opening)
        ports = reviewed_ports(pump,row,evidence,layouts,cmi,reverse)
        fields = ('variantId','modelId','manufacturer','series','designation','article','motor')
        record = {field:identity[field] for field in fields}
        record.update(evidence=evidence,holePattern=pattern,missing=notes)
        if mount:
            record['mounting'] = mount
            if mount['boltDiameterMm'] and row['series'] in ('ECH', 'ECHS', 'EDH', 'MH', 'VCM'):
                record['fasteners'] = dict(holeCount=len(mount['holes']), holeDiameterMm=mount['holes'][0]['diameterMm'],
                    boltDiameterMm=mount['boltDiameterMm'], clampHeightMm=mount['clampHeightMm'])
                if row['series'] in ('EDH', 'VCM'):
                    record['fastenerStatus'] = 'drawing_estimate'
        if ports:
            record['spatial'] = ports
        if row['series'] == 'MH' and row['article'] == mh10_4['article']:
            apply_mh10_4_fasteners(record, mh10_4, bolt_for_opening)
        if (row['series'], row['article']) in (('ECH', 'ECH15-30'), ('MH', '112031')):
            if row['series'] == 'ECH':
                opening, clamp, axial, transverse, z = [13, 10], 10, (266.9, 391.9), 70, -90
                note = ('По чертежу Aquastrong первый ряд находится в 272 мм от входа, '
                        'по STEP — в 266,9 мм. Крепёж подобран по пазам STEP. Сетка оставлена по чертежу для проверки.')
            else:
                opening, clamp, axial, transverse, z = [17, 10], 3, (216.7, 356.7), 80, -100
                note = ('По листу ONIS для 380 В поперечный шаг 125 мм, по STEP — 160 мм. '
                        'Крепёж подобран по пазам STEP. Сетка оставлена по чертежу для проверки.')
            profile = profiles[row['variantId']]['profile']
            points = [[x, y, z] for x in axial for y in (-transverse, transverse)]
            apply_conflicting_step_fasteners(record, profile, opening, clamp, points, note, bolt_for_opening)
            previews[row['variantId']] = dict(sourceHash=profile['sourceHash'], boltDiameterMm=record['fasteners']['boltDiameterMm'],
                                             clampHeightMm=clamp, pointsMm=points)
        if measured := factory_mh.get(pump['id']):
            preview = apply_mh_factory_step(record, measured, symbols(pump), bolt_for_opening)
            if preview:
                previews[pump['id']] = preview
        if pump['id'] not in previews:
            preview = measured_fastener_preview(record, row, profiles.get(pump['id']))
            if preview:
                previews[pump['id']] = preview
        additions.append(record)
    write_registry(APP, factory_mh.values(), profiles)
    preview_path = APP/'data/pump-frame-fastener-previews.json'
    # Preserve previously reviewed preview entries for other executions.
    preview_path.write_text(json.dumps({**read(preview_path), **previews}, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    payload = {'version':VERSION, 'rows':additions}
    target = APP/'data/horizontal-pump-installation-reviewed.json'
    target.write_text(json.dumps(payload,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(f'{len(additions)} reviewed executions, {sum("mounting" in r for r in additions)} frame grids, '
          f'{sum("spatial" in r for r in additions)} port geometries')


if __name__ == '__main__':
    main()
