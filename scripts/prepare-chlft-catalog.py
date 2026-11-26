"""Prepare CNP CHLF(T) from the original November 2026 retail workbook and selector snapshot."""
import argparse
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path
import re
from xml.etree.ElementTree import fromstring
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
CATALOG = ROOT / "data/pump-catalog"

# CHL_27082025.pdf, printed pp. 27–29. In each table slash-separated
# dimensions are ordered three-phase / single-phase. L1 is overall length.
# Columns: model size, L1, D, H, L3, inlet axis height, outlet face height, mass.
MEASUREMENTS = """
2-20   305     141     215/230 84  110 182 9
2-30   323     141     215/230 102 110 182 10
2-40   341     141     215/230 120 110 182 11
2-50   359     141     215/230 138 110 182 12
2-60   422     151/161 225/245 156 110 182 15
4-20   329     141     215/230 102 110 182 10
4-30   356     141     215/230 129 110 182 11
4-40   416     151/161 225/245 156 110 182 14
4-50   455     151/161 225/245 183 110 182 16
4-60   482     151/161 225/245 210 110 182 17
8-10   395     151/161 230/265 108 118 228 17
8-20   395     151/161 230/265 108 118 228 17
8-30   425     151/161 230/265 138 118 228 19
8-40   490     171/176 240/270 168 118 228 22
8-50   520     171/176 240/270 198 118 228 25
12-10  375/375 151/161 230/265 108 117 227 18
12-20  375/395 151/161 230/265 108 117 227 19
12-30  445/456 171/176 240/270 138 118 228 28
12-40  475/486 171/176 240/270 168 118 228 30
12-50  561/    197/    259/    198 128 238 36
15-10  400/420 151/161 230/265 126 117 227 19
15-20  440/451 171/176 240/270 126 118 228 27
15-30  554/    197/    259/    171 128 238 34
15-40  595/    213/    270/    216 120 230 41
20-10  400/420 151/161 230/265 126 117 227 19
20-20  440/451 171/176 240/270 126 118 228 27
20-30  547/    213/    270/    171 120 230 40
20-40  592/    213/    270/    216 120 230 42
"""

# L2 from the inlet face to the first row of bolt holes, in the same table order.
FIRST_ROWS = {
    "2": [87, 105, 123, 141, 159], "4": [105, 132, 162, 188, 213],
    "8": [128, 128, 158, 188, 218], "12": [125, 125, 155, 185, 215],
    "15": [150, 150, 195, 336], "20": [150, 150, 291, 336],
}
# Axial suction port and vertical discharge port from the same drawings.
PORTS = {"2": ("G1", "G1"), "4": ("G1 1/4", "G1"),
         "8": ("G1 1/2", "G1 1/4"), "12": ("G1 1/2", "G1 1/2"),
         "15": ("G2", "G2"), "20": ("G2", "G2")}
LARGE_FEET = {"15-40", "20-30", "20-40"}

# Q (m³/h) and H (m) transcribed from the labelled tables on pp. 18–23.
FLOWS = {
    "2": [0.5, 1, 1.5, 2, 2.5, 3, 3.5], "4": list(range(1, 8)), "8": list(range(5, 12)),
    "12": list(range(7, 17)), "15": [8, 10, 12, 14, 15, 16, 18, 20, 22], "20": list(range(10, 29, 2)),
}
HEADS = """
2-20   19 18 16.5 15 13 10 7.5
2-30   28 26.5 24.5 22 19 15.5 12
2-40   36 34.5 33 29 25 20.5 16
2-50   45.5 43 40 36 31.5 26.5 20.5
2-60   53.5 51 48 44 39 32 24
4-20   19 18 17 15 12.5 10 8
4-30   28 27 26 23.5 20.5 17 13
4-40   37.5 36 34 31 27 23 19
4-50   47 45 42.5 39 34 29 23
4-60   56 54 51 47 41.5 35.5 28
8-10   10 9.5 9.3 9 8 7.5 7
8-20   20 19.5 19 18 17 15.5 14
8-30   29.5 29 28 27 25 23 21
8-40   39 38 37 35 33 30.5 27.5
8-50   51 49.5 47.5 45 42.5 39.5 36
12-10  11.5 11.2 11 10.5 10 9.5 9 8 7 6
12-20  23 22.5 22 21.5 20.5 19.5 18.5 17 15.5 13
12-30  35 34.5 33.5 32.5 31 29.5 28 26 23.5 20
12-40  47 46 45 43.5 41.5 39.5 37.5 35 31.5 27.5
12-50  60 58 56.5 55 52.5 50 47 44 40 35
15-10  12 11 10.5 9.5 9 8.5 7.5 6.5 6
15-20  24.5 24 23 22 21 20.5 19 18 16
15-30  38 37 35.5 34 33 32 30 28 25
15-40  51 50 48 46 45 43 40 37 33
20-10  13.5 13 12.5 12 11 10 9 8 7 6
20-20  27 26.5 25.5 25 23.5 22 20.5 18.5 17 14.5
20-30  39.5 39 38 37.5 35.5 34 31.5 29 26 23
20-40  53 52 51 50 48.5 46.5 43 40 36 32.5
"""


