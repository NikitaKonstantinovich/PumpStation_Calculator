import type { ComponentField, ComponentPrice } from "./component-database-types";

// D1 supplies fieldKey/variant/priceUnit. Workbook snapshots and supplementary
// products use the same names without rewriting their source cells or formulas.
type Field = ComponentField & { fieldKey?: string; variant?: string | null };
type Quote = ComponentPrice & { sourceColumn?: string; priceUnit?: string | null; variant?: string | null };
const aliases = new Map([
  ["Давление", "PN"], ["Название", "Наименование"], ["Вес, кг", "Масса, кг"],
  ["Вес 1 кг/метр", "Линейная масса, кг/м"], ["Масса 1 м, кг", "Линейная масса, кг/м"],
  ["Масса, кг/м", "Линейная масса, кг/м"],
]);

export function familyMaterial(family: string) {
  // Some 12Х18Н10Т flanges are assigned to the AISI304 calculation group.
  const match = family.match(/AISI\s*304L?|12Х18Н10Т|(?:Сталь\s*|Ст\.?\s*)20(?!\d)/i)?.[0];
  if (!match) return;
  return /^Ст/i.test(match) ? "Ст20" : match.toUpperCase().replace(/\s/g, "");
}

function variantFor(catalog: string, path: string[]) {
  if (catalog === "обратные-клапаны") return path.slice(-3, -1).join(" / ");
  if (["затворы", "задвижки", "компенсаторы"].includes(catalog)) return path.at(-2);
}

export function quoteUnit(catalog: string, quote: Quote) {
  if (quote.priceUnit !== undefined) return quote.priceUnit;
  const label = quote.label.split(" / ").at(-1) ?? "";
  if (/Цена 1 тонн|\/т$/i.test(label)) return "т";
  if (/Цена 1 кг|\/кг$/i.test(label)) return "кг";
  if (/Цена м,|\/м(?:\.п\.)?$/i.test(label)) return "м";
  if (/\/100\s*шт/i.test(label)) return "100шт";
  if (/за комплект/i.test(label)) return "компл.";
  if (/\/шт/i.test(label)) return "шт.";
  if (catalog === "работы" || catalog.startsWith("control:")) return null;
  return "шт.";
}

export function quoteCurrency(catalog: string, quote: Quote) {
  const unit = quoteUnit(catalog, quote);
  return (quote.currency === "RUB" ? "₽" : quote.currency) + (unit ? "/" + unit : "");
}

function qualified(label: string, variant?: string | null) {
  return variant ? variant + " / " + label : label;
}

export function quoteLabel(catalog: string, quote: Quote) {
  return qualified("Цена, " + quoteCurrency(catalog, quote), quote.variant ?? variantFor(catalog, quote.label.split(" / ")));
}

// Older immutable snapshots can still contain numbers parsed as prices from
// the word «эксцентрические». Do not modify the snapshot or its checksum.
export function isDimensionQuote(catalog: string, quote: Quote) {
  return catalog === "переходы" && /(?:^| \/ )(?:Диаметр(?: меньший)?|Толщина [12]), мм$/i.test(quote.label);
}

export function catalogFieldLabel(catalog: string, field: Field) {
  const label = field.headerPath.at(-1)?.trim() || field.column;
  const key = field.fieldKey ?? aliases.get(label) ?? label;
  const variant = field.variant ?? (label === "Вес, кг" && catalog === "компенсаторы" ? variantFor(catalog, field.headerPath) : undefined);
  return qualified(key, variant);
}

// Preserve all raw fields for inspection, CAD matching and saved graphs. Only
// the searchable scalar columns are shared across families. An actual quote
// takes precedence over its cached formula cell, even after a price update.
export function catalogValues(catalog: string, family: string, fields: Field[], prices: Quote[]) {
  const values: Record<string, unknown> = {};
  const adopted = (field: Field) => /^MASS_KG(?:_PER_M)?(?:$|:)/.test(field.column);
  const masses = new Set(fields.filter(adopted).map(field => catalogFieldLabel(catalog, field)));
  function add(key: string, value: unknown, source: string) {
    if (Object.hasOwn(values, key)) {
      if (values[key] === value) return;
      key += " [" + source + "]";
    }
    Object.defineProperty(values, key, {value, enumerable:true, configurable:true, writable:true});
  }
  for (const field of fields) {
    const label = field.headerPath.at(-1)?.trim() ?? "";
    // The source might contain "–" or a stale number in an unquoted price cell.
    if (/^Цена(?:,| 1 (?:тонн|кг)| м,| за комплект,)/i.test(label)) continue;
    const key = catalogFieldLabel(catalog, field);
    add(masses.has(key) && !adopted(field) ? "Исходное значение / " + key : key, field.value, field.column);
  }
  const material = familyMaterial(family);
  if (material && !Object.hasOwn(values, "Материал")) values["Материал"] = material;
  for (const price of prices) {
    if (!isDimensionQuote(catalog, price)) add(quoteLabel(catalog,price), price.amount, price.sourceColumn ?? price.label);
  }
  return values;
}
