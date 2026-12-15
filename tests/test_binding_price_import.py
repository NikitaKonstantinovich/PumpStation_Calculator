import importlib.util
import unittest
from pathlib import Path

from openpyxl import Workbook


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("binding_import", ROOT / "scripts/import-binding-catalog.py")
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class BindingPriceTests(unittest.TestCase):
    def test_reducer_dimensions_are_not_prices(self):
        for family in ("Переходы эксцентрические стальные, Сталь 20", "Переходы концентрические нержавеющие, AISI304"):
            with self.subTest(family=family):
                sheet = Workbook().active
                sheet.merge_cells("D1:I1")
                sheet["D1"] = family
                sheet.append([None] * 3 + ["Диаметр, мм", "Диаметр меньший, мм", "Толщина 1, мм",
                                           "Толщина 2, мм", "Наименование", "Цена, ₽/шт"])
                sheet.append([None] * 3 + [26.9, 21.3, 2, 2, "Переход", 398])
                row = MODULE.parse_tables(sheet, sheet, {}, "переходы")[0]["records"][0]
                self.assertEqual([field["value"] for field in row["fields"][:4]], [26.9, 21.3, 2, 2])
                self.assertEqual(row["prices"], [
                    {"label": family + " / Цена, ₽/шт", "amount": 398, "currency": "RUB", "sourceColumn": "I"}
                ])

    def test_price_variants_keep_their_full_labels_units_and_source_columns(self):
        fields = [
            {"column": "B", "headerPath": ["Цены", "Диаметр, мм"], "value": 21.3},
            {"column": "C", "headerPath": ["PN16", "Цена, ₽"], "value": "3 960,00"},
            {"column": "D", "headerPath": ["AISI304", "Цена, ₽/м.п."], "value": 230.942232},
            {"column": "E", "headerPath": ["Стоимость работ, ₽"], "value": 100},
            {"column": "F", "headerPath": ["Цена, ₽"], "value": "-"},
        ]
        prices = MODULE.rebuild_prices(fields)
        self.assertEqual([(p["sourceColumn"], p["label"], p["amount"]) for p in prices], [
            ("C", "PN16 / Цена, ₽", 3960), ("D", "AISI304 / Цена, ₽/м.п.", 230.942232),
            ("E", "Стоимость работ, ₽", 100),
        ])


if __name__ == "__main__":
    unittest.main()