def technical_sizes():
    sizes = {}
    first_rows = {family: iter(values) for family, values in FIRST_ROWS.items()}
    for line in MEASUREMENTS.strip().splitlines():
        size, length, diameter, height, axis_distance, inlet, outlet, mass = line.split()
        phase_sizes = {}
        for index, key in enumerate(("threePhase", "singlePhase")):
            values = [value.split("/")[index] if "/" in value else value for value in (length, diameter, height)]
            if all(values):
                phase_sizes[key] = dict(zip(("lengthMm", "motorDiameterMm", "heightMm"), map(int, values)))
        foot = (170, 221, 140, 190, 12) if size in LARGE_FEET else (160, 130, 138, 108, 9)
        phase_sizes.update(zip(("baseLengthMm", "baseWidthMm", "holePitchLengthMm", "holePitchWidthMm", "holeDiameterMm"), foot))
        series = size.split("-")[0]
        phase_sizes.update(holeCount=4, firstRowFromInletMm=next(first_rows[series]), inletAxisHeightMm=int(inlet),
                           outletFaceHeightMm=int(outlet), inletToOutletAxisMm=int(axis_distance))
        if "singlePhase" in phase_sizes:
            # K is given for the single-phase motor only. It is measured from its shaft axis.
            phase_sizes["singlePhase"]["terminalBoxOffsetMm"] = 62 if int(diameter.split("/")[0]) == 141 else 91
        sizes[size] = {"weightKg": int(mass), "maxWorkingPressureBar": 10, "inletConnection": PORTS[series][0],
                       "outletConnection": PORTS[series][1], "dimensions": phase_sizes}
    return sizes


