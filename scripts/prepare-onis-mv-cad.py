"""Publish ONIS MV source and drawing STEP models with their matching browser meshes."""

import argparse
from collections import Counter
import hashlib
import json
import math
from pathlib import Path
import re
import runpy
import shutil
import sqlite3
import tempfile

from model_assets import convert_step, valid_stl


FRONTEND = Path(__file__).resolve().parents[1]
REVIEW_MAPPING = 'catalog_model_match_execution_review'
REVIEW_NOTE = 'Геометрия исходного STEP для компоновки. Исполнение двигателя, материала и монтажный допуск требуют сверки.'
FLOW_NOTE = 'Направление потока подтверждено двумя стрелками на основании исходной STEP-модели ONIS.'
DRAWING_NOTE = 'Компоновочная модель по чертежу ONIS. Корпус и двигатель упрощены.'
REVIEW_DIR = Path('outputs/onis-mv-exact-source-review-2026-11-12')
COMPLETION_DIR = Path('outputs/onis-mv-completion-2026-11-12')
SMALL_DRAWINGS = {
    '110001': '8797c90b79e75faed8cab9ed84ba8b2684e67f92eb7537183231ba3444044bfb',
    '110019': '67609f319a70b88747b1feac52ef68209a204db11670859e39a25b3e9bd2edc8',
    '110051': 'dd9399776f0f99438a0d8eba14d8b95f95dffa741c8ce4755729cd35bdb4cb1f',
}


def read(path):
    return json.loads(path.read_bytes())


def publish(source, destination, expected):
    if destination.is_file():
        if file_hash(destination) != expected:
            raise ValueError(f'Immutable CAD file differs: {destination}')
        return
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        copied = Path(tmp) / destination.name
        shutil.copyfile(source, copied)
        if file_hash(copied) != expected:
            raise ValueError(f'CAD file differs: {source}')
        copied.replace(destination)


