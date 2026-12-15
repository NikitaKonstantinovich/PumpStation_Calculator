"""Index Aquastrong EVR STEP files and stage their browser meshes. Run with CAD Python and --cad-root."""
import argparse
import hashlib
import json
import math
import re
import shutil
import struct
import tempfile
from pathlib import Path

APP = Path(__file__).resolve().parents[1]
CATALOGUE = 'database/catalog-v2/documents/evr-evs-44p.pdf'
CATALOGUE_HASH = '1ce53a7ac52480ad9f8907813a9f6f9a5539caac6cd99cab81f84d5b73d98eba'


def read(path):
    return json.loads(path.read_bytes())


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def stage(source, target, expected):
    if target.is_file():
        if digest(target) != expected:
            raise ValueError(f'Existing CAD asset differs: {target}')
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        pending = Path(tmp) / target.name
        shutil.copyfile(source, pending)
        if digest(pending) != expected:
            raise ValueError(f'Source CAD asset differs: {source}')
        pending.replace(target)


def drawing_reference(root, model, dimensions, evidence):
    """The base, shaft height, nozzle spacing and motor envelope follow the dimensioned drawing.
    The casing, coupling and terminal box are simplified exterior geometry."""
    from OCP.BRep import BRep_Builder
    from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
    from OCP.BRepBndLib import BRepBndLib
    from OCP.BRepCheck import BRepCheck_Analyzer
    from OCP.BRepMesh import BRepMesh_IncrementalMesh
    from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
    from OCP.Bnd import Bnd_Box
    from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt
    from OCP.IFSelect import IFSelect_RetDone
    from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer
    from OCP.StlAPI import StlAPI_Writer
    from OCP.TopoDS import TopoDS_Compound

    def box(x, y, z, dx, dy, dz):
        return BRepPrimAPI_MakeBox(gp_Pnt(x, y, z), dx, dy, dz).Shape()

    def cylinder(x, y, z, radius, length, direction=(0, 0, 1)):
        return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x, y, z), gp_Dir(*direction)), radius, length).Shape()

    body_height, height, motor_dia, box_reach = dimensions
    bore = 16 if model == 'EVR4-9' else 17.5
    flow_axis = (1, 0, 0)
    base = box(-75, -110, 0, 150, 220, 20)
    for x in (-50, 50):
        for y in (-90, 90):
            base = BRepAlgoAPI_Cut(base, cylinder(x, y, -1, 7, 22)).Shape()
    motor_height = height - body_height
    flow_bore = cylinder(-126, 0, 75, bore, 252, flow_axis)
    parts = [base, BRepAlgoAPI_Cut(cylinder(-125, 0, 75, 28, 250, flow_axis), flow_bore).Shape(),
             BRepAlgoAPI_Cut(cylinder(0, 0, 20, 64, 105), flow_bore).Shape(),
             cylinder(0, 0, 125, 57, body_height - 250),
             cylinder(0, 0, body_height - 125, 70, 18), cylinder(0, 0, body_height - 107, 40, 95),
             cylinder(0, 0, body_height - 12, motor_dia / 2 - 4, 12),
             cylinder(0, 0, body_height, motor_dia * .42, motor_height * .72),
             cylinder(0, 0, body_height + motor_height * .72, motor_dia / 2, motor_height * .28),
             box(-box_reach, -motor_dia * .18, body_height + motor_height * .18,
                 box_reach - motor_dia * .32, motor_dia * .36, motor_height * .36)]
    for x in (-125, 109):
        flange = BRepAlgoAPI_Cut(cylinder(x, 0, 75, 70, 16, flow_axis), flow_bore).Shape()
        # The EVR4 DIN pattern is 4 x Ø18 on Ø100. The EVR5 drawing shows a
        # combination flange, including four Ø14 holes on Ø85 and four slots.
        pitch, hole = (100, 18) if model == 'EVR4-9' else (85, 14)
        for i in range(4):
            a = math.radians(45 + i * 90)
            y, z = pitch / 2 * math.cos(a), 75 + pitch / 2 * math.sin(a)
            flange = BRepAlgoAPI_Cut(flange, cylinder(x - 1, y, z, hole / 2, 18, flow_axis)).Shape()
        if model == 'EVR5-36':
            for dy, dz in ((1, 0), (0, 1), (-1, 0), (0, -1)):
                for radius in (44.5, 52.5):
                    flange = BRepAlgoAPI_Cut(flange, cylinder(x - 1, dy * radius, 75 + dz * radius, 9.5, 18, flow_axis)).Shape()
                y, z = dy * 48.5, 75 + dz * 48.5
                wy, wz = (8, 19) if dy else (19, 8)
                flange = BRepAlgoAPI_Cut(flange, box(x - 1, y - wy / 2, z - wz / 2, 18, wy, wz)).Shape()
        parts.append(flange)
    shape, builder = TopoDS_Compound(), BRep_Builder()
    builder.MakeCompound(shape)
    for part in parts:
        if not BRepCheck_Analyzer(part).IsValid():
            raise ValueError(f'Invalid reference solid for {model}')
        builder.Add(shape, part)
    bounds = Bnd_Box()
    BRepBndLib.AddOptimal_s(shape, bounds, False, False)
    limits = [round(v, 5) for v in (*bounds.CornerMin().Coord(), *bounds.CornerMax().Coord())]
    if abs(limits[2]) > .001 or abs(limits[5] - height) > .001:
        raise ValueError(f'Wrong drawing datum for {model}')
    folder = root / 'Equipment/Pumps/PreparedForAssembly/drawing-reference/EVR'
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        step, stl = Path(tmp) / 'model.step', Path(tmp) / 'model.stl'
        writer = STEPControl_Writer()
        if writer.Transfer(shape, STEPControl_AsIs) != IFSelect_RetDone or writer.Write(str(step)) != IFSelect_RetDone:
            raise ValueError(f'Could not write {model} STEP')
        # OCCT puts the current time in FILE_NAME. Pin that header for immutable asset names.
        raw = re.sub(rb"(FILE_NAME\('[^']*',\s*)'[^']+'", rb"\1'2000-01-01T00:00:00'", step.read_bytes(), count=1)
        step.write_bytes(raw)
        source_hash = digest(step)
        source = folder / f'{model}-{source_hash[:12]}.step'
        stage(step, source, source_hash)
        mesh_name = f'model-{source_hash}-v1.stl'
        mesher = BRepMesh_IncrementalMesh(shape, .28, False, .35, False)
        stl_writer = StlAPI_Writer()
        stl_writer.ASCIIMode = False
        if not mesher.IsDone() or not stl_writer.Write(shape, str(stl)):
            raise ValueError(f'Could not write {model} STL')
        mesh_hash = digest(stl)
        stage(stl, root / 'Equipment/Pumps/PreparedForAssembly/meshes' / mesh_name, mesh_hash)
    return dict(source=source.relative_to(root).as_posix(), sourceHash=source_hash, units='mm',
                meshUrl='/model-assets/' + mesh_name, meshHash=mesh_hash, bounds=limits,
                ports=[dict(id='port-a' if x < 0 else 'port-b', point=[x, 0, 75], axis=[x // 125, 0, 0]) for x in (-125, 125)],
                warnings=['Корпус и двигатель упрощены по размерному чертежу Aquastrong.'],
                evidence=evidence, mapping='evr_drawing_reference')


def main(root):
    profiles = {p['pumpId']: p for p in read(root / 'Equipment/model-library.json')['models']
                if p.get('source', '').startswith('Equipment/Pumps/3D_Vertical_Prepared/EVR/')}
    reviewed = [r for r in read(APP / 'data/vertical-pump-installation-reviewed.json')['rows'] if r['series'] == 'EVR']
    pumps = {p['id']: p for p in read(APP / 'public/pumps.json') if p['manufacturer'] == 'Aquastrong' and p['series'] == 'EVR'}
    selector = {p['model']: p for p in read(root / 'database/catalog-v2/evr-preview.json')}
    drawing5 = next(r['evidence'] for r in read(APP / 'data/vertical-pump-mountings-reviewed.json')['rows'] if r['designation'] == 'EVR5-36')
    models, aliases = {}, {}
    for row in reviewed:
        id_, legacy, model = row['variantId'], row['modelId'], row['designation']
        pump = pumps[legacy]
        if pump['model'] != model or row['article'] != pump['article'] or row['motor']['power_kw'] != pump['power']:
            raise ValueError(f'Catalogue identity differs for {id_}')
        profile = profiles.get(legacy)
        if profile:
            if not Path(profile['source']).name.startswith(model + '-') or profile['evidence'] != selector[model]['official_STEP_url']:
                raise ValueError(f'STEP provenance differs for {model}')
            scope = 'model_reference'
        elif model == 'EVR4-9':
            if digest(root / CATALOGUE) != CATALOGUE_HASH:
                raise ValueError('EVR4 drawing changed')
            d = selector[model]['preferred_dimension_symbols_mm']
            profile = drawing_reference(root, model, (d['B1'], d['overall_height'], d['D1'], d['D2']), f'{CATALOGUE}, стр. 18, {CATALOGUE_HASH}')
            scope = 'drawing_reference'
        elif model == 'EVR5-36':
            if digest(root / drawing5['path']) != drawing5['sha256']:
                raise ValueError('EVR5-36 drawing changed')
            d = drawing5['placementEvidence']
            profile = drawing_reference(root, model, (1249, drawing5['dimensionsMm']['overallHeight'], d['D1'], d['D2']), drawing5['url'])
            scope = 'drawing_reference'
        else:
            raise ValueError(f'Missing EVR source for {model}')
        profile = {**profile, 'pumpId': id_, 'key': 'pump:' + id_}
        step = (root / profile['source']).read_bytes()
        if hashlib.sha256(step).hexdigest() != profile['sourceHash']:
            raise ValueError(f'STEP checksum differs for {model}')
        if b'SHELL_BASED_SURFACE_MODEL' in step and not re.search(rb'\b(?:MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS|FACETED_BREP)\s*\(', step):
            profile['surfaceReference'] = True
        name = 'model-' + profile['sourceHash'] + '-v1.stl'
        if profile['meshUrl'] != '/model-assets/' + name:
            raise ValueError(f'STL identity differs for {model}')
        candidates = [root / 'Equipment/Pumps/PreparedForAssembly/meshes' / name,
                      root / 'frontend/public/model-assets' / name, root / '.local/model-assets' / name]
        mesh = next(p for p in candidates if p.is_file())
        with mesh.open('rb') as stream:
            stream.seek(80)
            count, = struct.unpack('<I', stream.read(4))
        if not count or mesh.stat().st_size != 84 + 50 * count or digest(mesh) != profile['meshHash']:
            raise ValueError(f'Invalid browser mesh for {model}')
        stage(mesh, APP / 'public/model-assets' / name, profile['meshHash'])
        if scope == 'drawing_reference':
            stage(mesh, root / 'frontend/public/model-assets' / name, profile['meshHash'])
        a, b = profile['ports']
        span, height = (row['dimensions'][k] for k in ('flange_face_to_face','flange_center_height'))
        if (a['axis'] != [-1, 0, 0] or b['axis'] != [1, 0, 0] or a['point'][1:] != b['point'][1:]
                or abs(b['point'][0] - a['point'][0] - span) > 2.5 or abs(a['point'][2] - profile['bounds'][2] - height) > .1):
            raise ValueError(f'STEP faces differ from the installation drawing for {model}')
        # Keep the same drawing datums used by the pipework before the STEP became available.
        x = (a['point'][0] + b['point'][0]) / 2
        source = row['ports']['inlet']['installation_source']
        note = 'Вход и выход приняты для компоновки по монтажной схеме. Направление потока сверяют по стрелке на корпусе.'
        profile['ports'] = [dict(id=role, point=[x + sign * span / 2, a['point'][1], profile['bounds'][2] + height],
                                 axis=[sign, 0, 0], provisional=True, source=source + '. ' + note)
                            for role, sign in [('inlet', -1), ('outlet', 1)]]
        profile['warnings'] = [w for w in profile['warnings'] if 'Патрубки A и B' not in w] + [note]
        models[id_] = dict(manufacturer=pump['manufacturer'], series='EVR', model=model, execution=model, article=row['article'],
                           powerKw=pump['power'], frequencyHz=row['motor']['frequency_hz'], scope=scope, profile=profile)
        aliases[legacy] = id_
    if set(pumps) != set(aliases):
        raise ValueError('Not all catalogue EVR models are registered')
    registry = dict(version=1, models=models, legacyIds=aliases)
    (APP / 'data/evr-cad-models.json').write_text(json.dumps(registry, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'EVR: {len(models)} STEP/STL pairs verified, {sum(bool(e["profile"].get("surfaceReference")) for e in models.values())} surface references.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cad-root', required=True, type=Path)
    main(parser.parse_args().cad_root.resolve())
