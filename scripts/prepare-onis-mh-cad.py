"""Normalize the factory 380 V MH 15/20 models and measure their frame joints."""
import argparse
from concurrent.futures import ProcessPoolExecutor, as_completed
import importlib
import json
from pathlib import Path
import re
import runpy
import shutil
from types import SimpleNamespace

from OCP.IntCurvesFace import IntCurvesFace_ShapeIntersector
from OCP.TopoDS import TopoDS

APP = Path(__file__).resolve().parents[1]
SNAPSHOT = Path('outputs/horizontal-multistage-geometry-2026-11-18/source-snapshot.json')
ROOT = next(p for p in APP.parents if (p / SNAPSHOT).exists())
REPORT = Path('outputs/onis-mh-380v-2026-11-19')
SERIES_PATH = Path('Equipment/Pumps/3D/horizontal_multistage/ONIS/MH')


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def measure(info, shape, helpers):
    audit = helpers['CAD']
    mount_walls = audit['mounting_walls']
    mount_walls.__globals__.update(bounds=helpers['bounds'], TopoDS=SimpleNamespace(
        Face_s=getattr(TopoDS, 'Face_s', None) or TopoDS.Face))
    intersector = IntCurvesFace_ShapeIntersector()
    intersector.Load(shape, 1e-7)
    candidates = audit['openings'](mount_walls(shape, info['boundsMm'][2]))
    return [slot for candidate in candidates if (slot := audit['confirm_surfaces'](intersector, candidate))]


def prepared_profile(task, onis):
    row = task['row']
    step = ROOT / 'Equipment/Pumps/3D_ONIS_Normalized/MH' / f"{row['model']}-{row['sourceHash'][:12]}.step"
    asset_path = f"/model-assets/model-{onis.file_hash(step)}-v1.stl" if step.is_file() else None
    asset = APP / 'public' / asset_path.lstrip('/') if asset_path else None
    if not asset or not asset.is_file() or not onis.valid_stl(asset):
        return onis.prepare(task)
    return dict(source=step.relative_to(ROOT).as_posix(), meshUrl=asset_path,
                meshHash=onis.file_hash(asset), originalHash=row['sourceHash'], units='mm')


def prepare_variant(task):
    onis = importlib.import_module('import-onis-models')
    onis.ROOT = ROOT
    onis.FRONTEND = APP
    prepared = prepared_profile(task, onis)
    helpers = runpy.run_path(str(ROOT / 'outputs/onis-mh10-4-fasteners-2026-11-18/measure-step.py'))
    info, shape = helpers['read_model'](prepared['source'])
    bounds = helpers['bounds'](shape)
    frame = onis.display_frame('MH', bounds, onis.annular_faces(shape))
    assert all(abs(value) < .01 for value in frame['translation'])
    prepared.update(sourceHash=info['sha256'], bounds=bounds, ports=frame['ports'])
    prepared['warnings'] = onis.catalogue_warnings(
        {**prepared, 'warnings':[frame['warning']]}, task['row']['catalogDimensions'])
    slots = measure(info, shape, helpers)
    return {**task['identity'], 'voltageV': 380, 'profile': prepared, 'openings': slots}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('downloads', type=Path)
    parser.add_argument('--workers', type=int, default=3)
    parser.add_argument('--only', nargs="+", help="Exact models to remeasure, e.g. MH20-1")
    args = parser.parse_args()
    onis = importlib.import_module('import-onis-models')
    out = ROOT / REPORT
    out.mkdir(parents=True, exist_ok=True)
    jobs = []
    for entry in read(ROOT / SNAPSHOT)['rows']:
        pump = entry['pump']
        match = re.fullmatch(r'MH (15|20)-([1-4])', pump['execution'])
        if not match or (pump['manufacturer'], pump['series']) != ('ONIS', 'MH'):
            continue
        family, stage = match.groups()
        model = f'MH{family}-{stage}'
        if args.only and model not in args.only:
            continue
        filename = f'{model} (380V).stp'
        original = args.downloads / filename
        raw = ROOT / SERIES_PATH / f'MH{family}' / filename
        motor = pump['electric']
        assert (motor['voltageV'], motor['phaseCount'], motor['frequencyHz']) == (380, 3, 50)
        with original.open('rb') as stream:
            header = stream.read(2048).decode('ascii', errors='replace').split('ENDSEC;')[0]
        spec = re.search(r"FILE_NAME\('BWI(15|20)-([1-4])-([0-9.]+)\(380V50Hz\)'", header)
        assert spec and spec.groups()[:2] == (family, stage) and float(spec[3]) == pump['power'], filename
        sha = onis.file_hash(original)
        raw.parent.mkdir(exist_ok=True, parents=True)
        if not raw.exists():
            shutil.copyfile(original, raw)
        if onis.file_hash(raw) != sha:
            raise ValueError(f'Archived original differs: {raw}')
        jobs.append(dict(row=dict(source=raw.relative_to(ROOT).as_posix(), sourceHash=sha,
            model=model, series='MH', catalogDimensions=pump.get('dimensions', {})), state=str(out),
            identity={key: pump[key] for key in ('id', 'manufacturer', 'series', 'model', 'execution', 'article', 'power', 'frequencyHz')}))
    assert len(jobs) == (len(args.only) if args.only else 8)
    report = out / 'measurements.json'
    initial = read(report) if report.exists() else []
    results = {r['article']: r for r in initial}
    errors = []
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        futures = {pool.submit(prepare_variant, job):job['row']['model'] for job in jobs}
        for future in as_completed(futures):
            try:
                row = future.result()
            except Exception as error:
                errors.append(f"{futures[future]}: {error}")
                print(errors[-1], flush=True)
                continue
            results[row['article']] = row
            print(row['execution'], row['profile']['bounds'], row['openings'], flush=True)
    report.write_text(json.dumps(sorted(results.values(),key=lambda r:r['article']), ensure_ascii=False, indent=2)+'\n',
                      encoding='utf-8')
    print(f'Written {len(results)} verified models to {report}', flush=True)
    if errors:
        raise ValueError('; '.join(errors))


if __name__ == '__main__':
    main()
