"""Publish reviewed check-valve display meshes with cadmpeg 0.6.6."""
import argparse
import json
from pathlib import Path

from native_display_models import publish_reviewed_display


FRONTEND = Path(__file__).resolve().parents[1]
CHECK_VALVES = Path("Equipment/Valves/3D/Обратные")


def reviewed_models(root):
    mounts = json.loads((FRONTEND / "data/threaded-line-mounts.json").read_bytes())
    for row in mounts:
        if row["equipmentId"].startswith("suction-table:check-library-"):
            yield row["cadPath"], row["meshHash"], row["stlSha256"], row["bounds"]
    reviewed = json.loads((FRONTEND / "data/check-valve-models.json").read_bytes())["rows"]
    manual = root / "Equipment/native-display-library.json"
    if manual.is_file():
        reviewed.extend(row for row in json.loads(manual.read_bytes())["models"] if CHECK_VALVES in Path(row["source"]).parents)
    for row in reviewed:
        yield row["source"], row["sourceHash"], row["meshHash"], row["bounds"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, type=Path, help="Installation root containing Equipment")
    parser.add_argument("--cadmpeg", required=True, type=Path)
    parser.add_argument("--output", type=Path, default=FRONTEND / "public/model-assets")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    root, cadmpeg = args.root.resolve(), args.cadmpeg.resolve()
    folder = (root / CHECK_VALVES).resolve()
    for relative, source_hash, mesh_hash, bounds in reviewed_models(root):
        source = (root / relative).resolve()
        if source.suffix.lower() != ".sldprt" or not source.is_relative_to(folder):
            raise ValueError(f"CAD source outside the check valve library: {relative}")
        publish_reviewed_display(source, args.output, cadmpeg, source_hash, mesh_hash, bounds)


if __name__ == "__main__":
    main()