def reviewed_base_fasteners(rows, model, dimensions, source_hash):
    """Use only the STEP base measurement whose four bores match this catalogue drawing."""
    matches = [r for r in rows if r["manufacturer"] == "CNP" and r["series"] == "CHLF"
               and r["evidence"]["kind"] == "horizontal_step_mount"
               and r["evidence"]["scope"] in {"mounting_base_only_catalogue_grid_bore_and_axis_height_match",
                                              "base_only_grid_and_bore_crosschecked_with_catalogue"}
               and r["evidence"]["sha256"] == source_hash
               and Path(r["evidence"]["path"]).name == model + "__INLET_ZERO_Z_UP.step"]
    if not matches:
        raise ValueError(f"No reviewed STEP base for {model}")
    result = set()
    for row in matches:
        mounting = row["mounting"]
        assert mounting["verified"] and mounting["cad"]["sourceHash"] == source_hash
        holes = mounting["holes"]
        assert len(holes) == dimensions["holeCount"] == 4
        assert all(h["diameterMm"] == dimensions["holeDiameterMm"] for h in holes)
        for axis, key in (("x", "holePitchWidthMm"), ("y", "holePitchLengthMm")):
            coordinates = sorted({round(h[axis], 3) for h in holes})
            assert len(coordinates) == 2 and abs(coordinates[1] - coordinates[0] - dimensions[key]) < 0.01
        assert len({(round(h["x"], 3), round(h["y"], 3)) for h in holes}) == 4
        assert 0 < mounting["boltDiameterMm"] < dimensions["holeDiameterMm"] and mounting["clampHeightMm"] > 0
        result.add((mounting["boltDiameterMm"], mounting["clampHeightMm"]))
    assert len(result) == 1
    bolt, clamp = result.pop()
    return {"boltDiameterMm": bolt, "clampHeightMm": clamp}


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def read_retail_workbook(path):
    # The workbook edition identifies its effective date and VAT basis even if
    # the downloaded file has been renamed. Prices below come from the cells.
    digest = sha256(path.read_bytes()).hexdigest()
    if digest != "47326b9a6f7b126fdd57863581d2fa3f63e14c12ee8ca11e6a3f46529480fa3a":
        raise ValueError("Expected the CNP retail workbook effective 2026-11-01; verify the edition and tax basis before importing a new release")
    sheet_name = "CHLF(T)"
    with ZipFile(path) as package:
        strings = ["".join(si.itertext()) for si in fromstring(package.read("xl/sharedStrings.xml"))]
        workbook = fromstring(package.read("xl/workbook.xml"))
        sheet = next(s for s in workbook.findall(".//{*}sheet") if s.get("name") == sheet_name)
        rel_id = sheet.attrib["{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"]
        relations = fromstring(package.read("xl/_rels/workbook.xml.rels"))
        target = next(r.attrib["Target"] for r in relations if r.get("Id") == rel_id)
        worksheet = fromstring(package.read(target.lstrip("/") if target.startswith("/") else "xl/" + target))

    rows = []
    temperature = None
    for row in worksheet.findall(".//{*}sheetData/{*}row"):
        number = int(row.attrib["r"])
        cells = {}
        for cell in row.findall("{*}c"):
            raw = cell.findtext("{*}v")
            if raw is not None:
                value = strings[int(raw)] if cell.get("t") == "s" else raw
                cells[cell.attrib["r"].removesuffix(str(number))] = value
        if cells.get("A") == "Модель":
            temperature = {"Стандартное температурное исполнение": "standard",
                           "Высокотемпературное исполнение": "high"}[cells["B"]]
        if cells.get("B") == "Артикул":
            assert cells["C"] == cells["F"] == "USD" and cells["E"] == "Артикул"
        model = cells.get("A", "")
        if not re.fullmatch(r"CHLFT\d+-\d+", model):
            continue
        assert temperature and cells.get("H")
        for phase, code_col, price_col in [(3, "B", "C"), (1, "E", "F")]:
            code = cells.get(code_col, "")
            if code in ("", "-"):
                assert price_col not in cells
                continue
            rows.append({"sheet": sheet_name, "model": model, "article": code, "phase": phase, "temperature": temperature,
                         "powerKw": float(cells["H"]), "priceUsd": float(cells[price_col]), "priceCell": f"{price_col}{number}"})
    return {"sourceFile": path.name, "sha256": digest, "sheet": sheet_name, "currency": "USD",
            "vatIncluded": True, "dateFromFileName": "2026-11-01", "rows": rows}


