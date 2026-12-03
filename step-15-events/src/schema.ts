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

// One line for each table: its comment, how many rows the caller's company has
// in it, and whether row-level security is on. pg_class is the catalog's list
// of tables: relrowsecurity says the policies are on, relforcerowsecurity that
// they hold the table's owner too.
const TABLES_SQL = TABLES.map(
  (name) => `
  select '${name}' as table_name,
         obj_description('public.${name}'::regclass) as description,
         (select count(*) from ${name} where org_id = $1)::int as rows,
         (select case when t.relforcerowsecurity then 'forced' when t.relrowsecurity then 'on' else 'off' end
          from pg_class t where t.oid = 'public.${name}'::regclass) as row_level_security`,
).join("\n  union all");

// pg_policies lists the row-level security policies: who each one is for, and
// the two tests it runs on a row.
const POLICIES_SQL = `
  select tablename                    as table_name,
         policyname                   as name,
         array_to_string(roles, ', ') as applies_to,
         cmd                          as command,
         coalesce(qual, '')           as using_rule,
         coalesce(with_check, '')     as check_rule
  from pg_policies
  where schemaname = 'public' and tablename in (${TABLE_LIST})
  order by tablename, policyname`;

/** The statements here that have no company in them. They read the catalog, which holds no company's data. */
export const CATALOG_QUERIES = [COLUMNS_SQL, RULES_SQL, POLICIES_SQL];

/** Every query in this file, by name (see ORDER_QUERIES in orders.ts). */
export const SCHEMA_QUERIES = { TABLES_SQL, COLUMNS_SQL, RULES_SQL, POLICIES_SQL };

export type TableDescription = {
  name: string;
  description: string;
  rowsInYourCompany: number;
  columns: { name: string; type: string; required: boolean; description: string | null }[];
  primaryKey: string;
  foreignKeys: string[];
  uniqueRules: string[];
  checks: string[];
  rowLevelSecurity: string;
  policies: string[];
};

const text = (cell: Cell | undefined): string => (cell === null || cell === undefined ? "" : String(cell));

/** Reads the design from the catalog, with the row counts of one company. */
export async function describeSchema(db: Database, orgId: string): Promise<TableDescription[]> {
  // Four questions to the database. They share one connection, which answers
  // them one after another.
  const [tables, columns, rules, policies] = await Promise.all([
    db(TABLES_SQL, [orgId]),
    db(COLUMNS_SQL),
    db(RULES_SQL),
    db(POLICIES_SQL),
  ]);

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
      rowLevelSecurity: text(table.row_level_security),
      policies: policies.rows
        .filter((policy) => policy.table_name === name)
        .map(
          (policy) =>
            `${text(policy.name)}, for ${text(policy.applies_to)}, ${text(policy.command)}: USING ${text(policy.using_rule)} WITH CHECK ${text(policy.check_rule)}`,
        ),
    };
  });
}

/** What the design is for, in words. Returned with the tables, so the model can explain it. */
export const DESIGN_NOTES = [
  "The tables are in third normal form: each fact is stored once, in the table of the thing it describes. A customer's city is in customers, not on every order.",
  "Every table starts its primary key with org_id, the company that owns the row, and every foreign key includes it. So a row can only point at a row of the same company.",
  "order_items.unit_price is a copy on purpose. The product's price today is in products.list_price. The price that was charged on an order must stay the same when the list price changes later.",
  "Row-level security is forced on every table. The database itself shows the server a row only when its org_id equals the company that was set for the current transaction, and it refuses to write a row for any other company. With no company set, a query sees nothing.",
  "The server connects as stockroom_server, a database user that may read these five tables and add orders. It cannot change or delete a row, cannot change a table and cannot skip row-level security.",
];
