// Describes the sales tables, by asking the database itself.
//
// Postgres keeps a description of every table, column and rule in tables of
// its own, called the catalog. Reading the catalog means this description can
// never fall behind the real design: change a migration, and the answer changes.

import type { Database } from "./db";
import type { Cell } from "./results";

/** The five tables of the design. These names are fixed here and are never input. */
const TABLES = ["categories", "customers", "products", "orders", "order_items"] as const;
const TABLE_LIST = TABLES.map((name) => `'${name}'`).join(", ");

// information_schema.columns lists the columns of every table the caller may
// read. col_description returns the comment a migration wrote on a column.
const COLUMNS_SQL = `
  select c.table_name                                         as table_name,
         c.column_name                                        as column_name,
         c.data_type                                          as type,
         case when c.is_nullable = 'NO' then 'yes' else 'no' end as required,
         col_description(format('public.%I', c.table_name)::regclass, c.ordinal_position::int) as description
  from information_schema.columns c
  where c.table_schema = 'public' and c.table_name in (${TABLE_LIST})
  order by c.table_name, c.ordinal_position`;

// pg_constraint holds the rules: p is a primary key, f a foreign key, u a
// unique rule and c a check. pg_get_constraintdef writes a rule out as SQL.
const RULES_SQL = `
  select t.relname                     as table_name,
         con.contype::text             as kind,
         pg_get_constraintdef(con.oid) as rule
  from pg_constraint con
  join pg_class t     on t.oid = con.conrelid
  join pg_namespace n on n.oid = t.relnamespace
  where n.nspname = 'public'
    and t.relname in (${TABLE_LIST})
    and con.contype in ('p', 'f', 'u', 'c')
  order by t.relname, con.contype, con.conname`;

// One line for each table: its comment, and how many rows the caller's company has in it.
const TABLES_SQL = TABLES.map(
  (name) => `
  select '${name}' as table_name,
         obj_description('public.${name}'::regclass, 'pg_class') as description,
         (select count(*) from ${name} where org_id = $1)::int as rows`,
).join("\n  union all");

export type TableDescription = {
  name: string;
  description: string;
  rowsInYourCompany: number;
  columns: { name: string; type: string; required: boolean; description: string | null }[];
  primaryKey: string;
  foreignKeys: string[];
  uniqueRules: string[];
  checks: string[];
};

const text = (cell: Cell | undefined): string => (cell === null || cell === undefined ? "" : String(cell));

/** Reads the design from the catalog, with the row counts of one company. */
export async function describeSchema(db: Database, orgId: string): Promise<TableDescription[]> {
  // Three questions to the database, asked at the same time.
  const [tables, columns, rules] = await Promise.all([db(TABLES_SQL, [orgId]), db(COLUMNS_SQL), db(RULES_SQL)]);

  return tables.rows.map((table) => {
    const name = text(table.table_name);
    const rulesOf = (kind: string) =>
      rules.rows.filter((rule) => rule.table_name === name && rule.kind === kind).map((rule) => text(rule.rule));

    return {
      name,
      description: text(table.description),
      rowsInYourCompany: Number(table.rows ?? 0),
      columns: columns.rows
        .filter((column) => column.table_name === name)
        .map((column) => ({
          name: text(column.column_name),
          type: text(column.type),
          required: column.required === "yes",
          description: column.description === null ? null : text(column.description),
        })),
      primaryKey: rulesOf("p")[0] ?? "",
      foreignKeys: rulesOf("f"),
      uniqueRules: rulesOf("u"),
      checks: rulesOf("c"),
    };
  });
}

/** What the design is for, in words. Returned with the tables, so the model can explain it. */
export const DESIGN_NOTES = [
  "The tables are in third normal form: each fact is stored once, in the table of the thing it describes. A customer's city is in customers, not on every order.",
  "Every table starts its primary key with org_id, the company that owns the row, and every foreign key includes it. So a row can only point at a row of the same company.",
  "order_items.unit_price is a copy on purpose. The product's price today is in products.list_price. The price that was charged on an order must stay the same when the list price changes later.",
  "The tables were made from a flat spreadsheet, staging.flat_sales, which repeats the customer and the product on every row. The compare_designs tool shows what that repetition did to the data.",
];