def file_hash(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def checked_asset(root, relative, expected, allowed_root):
    path = Path(relative)
    target = (root / path).resolve()
    if path.is_absolute() or not target.is_relative_to((root / allowed_root).resolve()):
        raise ValueError(f'CAD path outside its library: {path}')
    if file_hash(target) != expected:
        raise ValueError(f'CAD hash mismatch: {path}')
    return target


def identifier(value):
    return ''.join(value.upper().split())


def vector(value):
    return isinstance(value, list) and len(value) == 3 and all(math.isfinite(v) for v in value)


def profile_for(root, row, flow_reviews):
    article = row['article']
    identity = f'ONIS:MV:{article}'
    if row['variant_id'] != identity or identifier(row['designation']) != identifier(row['exact_designation']):
        raise ValueError(f'Ambiguous ONIS MV identity: {identity}')
    source = checked_asset(root, row['source'], row['source_hash'], 'Equipment/Pumps/3D_ONIS_Normalized/MV')
    mesh = checked_asset(root, row['mesh'], row['mesh_hash'], 'frontend/public/model-assets')
    if source.suffix.lower() not in {'.step', '.stp'} or mesh.name != f"model-{row['source_hash']}-v1.stl":
        raise ValueError(f'Unexpected CAD source or display file: {identity}')
    with mesh.open('rb') as stream:
        header = stream.read(84)
    triangles = int.from_bytes(header[80:84], 'little')
    if len(header) != 84 or not triangles or mesh.stat().st_size != 84 + 50 * triangles:
        raise ValueError(f'Invalid STL: {identity}')

    measured = json.loads(row['profile_json'])
    if (measured.get('units') != 'mm' or measured.get('source', row['source']) != row['source']
            or measured.get('sourceHash', row['source_hash']) != row['source_hash']
            or measured.get('meshHash', row['mesh_hash']) != row['mesh_hash']):
        raise ValueError(f'Measured profile does not match its CAD assets: {identity}')
    bounds = measured['bounds']
    ports = measured['ports']
    warnings = measured['warnings']
    if (len(bounds) != 6 or not all(math.isfinite(v) for v in bounds)
            or any(bounds[i] >= bounds[i + 3] for i in range(3))
            or {port['id'] for port in ports} != {'port-a', 'port-b'} or len(ports) != 2
            or any(not vector(port['point']) or not vector(port['axis']) or abs(math.hypot(*port['axis']) - 1) > 1e-6 for port in ports)):
        raise ValueError(f'Invalid CAD coordinates: {identity}')
    if row['flow_status'] == 'reviewed_roles_from_source_geometry':
        review = flow_reviews[row['source_hash']]
        if (review['method'] != 'casing_arrows' or review['source'] != row['source']
                or review['inlet'] not in {'port-a', 'port-b'}
                or any(abs(a - b) > .01 for a, b in zip(review['bounds'], bounds, strict=True))
                or any(any(review['originalPorts'][port['id']][field] != port[field] for field in ('point', 'axis')) for port in ports)):
            raise ValueError(f'Flow review does not match its measured source: {identity}')
        ports = [{**port, 'id': 'inlet' if port['id'] == review['inlet'] else 'outlet', 'source': FLOW_NOTE} for port in ports]
        warnings = [warning for warning in warnings if not warning.startswith('Направление потока MV не подтверждено')]
    elif row['flow_status'] != 'unconfirmed_PORT_A_PORT_B_only':
        raise ValueError(f'Unrecognized flow evidence: {identity}')

    return identity, {
        'article': article,
        'designation': row['designation'],
        'profile': {
            'key': f'pump:{identity}', 'pumpId': identity, 'mapping': REVIEW_MAPPING,
            'source': row['source'], 'sourceHash': row['source_hash'], 'units': 'mm',
            'meshUrl': '/model-assets/' + mesh.name, 'meshHash': row['mesh_hash'],
            'bounds': bounds, 'ports': ports, 'warnings': [REVIEW_NOTE, *warnings],
        },
    }


def small_drawing(root, pump, mounting):
    """Use the audited MV drawing generator and the DN25 flanged view on each article sheet."""
    from OCP.STEPControl import STEPControl_AsIs, STEPControl_Reader, STEPControl_Writer
    article, d = pump['article'], pump['dimensions']
    sheet = f'database/catalog-v2/documents/onis-motor-current/{article}.pdf'
    checked_asset(root, sheet, SMALL_DRAWINGS[article], 'database/catalog-v2/documents/onis-motor-current')
    generator = checked_asset(root, REVIEW_DIR / 'generate_reference_cad.py',
                              '46115753e62f2279ab91dffdde1ed1fe74387a7a7f0a43d1c164e82c99dc8d7b', REVIEW_DIR)
    cad = runpy.run_path(str(generator))
    grid = mounting['gridMm']
    spec = dict(article=article, dimensions=dict(B1=d['B1'], B2=d['B2'], D1=d['D1'], D2=d['D2'],
                totalHeightMm=d['overall_height'], faceToFaceMm=d['flange_face_to_face'],
                flangeAxisHeightMm=d['flange_center_height'], baseSectionHeightMm=mounting['clampHeightMm'],
                baseLengthAlongFlowMm=150, baseWidthTransverseMm=220),
                mounting=dict(holeCount=len(mounting['holes']), holeDiameterMm=mounting['holes'][0]['diameterMm'],
                              pitchAlongFlowMm=grid['alongFlow'], pitchTransverseMm=grid['transverse']),
                flanges=dict(dn=25, outerDiameterMm=115, boltCircleMm=85, holeCount=4,
                             holeDiameterMm=14, drawnBoreMm=25, boltPatternClockingDeg=0))
    folder = root / 'Equipment/Pumps/PreparedForAssembly/drawing-reference/ONIS-MV'
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        step, mesh = Path(tmp) / 'reference.step', Path(tmp) / 'reference.stl'
        writer = STEPControl_Writer()
        if int(writer.Transfer(cad['create_shape'](spec), STEPControl_AsIs)) != 1 or int(writer.Write(str(step))) != 1:
            raise ValueError(f'Could not write STEP: {article}')
        # STEP writes the current time to FILE_NAME; keep the distributed bytes reproducible.
        step.write_bytes(re.sub(rb"(FILE_NAME\('[^']*',\s*)'[^']+'", rb"\1'2000-01-01T00:00:00'", step.read_bytes(), count=1))
        reader = STEPControl_Reader()
        if int(reader.ReadFile(str(step))) != 1 or not reader.TransferRoots():
            raise ValueError(f'Could not reopen STEP: {article}')
        bounds = cad['assert_shape'](spec, reader.OneShape())
        convert_step(step, mesh)
        digest, mesh_hash = file_hash(step), file_hash(mesh)
        source = folder / f'{article}-{digest[:12]}.step'
        name = f'model-{digest}-v1.stl'
        publish(step, source, digest)
        publish(mesh, root / 'Equipment/Pumps/PreparedForAssembly/meshes' / name, mesh_hash)
    return dict(source=source.relative_to(root).as_posix(), sourceHash=digest, meshUrl='/model-assets/'+name,
                meshHash=mesh_hash, bounds=bounds, units='mm', evidence=f'{sheet}, стр. 2')


def build(root):
    flow_reviews = json.loads((FRONTEND / 'data/onis-flow-reviews.json').read_text(encoding='utf-8'))
    database = root / 'database/catalog-v2/pumps.sqlite'
    with sqlite3.connect(database.as_uri() + '?mode=ro', uri=True) as db:
        db.row_factory = sqlite3.Row
        catalogue = {r['id']: (r['manufacturer_article'], r['designation']) for r in db.execute(
            "SELECT v.id, v.manufacturer_article, m.designation FROM variants v "
            "JOIN models m ON m.id=v.model_id WHERE m.series_id='ONIS:MV'")}
        rows = db.execute('''
            SELECT v.id AS variant_id, v.manufacturer_article AS article, m.designation, c.exact_designation,
                   c.flow_status, c.profile_json, a.path AS source, a.sha256 AS source_hash,
                   mesh.path AS mesh, mesh.sha256 AS mesh_hash
            FROM variants v JOIN models m ON m.id = v.model_id
            JOIN variant_cad_candidates x ON x.variant_id = v.id
            JOIN cad_bindings c ON c.id = x.binding_id AND c.model_id = m.id
            JOIN assets a ON a.id = c.asset_id JOIN assets mesh ON mesh.id = c.mesh_asset_id
            WHERE m.series_id = 'ONIS:MV'
              AND c.execution_match_status = 'exact_model_name; source_geometry_prepared; motor_material_mounting_execution_unconfirmed'
              AND x.applicability = 'prepared_source_candidate; not_assembly_approved'
              AND c.assembly_approved = 0 AND a.kind = 'cad_step' AND mesh.kind = 'cad_mesh'
            ORDER BY v.id
        ''').fetchall()
    factory = dict(profile_for(root, row, flow_reviews) for row in rows)
    if not factory or len(factory) != len(rows):
        raise ValueError('No unambiguous prepared ONIS MV profiles')
    prepared = read(FRONTEND / 'data/prepared-pump-cad-models.json')['models']
    drawings = {}
    for directory in (REVIEW_DIR, COMPLETION_DIR):
        for report in (root / directory).glob('*reference-cad-verification.json'):
            for record in read(report)['records']:
                drawings[record['article']] = record
    legacy = {p['id']: p for p in read(FRONTEND / 'public/pumps.json') if p['manufacturer'] == 'ONIS' and p['series'] == 'MV'}
    mounts = {r['variantId']: r['mounting'] for r in read(FRONTEND / 'data/vertical-pump-mountings-reviewed.json')['rows'] if r['series'] == 'MV'}
    reviewed = [r for r in read(FRONTEND / 'data/vertical-pump-installation-reviewed.json')['rows'] if r['series'] == 'MV']
    models, aliases, legacy_power = {}, {}, {}
    for row in reviewed:
        id_, article, model = row['variantId'], row['article'], row['designation']
        pump = legacy.get(row['modelId'])
        if id_ != f'ONIS:MV:{article}' or pump and (pump['model'], pump['article']) != (model, article):
            raise ValueError(f'Catalogue identity changed: {id_}')
        if pump:
            aliases[pump['id']] = id_
            if pump['power'] != row['motor']['power_kw']:
                # Keep the old catalogue's power only for its own historical ID.
                # A model-reference STEP does not certify either motor nameplate.
                if id_ not in factory:
                    raise ValueError(f'Conflicting motor on a dimensioned drawing: {id_}')
                legacy_power[pump['id']] = pump['power']
        if id_ in factory:
            item = factory[id_]
            if item['designation'] != model:
                raise ValueError(f'STEP designation changed: {id_}')
            profile, scope = item['profile'], 'model_reference'
            mesh = root / ('frontend/public'+profile['meshUrl'])
        else:
            span, height = (row['dimensions'][key] for key in ('flange_face_to_face', 'flange_center_height'))
            if article in SMALL_DRAWINGS:
                profile = small_drawing(root, pump, mounts[id_])
            else:
                profile = dict(prepared[id_]['profile'])
                measured = drawings[article]
                if (measured['model'], measured['sha256'], measured['flangeFaceToFaceMm'], measured['flangeAxisHeightMm'],
                    measured['boundsMm']) != (model, profile['sourceHash'], span, height, profile['bounds']):
                    raise ValueError(f'Drawing faces do not match the prepared STEP: {id_}')
                checked_asset(root, profile['source'], profile['sourceHash'], 'Equipment/Pumps/PreparedForAssembly')
            scope = 'drawing_reference'
            evidence = profile.get('evidence', row['ports']['inlet']['installation_source'])
            profile.update(key='pump:'+id_, pumpId=id_, mapping='mv_drawing_reference',
                           warnings=[DRAWING_NOTE, 'Обозначения сторон на привалочных плоскостях в STEP отсутствуют.'],
                           ports=[dict(id=face, point=[sign*span/2, 0, height], axis=[sign, 0, 0],
                                       provisional=True, source=evidence) for face, sign in [('port-a', -1), ('port-b', 1)]])
            mesh = root / 'Equipment/Pumps/PreparedForAssembly/meshes' / Path(profile['meshUrl']).name
        if not valid_stl(mesh):
            raise ValueError(f'Invalid browser mesh: {id_}')
        publish(mesh, FRONTEND / ('public'+profile['meshUrl']), profile['meshHash'])
        models[id_] = dict(manufacturer='ONIS', series='MV', model=model, article=article, execution=model,
                           powerKw=row['motor']['power_kw'], frequencyHz=row['motor']['frequency_hz'], scope=scope, profile=profile)
    if set(aliases) != set(legacy) or catalogue != {k: (v['article'], v['model']) for k,v in models.items()}:
        raise ValueError('Incomplete ONIS MV catalogue')
    return {'version': 2, 'models': models, 'legacyIds': aliases, 'legacyPowerKw': legacy_power}, Counter(r['scope'] for r in models.values())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--output', type=Path, default=FRONTEND / 'data/onis-mv-cad-models.json')
    args = parser.parse_args()
    content, counts = build(args.root.resolve())
    args.output.write_text(json.dumps(content, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'profiles': len(content['models']), 'sources': counts}))
