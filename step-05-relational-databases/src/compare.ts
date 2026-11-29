// Asks the same question of the flat spreadsheet and of the tidy tables, and
// shows where the two answers differ.
//
// The flat table, staging.flat_sales, repeats each customer and each product
// on every row. This file makes the cost of that visible: the same question
// gets a different, wrong answer from it.

import type { Database } from "./db";
import type { Cell, Table } from "./results";

/**
 * The flat table keeps quantity and price as text, and a few cells hold two
 * values, such as '4, 16'. Those rows cannot be added up, so the flat queries
 * can only count the rows where both cells hold one number.
 */
const ONE_NUMBER_EACH = "quantity ~ '^[0-9]+$' and unit_price ~ '^[0-9]+(\\.[0-9]+)?$'";
const FLAT_TOTAL = "quantity::int * unit_price::numeric";

const UNREADABLE_ROWS_SQL = `
  select count(*)::int as rows
  from staging.flat_sales
  where org_id = $1 and not (${ONE_NUMBER_EACH})`;

type Comparison = {
  title: string;
  /** Told to the model, so it can choose the right comparison. */
  shows: string;
  /** True when the comparison adds up money, which the flat table cannot do for every row. */
  addsUpMoney: boolean;
  flatSql: string;
  normalizedSql: string;
  /** Why the two answers differ, in words. */
  why: string;
};

export const COMPARISONS = {
  customer_cities: {
    title: "Which city is each customer in?",
    shows: "A customer with two different cities in the flat table (an update anomaly).",
    addsUpMoney: false,
    // A customer is known by their email, in the sheet and in the tables.
    // Two shops may share a name, so each row is named "name <email>".
    flatSql: `
      select max(customer_name) || ' <' || customer_email || '>'             as customer,
             string_agg(distinct customer_city, ', ' order by customer_city) as cities,
             count(distinct customer_city)::int                              as number_of_cities
      from staging.flat_sales
      where org_id = $1
      group by customer_email
      order by customer`,
    normalizedSql: `
      select name || ' <' || email || '>' as customer, city as cities, 1 as number_of_cities
      from customers
      where org_id = $1
      order by customer`,
    why: "The flat table writes the customer's city again on every row. When a customer moved, only the newer rows got the new city, so the table now holds both and cannot say which is right. The customers table stores the city once, so there is one answer.",
  },

  revenue_by_product: {
    title: "How much did each product bring in?",
    shows: "One product counted as two because of a second spelling, and sales that could not be counted at all.",
    addsUpMoney: true,
    flatSql: `
      select product_name as product, sum(${FLAT_TOTAL})::float8 as revenue
      from staging.flat_sales
      where org_id = $1 and ${ONE_NUMBER_EACH}
      group by product_name
      order by product`,
    normalizedSql: `
      select p.name as product, sum(i.quantity * i.unit_price)::float8 as revenue
      from order_items i
      join products p on p.org_id = i.org_id and p.product_id = i.product_id
      where i.org_id = $1
      group by p.name
      order by product`,
    why: "The flat table types the product's name on every row, so one product spelled two ways is counted as two products. Rows that hold two products in one cell cannot be added up, so their sales are missing. The products table stores each product once, and every order line points at it.",
  },

  revenue_by_category: {
    title: "How much did each category bring in?",
    shows: "One category split in two by a second spelling.",
    addsUpMoney: true,
    flatSql: `
      select category, sum(${FLAT_TOTAL})::float8 as revenue
      from staging.flat_sales
      where org_id = $1 and ${ONE_NUMBER_EACH}
      group by category
      order by category`,
    normalizedSql: `
      select c.name as category, sum(i.quantity * i.unit_price)::float8 as revenue
      from order_items i
      join products p   on p.org_id = i.org_id and p.product_id = i.product_id
      join categories c on c.org_id = p.org_id and c.category_id = p.category_id
      where i.org_id = $1
      group by c.name
      order by category`,
    why: "The flat table types the category's name on every row, so the same category was typed two ways and its sales were split. The categories table stores each name once, and a product points at it.",
  },

  total_revenue: {
    title: "What is the total revenue?",
    shows: "A total that is too low, because some rows could not be counted.",
    addsUpMoney: true,
    // "having count(*) > 0" returns no row at all for a company with no
    // sales. A total of 0 would look like an answer, and there is none.
    flatSql: `
      select 'all sales' as what, sum(${FLAT_TOTAL})::float8 as revenue
      from staging.flat_sales
      where org_id = $1 and ${ONE_NUMBER_EACH}
      having count(*) > 0`,
    normalizedSql: `
      select 'all sales' as what, sum(i.quantity * i.unit_price)::float8 as revenue
      from order_items i
      where i.org_id = $1
      having count(*) > 0`,
    why: "A few rows of the flat table hold two products in one cell. Their quantity and price are lists, not numbers, so they cannot be multiplied and the total leaves them out. In first normal form every cell holds one value, so every sale is counted.",
  },
} as const satisfies Record<string, Comparison>;

export type ComparisonName = keyof typeof COMPARISONS;
export const COMPARISON_NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];

export type ComparisonResult = {
  flat: Table;
  normalized: Table;
  rowsTheFlatTableCouldNotCount: number;
  differences: string[];
};

const show = (cell: Cell | undefined): string =>
  typeof cell === "number" ? cell.toLocaleString("en-US") : String(cell ?? "-");

/** The values of a row after its first column, as one line of text. */
function rest(table: Table, row: Record<string, Cell>): string {
  return table.columns
    .slice(1)
    .map((column) => `${column} ${show(row[column])}`)
    .join(", ");
}

/**
 * Lists where two answers differ. The first column of each table names the
 * thing a row is about (a customer, a product), so rows are matched on it.
 */
export function differencesBetween(flat: Table, normalized: Table): string[] {
  const keyOf = (table: Table, row: Record<string, Cell>) => show(row[table.columns[0] ?? ""]);
  const flatRows = new Map(flat.rows.map((row) => [keyOf(flat, row), row]));
  const normalizedRows = new Map(normalized.rows.map((row) => [keyOf(normalized, row), row]));

  const differences: string[] = [];
  for (const [key, row] of flatRows) {
    const other = normalizedRows.get(key);
    if (!other) {
      differences.push(`Only in the flat table: ${key} (${rest(flat, row)}).`);
    } else if (rest(flat, row) !== rest(normalized, other)) {
      differences.push(`${key}: the flat table says ${rest(flat, row)}; the tidy tables say ${rest(normalized, other)}.`);
    }
  }
  for (const [key, row] of normalizedRows) {
    if (!flatRows.has(key)) differences.push(`Only in the tidy tables: ${key} (${rest(normalized, row)}).`);
  }
  return differences;
}

/** Runs one comparison for one company. */
export async function compare(db: Database, orgId: string, name: ComparisonName): Promise<ComparisonResult> {
  const comparison: Comparison = COMPARISONS[name];
  const [flat, normalized, unreadable] = await Promise.all([
    db(comparison.flatSql, [orgId]),
    db(comparison.normalizedSql, [orgId]),
    db(UNREADABLE_ROWS_SQL, [orgId]),
  ]);

  return {
    flat,
    normalized,
    // Only a comparison that adds up money is hurt by cells that hold two values.
    rowsTheFlatTableCouldNotCount: comparison.addsUpMoney ? Number(unreadable.rows[0]?.rows ?? 0) : 0,
    differences: differencesBetween(flat, normalized),
  };
}
