-- Purchased unions have one family per construction and one row per orderable size.
-- The stable equipment IDs also identify the existing CAD and saved-project references.
CREATE TABLE IF NOT EXISTS threaded_union_families (
  code TEXT PRIMARY KEY NOT NULL,
  brand TEXT,
  series TEXT,
  material TEXT,
  finish TEXT,
  seal_material TEXT,
  thread_standard TEXT,
  pump_end TEXT NOT NULL CHECK (pump_end IN ('НР','ВР')),
  pipe_end TEXT NOT NULL CHECK (pipe_end IN ('НР','ВР')),
  product_source TEXT NOT NULL,
  passport TEXT,
  price_label TEXT NOT NULL,
  mass_kind TEXT NOT NULL CHECK (mass_kind IN ('catalog','analogue')),
  mass_reference TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS threaded_union_variants (
  id TEXT PRIMARY KEY NOT NULL,
  family_code TEXT NOT NULL REFERENCES threaded_union_families(code),
  dn INTEGER NOT NULL CHECK (dn > 0),
  pn INTEGER NOT NULL CHECK (pn > 0),
  article TEXT,
  thread TEXT,
  length_mm REAL CHECK (length_mm > 0),
  mass_kg REAL CHECK (mass_kg > 0),
  mass_note TEXT,
  price_kopecks INTEGER CHECK (price_kopecks >= 0),
  UNIQUE (family_code, article)
) STRICT;

INSERT INTO threaded_union_families
  (code, brand, series, material, finish, seal_material, thread_standard, pump_end, pipe_end, product_source, passport, price_label, mass_kind, mass_reference)
VALUES
  ('gappo-nickel', 'Gappo', NULL, NULL, 'Никелированное', NULL, NULL, 'НР', 'НР', 'Таблица пользователя', NULL, 'Цена из таблицы пользователя', 'analogue',
   'https://www.gappohome.ru/upload/iblock/983/jqsk59eyfgc3est28h3sto1bw82alge7/%D0%A4%D0%B8%D1%82%D0%B8%D0%BD%D0%B3%D0%B8%20%D1%80%D0%B5%D0%B7%D1%8C%D0%B1%D0%BE%D0%B2%D1%8B%D0%B5%20%281%29.pdf'),
  ('stainless', NULL, NULL, 'Нержавеющая сталь', NULL, NULL, NULL, 'НР', 'НР', 'Таблица пользователя', NULL, 'Цена из таблицы пользователя', 'analogue',
   'https://rusevrosteel.ru/amerikanka-nr-nr'),
  ('valtec-341', 'VALTEC', 'VTr.341.N', 'Латунь CW617N', 'Никелированное', 'EPDM', 'ГОСТ 6357-81', 'НР', 'ВР',
   'https://valtec.ru/catalog/rezbovye_i_remontnye_soedineniya_dlya_truboprovodov/rezbovye_fitingi/fiting_rezbovoj_sgon_razemnyj_vtr341n.html',
   'https://valtec.ru/document/technical/VTr.098-340-340C-341-728-0924.pdf', 'Цена рекомендованная VALTEC (13.11.2026)', 'catalog',
   'Технический каталог VALTEC, с. 139. https://valtec.ru/document/TechCat_compressed.pdf')
ON CONFLICT(code) DO NOTHING;

INSERT INTO threaded_union_variants
  (id, family_code, dn, pn, article, thread, length_mm, mass_kg, mass_note, price_kopecks)
VALUES
  ('suction-table:union-25', 'gappo-nickel', 25, 16, NULL, NULL, NULL, 0.232, 'Паспорт GAPPO, с. 19, никелированная НР–НР G2227.06. Артикул поставляемого изделия неизвестен.', 65514),
  ('suction-table:union-32', 'gappo-nickel', 32, 16, NULL, NULL, NULL, 0.390, 'Паспорт GAPPO, с. 18, латунная НР–НР G1227.07 той же резьбы. Артикул поставляемого изделия неизвестен.', 122366),
  ('suction-table:union-40', 'gappo-nickel', 40, 16, NULL, NULL, NULL, 0.490, 'Паспорт GAPPO, с. 18, латунная НР–НР G1227.08 той же резьбы. Артикул поставляемого изделия неизвестен.', 151280),
  ('suction-table:union-50', 'stainless', 50, 16, NULL, NULL, NULL, 0.900, 'Аналог РУСЕВРОСТАЛЬ из AISI 304/316, НР–НР 2″ с коническим уплотнением. Артикул, уплотнение и стандарт резьбы поставляемого изделия неизвестны.', 238144),
  ('suction-table:union-valtec-15', 'valtec-341', 15, 40, 'VTr.341.N.0004', 'G1/2',   44, 0.092, NULL, 33100),
  ('suction-table:union-valtec-20', 'valtec-341', 20, 40, 'VTr.341.N.0005', 'G3/4',   50, 0.146, NULL, 54300),
  ('suction-table:union-valtec-25', 'valtec-341', 25, 40, 'VTr.341.N.0006', 'G1',     60, 0.276, NULL, 106000),
  ('suction-table:union-valtec-32', 'valtec-341', 32, 25, 'VTr.341.N.0007', 'G1 1/4', 67, 0.424, NULL, 163500),
  ('suction-table:union-valtec-40', 'valtec-341', 40, 25, 'VTr.341.N.0008', 'G1 1/2', 78, 0.588, NULL, 233400),
  ('suction-table:union-valtec-50', 'valtec-341', 50, 25, 'VTr.341.N.0009', 'G2',     98, 1.331, NULL, 510100)
ON CONFLICT(id) DO NOTHING;

CREATE VIEW IF NOT EXISTS threaded_union_cards AS
SELECT v.id, v.dn, v.pn, v.article, v.thread, v.length_mm, v.mass_kg, v.mass_note, v.price_kopecks,
       f.brand, f.series, f.material, f.finish, f.seal_material, f.thread_standard, f.pump_end, f.pipe_end,
       f.product_source, f.passport, f.price_label, f.mass_kind, f.mass_reference
FROM threaded_union_variants v JOIN threaded_union_families f ON f.code = v.family_code;
