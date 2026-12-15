"""Prepare the reviewed nipple display meshes with cadmpeg 0.6.6."""
import argparse
import json
from pathlib import Path
from native_display_models import publish_reviewed_display


FRONTEND = Path(__file__).resolve().parents[1]
NIPPLE_FOLDER = Path("Equipment/Fittings/3D/Ниппели")


def reviewed_models(root):
    mounts = json.loads((FRONTEND / "data/threaded-line-mounts.json").read_bytes())
    for row in mounts:
        if "cadPath" in row:
            yield row["cadPath"], row["meshHash"], row["stlSha256"], row["bounds"]
    native_index = root / "Equipment/native-display-library.json"
    if native_index.is_file():
        for row in json.loads(native_index.read_bytes())["models"]:
            yield row["source"], row["sourceHash"], row["meshHash"], row["bounds"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, type=Path, help="Installation root containing Equipment")
    parser.add_argument("--cadmpeg", required=True, type=Path)
    parser.add_argument("--output", type=Path, default=FRONTEND / "public/model-assets")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    root = args.root.resolve()
    folder = (root / NIPPLE_FOLDER).resolve()
    for relative, source_hash, mesh_hash, bounds in reviewed_models(root):
        relative = Path(relative)
        if relative.parent != NIPPLE_FOLDER or relative.suffix.lower() != ".sldprt":
            continue
        source = (root / relative).resolve()
        if source.parent != folder:
            raise ValueError(f"CAD source outside the nipple library: {relative}")
        publish_reviewed_display(source, args.output, args.cadmpeg.resolve(), source_hash, mesh_hash, bounds)


if __name__ == "__main__":
    main()
