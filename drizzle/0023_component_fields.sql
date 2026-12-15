-- Only remove spurious quotes that are exact copies of a reducer dimension.
-- The original typed cells, formula references and source coordinates stay intact.
DELETE FROM component_prices
WHERE id IN (
  SELECT p.id FROM component_prices p
  JOIN components c ON c.id=p.component_id
  JOIN component_families f ON f.id=c.family_id
  JOIN component_catalogs cat ON cat.id=f.catalog_id
  JOIN attribute_definitions a ON a.family_id=f.id AND a.source_column=p.source_column
  JOIN component_attribute_values v ON v.component_id=c.id AND v.attribute_definition_id=a.id
  WHERE cat.source_id='переходы'
    AND a.label IN ('Диаметр, мм','Диаметр меньший, мм','Толщина 1, мм','Толщина 2, мм')
    AND substr(p.label,-length(' / '||a.label))=' / '||a.label
    AND p.amount_microunits=round(v.numeric_value*p.scale)
);
--> statement-breakpoint
-- Family headings are source metadata. Only retain headings that distinguish
-- simultaneous variants within a SKU (e.g. two actuators or three PN ratings).
CREATE VIEW IF NOT EXISTS component_field_definitions AS
SELECT a.*,
  CASE a.label
    WHEN 'Давление' THEN 'PN'
    WHEN 'Название' THEN 'Наименование'
    WHEN 'Вес, кг' THEN 'Масса, кг'
    WHEN 'Вес 1 кг/метр' THEN 'Линейная масса, кг/м'
    WHEN 'Масса 1 м, кг' THEN 'Линейная масса, кг/м'
    WHEN 'Масса, кг/м' THEN 'Линейная масса, кг/м'
    WHEN 'Цена 1 тонн, ₽' THEN 'Цена, ₽/т'
    WHEN 'Цена 1 кг, ₽' THEN 'Цена, ₽/кг'
    WHEN 'Цена м, ₽' THEN 'Цена, ₽/м'
    WHEN 'Цена, ₽/м.п.' THEN 'Цена, ₽/м'
    WHEN 'Цена, ₽/шт' THEN 'Цена, ₽/шт.'
    WHEN 'Цена, ₽' THEN CASE WHEN cat.source_id='работы' THEN a.label ELSE 'Цена, ₽/шт.' END
    ELSE a.label
  END AS field_key,
  CASE
    WHEN cat.source_id IN ('затворы','задвижки','компенсаторы') AND a.label IN ('Цена, ₽','Вес, кг')
      THEN json_extract(a.header_path_json,'$[#-2]')
    WHEN cat.source_id='обратные-клапаны' AND a.label='Цена, ₽'
      THEN CASE WHEN json_array_length(a.header_path_json)>2 THEN json_extract(a.header_path_json,'$[#-3]')||' / ' ELSE '' END
        ||json_extract(a.header_path_json,'$[#-2]')
  END AS variant
FROM attribute_definitions a
JOIN component_families f ON f.id=a.family_id
JOIN component_catalogs cat ON cat.id=f.catalog_id;
--> statement-breakpoint
-- Some supplier quotes have no workbook cell. Currency, unit and execution
-- remain independent, including when a source only supplied a per-piece quote.
CREATE VIEW IF NOT EXISTS component_catalog_prices AS
SELECT p.*,a.variant,
  CASE
    WHEN p.label LIKE '%Цена 1 тонн, ₽' OR p.label LIKE '%₽/т' THEN 'т'
    WHEN p.label LIKE '%Цена 1 кг, ₽' OR p.label LIKE '%₽/кг' THEN 'кг'
    WHEN p.label LIKE '%Цена м, ₽' OR p.label LIKE '%₽/м' OR p.label LIKE '%₽/м.п.' THEN 'м'
    WHEN p.label LIKE '%₽/100шт%' THEN '100шт'
    WHEN p.label LIKE '%за комплект, ₽' THEN 'компл.'
    WHEN cat.source_id='работы' AND p.label NOT LIKE '%/шт%' THEN NULL
    ELSE 'шт.'
  END AS price_unit
FROM component_prices p
JOIN components c ON c.id=p.component_id
JOIN component_families f ON f.id=c.family_id
JOIN component_catalogs cat ON cat.id=f.catalog_id
LEFT JOIN component_field_definitions a ON a.family_id=c.family_id AND a.source_column=p.source_column;
--> statement-breakpoint
-- One set of typed columns across pipe families. Prices always come from the
-- current quote (with its own scale), never from a cached workbook formula.
CREATE VIEW IF NOT EXISTS component_pipe_specs AS
WITH sizes AS (
  SELECT c.id AS component_id,c.source_id,cat.import_id,c.is_active,f.title AS family,
    coalesce(max(CASE WHEN a.field_key='Материал' THEN v.text_value END),
      CASE WHEN f.title LIKE '%AISI304%' THEN 'AISI304' WHEN f.title LIKE '%Сталь 20%' THEN 'Ст20' END) AS material,
    max(CASE WHEN a.field_key='DN' THEN coalesce(v.numeric_value,v.text_value) END) AS dn,
    max(CASE WHEN a.field_key='PN' THEN coalesce(v.numeric_value,v.text_value) END) AS pn,
    max(CASE WHEN a.field_key='Диаметр, мм' THEN v.numeric_value END) AS outer_diameter_mm,
    max(CASE WHEN a.field_key='Толщина, мм' THEN v.numeric_value END) AS wall_thickness_mm,
    max(CASE WHEN a.field_key='Линейная масса, кг/м' THEN v.numeric_value END) AS mass_kg_per_m
  FROM component_catalogs cat JOIN component_families f ON f.catalog_id=cat.id
  JOIN components c ON c.family_id=f.id
  LEFT JOIN component_attribute_values v ON v.component_id=c.id
  LEFT JOIN component_field_definitions a ON a.id=v.attribute_definition_id
  WHERE cat.source_id='трубы' GROUP BY c.id
)
SELECT s.*,
  CASE WHEN count(CASE WHEN p.price_unit='м' THEN 1 END)=1 THEN max(CASE WHEN p.price_unit='м' THEN 1.0*p.amount_microunits/p.scale END) END AS price_rub_per_m,
  CASE WHEN count(CASE WHEN p.price_unit='кг' THEN 1 END)=1 THEN max(CASE WHEN p.price_unit='кг' THEN 1.0*p.amount_microunits/p.scale END) END AS price_rub_per_kg,
  CASE WHEN count(CASE WHEN p.price_unit='т' THEN 1 END)=1 THEN max(CASE WHEN p.price_unit='т' THEN 1.0*p.amount_microunits/p.scale END) END AS price_rub_per_t
FROM sizes s LEFT JOIN component_catalog_prices p ON p.component_id=s.component_id AND p.currency='RUB'
GROUP BY s.component_id;