def build(price_source, selector, destination):
    retail = read_retail_workbook(price_source) if price_source.suffix.lower() == ".xlsx" else read_json(price_source)
    snapshot = read_json(selector)
    selected_ids = defaultdict(set)
    selector_rows = {row["id"]: row for row in snapshot}
    for row in snapshot:
        article = re.search(r"\b(CHLFT\d+-\d+[A-Z]+)\b", row["name"])
        if article:
            selected_ids[(article[1], row["power"])].add(row["id"])

    sizes = technical_sizes()
    offers = defaultdict(list)
    for row in retail["rows"]:
        if row["sheet"] != "CHLF(T)":
            continue
        suffix = ("LS" if row["phase"] == 3 else "LD") + ("WPC" if row["temperature"] == "standard" else "WPR")
        assert row["model"].startswith("CHLFT") and row["article"] == row["model"] + suffix
        assert row["priceUsd"] > 0 and row["powerKw"] > 0
        offer = {key: row[key] for key in ("article", "phase", "temperature", "powerKw", "priceUsd", "priceCell")}
        ids = selected_ids.get((row["article"], row["powerKw"]), set())
        if len(ids) == 1:
            offer["onlineId"] = next(iter(ids))
        offers[row["model"].removeprefix("CHLFT")].append(offer)

    legacy = {row["model"].removeprefix("CHLF(T)"): row for row in read_json(CATALOG / "legacy-pumps.json")
              if row["manufacturer"] == "CNP" and row["series"] == "CHLF(T)"}
    heads = {size: list(map(float, values)) for size, *values in (line.split() for line in HEADS.strip().splitlines())}
    profiles = read_json(ROOT / "public/model-assets/manifest.json")["profiles"]
    spacing = read_json(ROOT / "data/pump-spacing-cad.json")["rows"]
    reviewed_bases = read_json(ROOT / "data/horizontal-frame-mounts.json")["rows"]
    assert sizes.keys() == offers.keys() == legacy.keys() == heads.keys()
    models = []
    for size, physical in sizes.items():
        pump = legacy[size]
        model = {key: pump[key] for key in ("id", "model", "group", "power", "nominalFlow")}
        family = size.split("-")[0]
        flows = FLOWS[family]
        curve = list(zip(flows, heads[size], strict=True))
        curve_page = 18 + list(FLOWS).index(family)
        rated_head = dict(curve)[model["nominalFlow"]]
        measured = [selector_rows[o["onlineId"]] for o in offers[size] if "onlineId" in o]
        assert measured and all((r["nominalFlow"], r["ratedHead"]) == (model["nominalFlow"], rated_head) for r in measured)
        efficiencies = {r["efficiency"] for r in measured}
        assert len(efficiencies) == 1 and None not in efficiencies
        profile = profiles[pump["id"]]
        assert Path(profile["source"]).name == pump["model"] + "__INLET_ZERO_Z_UP.step"
        assert re.fullmatch("[a-f0-9]{64}", profile["sourceHash"])
        edges = [r for r in spacing if r["legacyId"] == pump["id"] and r["manufacturer"] == "CNP" and r["powerKw"] == model["power"]
                 and r["outputSha256"] == profile["sourceHash"] and Path(r["source"]).stem == model["model"]]
        assert len(edges) == 1
        model["spacingReference"] = {key: edges[0][key] for key in ("leftMm", "rightMm", "source")}
        model.update(minFlow=flows[0], maxFlow=flows[-1], minHead=min(heads[size]), maxHead=max(heads[size]),
                     curve=curve, ratedHead=rated_head, efficiency=efficiencies.pop(),
                     source=f"CHL_27082025.pdf, таблица характеристик {pump['model'].split('-')[0]}, стр. {curve_page}",
                     page=27 + list(FLOWS).index(family) // 2, referenceStepHash=profile["sourceHash"])
        model.update(physical, offers=offers[size])
        model["baseFasteners"] = reviewed_base_fasteners(reviewed_bases, model["model"], model["dimensions"], profile["sourceHash"])
        assert sum(o["phase"] == 3 and o["temperature"] == "standard" for o in model["offers"]) == 1
        assert len({(o["phase"], o["temperature"]) for o in model["offers"]}) == len(model["offers"])
        assert model["power"] == next(o["powerKw"] for o in model["offers"] if o["phase"] == 3 and o["temperature"] == "standard")
        assert ("singlePhase" in model["dimensions"]) == any(o["phase"] == 1 for o in model["offers"])
        models.append(model)
    assert len(models) == 28 and sum(len(model["offers"]) for model in models) == 102
    source = {
        "file": retail["sourceFile"], "sha256": retail["sha256"], "sheet": "CHLF(T)",
        "date": retail["dateFromFileName"], "currency": retail["currency"], "vatIncluded": retail["vatIncluded"],
        "hydraulics": {"file": "CHL_27082025.pdf", "pages": [18, 19, 20, 21, 22, 23], "series": "CHLF(T)",
                       "note": "CHLF(T)4: в таблице на стр. 19 второй столбец ошибочно подписан 7. Расход 2 м³/ч проверен по графикам всех пяти моделей на той же странице."},
        "technical": {"file": "CHL_27082025.pdf", "sha256": "6da6c00e977273e36cff6db6c233ac7365baddc01165746fbbb4636c42a813ee",
                      "pages": [4, 5, 7, 8, 27, 28, 29], "retailRange": "A7:A15", "frequencyHz": 50,
                      "speedRpm": 2900, "efficiencyClass": "IE3", "protectionClass": "IP55", "insulationClass": "F",
                      "inletOutletMaterial": "Чугун HT200", "wettedPartsMaterial": "Нержавеющая сталь SS304",
                      "temperatureC": {"min": -15, "standardMax": 70, "highMax": 105, "ambientMax": 40},
                      "voltageV": {"singlePhase": "1×220 В", "threePhaseUpTo3Kw": "3×220/380 В", "threePhaseAbove3Kw": "3×380 В"}},
        "selector": {"file": "database/cnp-online-audit/online-rows.json", "sha256": sha256(selector.read_bytes()).hexdigest()},
    }
    destination.write_text(json.dumps({"source": source, "models": models}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("price_source", type=Path, help="Original November 2026 CNP retail XLSX, or its extracted price-rows JSON")
    cli.add_argument("selector", type=Path, help="Manufacturer selector snapshot database/cnp-online-audit/online-rows.json")
    cli.add_argument("--output", type=Path, default=CATALOG / "chlft.json")
    args = cli.parse_args()
    build(args.price_source, args.selector, args.output)
