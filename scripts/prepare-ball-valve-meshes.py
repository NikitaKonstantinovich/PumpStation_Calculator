"""Publish reviewed LD Pride ball-valve display meshes with cadmpeg 0.6.6."""
import argparse
import json
from pathlib import Path

from native_display_models import publish_reviewed_display


FRONTEND = Path(__file__).resolve().parents[1]
BALL_VALVES = Path("Equipment/Valves/3D/Шаровые")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, type=Path, help="Installation root containing Equipment")
    parser.add_argument("--cadmpeg", required=True, type=Path)
    parser.add_argument("--output", type=Path, default=FRONTEND / "public/model-assets")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    root, cadmpeg = args.root.resolve(), args.cadmpeg.resolve()
    folder = (root / BALL_VALVES).resolve()
    rows = json.loads((FRONTEND / "data/threaded-line-mounts.json").read_bytes())
    for row in rows:
        relative = Path(row.get("cadPath", ""))
        if relative.parent != BALL_VALVES or relative.suffix.lower() != ".sldprt":
            continue
        source = (root / relative).resolve()
        if source.parent != folder:
            raise ValueError(f"CAD source outside the ball valve library: {relative}")
        publish_reviewed_display(source, args.output, cadmpeg, row["meshHash"], row["stlSha256"], row["bounds"])


if __name__ == "__main__":
    main()
