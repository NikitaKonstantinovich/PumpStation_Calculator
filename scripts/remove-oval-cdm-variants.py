"""Remove the reviewed CNP CDM oval executions from the operational catalogue."""
import argparse
import json
import sqlite3
from pathlib import Path


def migrate(database, backup):
    reviewed = json.loads((Path(__file__).resolve().parents[1] / "data/prepared-pump-cad-models.json").read_text(encoding="utf-8"))
    expected = {v for v in reviewed["nonRoundVariantIds"] if v.startswith("CNP:CDM:")}
    if len(expected) != 93:
        raise ValueError("Unexpected reviewed CDM oval registry")
    uri = database.resolve().as_uri()
    db = sqlite3.connect(uri + ("?mode=rw" if backup else "?mode=ro"), uri=True, timeout=15)
    try:
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("BEGIN IMMEDIATE" if backup else "BEGIN")
        db.execute("""CREATE TEMP TABLE removed AS SELECT DISTINCT v.id
          FROM variants v JOIN models m ON m.id=v.model_id JOIN ports p ON p.variant_id=v.id
          WHERE m.series_id='CNP:CDM' AND p.connection_type='oval_flange'""")
        ids = {r[0] for r in db.execute("SELECT id FROM removed")}
        remaining = {r[0] for r in db.execute("SELECT id FROM variants")}
        if not ids and expected.isdisjoint(remaining):
            print("No reviewed oval CDM executions remain.")
            return
        if ids != expected or db.execute("""SELECT COUNT(*) FROM ports WHERE variant_id IN (SELECT id FROM removed)
          AND connection_code='Y' AND connection_type='oval_flange' AND side IN ('inlet','outlet')""").fetchone()[0] != 2 * len(ids):
            raise ValueError("Variant IDs or port identities differ from the reviewed catalogue")
        if list(db.execute("PRAGMA foreign_key_check")):
            raise ValueError("Foreign keys already inconsistent")
        tables = ["motor_ratings", "variant_cad_candidates", "review_issues", "variant_operating_limits",
                  "pressure_ratings", "variant_identifiers", "ports", "motor_configurations"]
        counts = {t:db.execute(f"SELECT COUNT(*) FROM {t} WHERE variant_id IN (SELECT id FROM removed)").fetchone()[0] for t in tables}
        # A future catalogue may contain additional facts. Report those before deleting their owner.
        for name, in db.execute("SELECT name FROM sqlite_master WHERE type='table'"):
            table = '"'+name.replace('"','""')+'"'
            if name not in tables and any(c[1]=="variant_id" for c in db.execute(f"PRAGMA table_info({table})")):
                if db.execute(f"SELECT 1 FROM {table} WHERE variant_id IN (SELECT id FROM removed) LIMIT 1").fetchone():
                    raise ValueError("Unreviewed dependent records in "+name)
        before = len(remaining)
        if backup:
            with backup.open("xb"):
                pass
            with sqlite3.connect(uri+"?mode=ro",uri=True) as reader, sqlite3.connect(backup) as dest:
                reader.backup(dest)
                if dest.execute("PRAGMA quick_check").fetchone() != ("ok",) or dest.execute("SELECT COUNT(*) FROM variants").fetchone()[0]!=before:
                    raise ValueError("Backup verification failed")
            for table in tables:
                db.execute(f"DELETE FROM {table} WHERE variant_id IN (SELECT id FROM removed)")
            db.execute("DELETE FROM variants WHERE id IN (SELECT id FROM removed)")
            if {r[0] for r in db.execute("SELECT id FROM variants")} != remaining-ids:
                raise ValueError("Unexpected change to other catalogue identities")
            if list(db.execute("PRAGMA foreign_key_check")) or db.execute("PRAGMA quick_check").fetchone()!=("ok",):
                raise ValueError("Catalogue integrity check failed")
            db.commit()
        print(json.dumps(dict(applied=bool(backup),variants=len(ids),totalBefore=before,totalAfter=before-len(ids),dependentRows=counts)))
    finally:
        db.close()


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database",type=Path)
    parser.add_argument("--backup",type=Path,help="Apply transaction after making a new SQLite backup at this path")
    options=parser.parse_args()
    migrate(options.database, options.backup)
