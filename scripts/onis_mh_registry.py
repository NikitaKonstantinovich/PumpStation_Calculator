"""Build the ONIS MH display/export registry independently of frame drilling data."""
import argparse
import json
from pathlib import Path


def write_registry(app, measurements, prepared):
    models = {}
    for pump in sorted(measurements, key=lambda row: row['id']):
        assert (pump['manufacturer'], pump['series'], pump['voltageV'], pump['frequencyHz']) == ('ONIS', 'MH', 380, 50)
        source = pump['profile']
        profile = {key: source[key] for key in ('source', 'sourceHash', 'meshUrl', 'meshHash', 'bounds', 'units', 'ports', 'warnings')}
        if len(pump['openings']) != 4:
            profile['warnings'] = [*profile['warnings'], 'Монтажная плита и четыре сквозных крепления исполнения по STEP не подтверждены.']
        profile.update(pumpId=pump['id'], key=f"pump:{pump['id']}", mapping='catalogue_prepared_step')
        entry = {key: pump[key] for key in ('manufacturer', 'series', 'model', 'execution', 'article', 'frequencyHz')}
        models[pump['id']] = dict(entry, powerKw=pump['power'], scope='variant_step', profile=profile)
    assert {m['execution'] for m in models.values()} == {f'MH {family}-{stage}' for family in (15, 20) for stage in range(1, 5)}

    # Saved projects from the bundled catalogue use nu-* IDs and omit execution and frequency.
    # Bind only its documented 380 V models with the same article, designation and motor.
    by_identity = {(m['article'], m['model'], m['powerKw']): id_ for id_, m in (prepared | models).items()
                   if m['manufacturer'] == 'ONIS' and m['series'] == 'MH' and m['frequencyHz'] == 50 and m['execution'] == m['model']}
    legacy = json.loads((app / 'public/pumps.json').read_bytes())
    aliases = {p['id']: by_identity[(p['article'], p['model'], p['power'])] for p in legacy
               if p['manufacturer'] == 'ONIS' and p['series'] == 'MH' and p['voltage'] == '380'
               and (p['article'], p['model'], p['power']) in by_identity}
    assert len(aliases) == len(set(aliases.values())) and set(models).issubset(aliases.values())
    registry = {'version': 1, 'models': models, 'legacyIds': dict(sorted(aliases.items()))}
    (app / 'data/onis-mh-factory-models.json').write_text(json.dumps(registry, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('measurements', type=Path, help='measurements.json produced by prepare-onis-mh-cad.py')
    app = Path(__file__).resolve().parents[1]
    prepared = json.loads((app / 'data/prepared-pump-cad-models.json').read_bytes())['models']
    write_registry(app, json.loads(parser.parse_args().measurements.read_bytes()), prepared)
