// The role check: reads the rights of every role, table and policy from the
// database's own catalog, and lists everything that is not as it must be.
//
// Row-level security only holds if several things are true at once: the
// server's user cannot skip it, every table with company data is locked, the
// policies say what they should, and nothing offers a way around them (a
// function or a view that runs with its owner's rights, or TRUNCATE). "We set
// it up carefully" is not proof, so this file asks the database.
//
// It does not know which database it talks to. "npm run db:check-roles" gives
// it a Neon branch, and the tests give it the Postgres that runs inside them,
// so the same check runs on every test run.

/** The few things the check needs from a database connection. */
export type CatalogDatabase = {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
};

/** The database user the Worker connects as (see db/migrations/0001_roles_and_base.sql). */
export const SERVER_ROLE = "stockroom_server";

/** What every policy must say, as Postgres writes it back. */
export const TENANT_RULE = "(org_id = current_setting('app.tenant_id'::text, true))";

/** Everything the server's user may do. Anything else it can do is a problem. No table gets DELETE. */
export const SERVER_MAY: Record<string, string> = {
  // A company's own settings and playbook. A manager's tool call replaces the row.
  "public.company_settings": "INSERT, SELECT, UPDATE",
  "public.company_playbooks": "INSERT, SELECT, UPDATE",
  // Who did what. Only ever added to: the server can neither change nor
  // delete a row, so nobody can make it cover its own tracks.
  "public.audit_log": "INSERT, SELECT",
  // The catalogue. A category is added with the first product under it; a
  // manager's tool call adds or changes a supplier or a product.
  "public.categories": "INSERT, SELECT",
  "public.suppliers": "INSERT, SELECT, UPDATE",
  "public.products": "INSERT, SELECT, UPDATE",
  // A purchase order is added, and later approved or cancelled: UPDATE is
  // given on those fields only (see db/migrations/0002_inventory.sql). Its
  // lines are added once and never changed.
  "public.purchase_orders": "INSERT, SELECT, UPDATE",
  "public.purchase_order_lines": "INSERT, SELECT",
  // The stock ledger. Only ever added to: a mistake is put right by another movement.
  "public.stock_movements": "INSERT, SELECT",
  "public.stock_movement_lines": "INSERT, SELECT",
  // The low-stock alerts (release 1.1.0). An alert is added with the stock
  // change that caused it. Afterwards the server writes what became of its
  // email: UPDATE is given on those fields only (see
  // db/migrations/0005_stock_alerts.sql).
  "public.stock_alerts": "INSERT, SELECT, UPDATE",
  // What each company pays for. Stripe's webhook sets a company's plan and notes its session as completed;
  // an event is noted once and never changed.
  "public.company_plans": "INSERT, SELECT, UPDATE",
  "public.checkout_sessions": "INSERT, SELECT, UPDATE",
  "public.stripe_events": "INSERT, SELECT",
};

/**
 * Where the server's user may change some columns of a table, and no others.
 *
 * A purchase order is added once. Afterwards the server writes who approved
 * or cancelled it, and nothing else: not its supplier, its day or its number.
 * SERVER_MAY cannot say that, because there a right on one column and a
 * right on the whole table both read "UPDATE". So the columns are listed
 * here, and each table's are read one by one.
 */
export const SERVER_MAY_CHANGE_ONLY: Record<string, readonly string[]> = {
  "public.purchase_orders": ["approval_kind", "approval_limit", "approved_at", "approved_by", "cancel_reason", "cancelled_at", "cancelled_by"],
  // An alert's product, figures and time stay as they were written: only what became of its email is added.
  "public.stock_alerts": ["email", "email_note", "email_to", "emailed_at"],
};

/**
 * The only SECURITY DEFINER functions the server's user may run (see ARCHITECTURE.md rule 1).
 *
 * Stripe's webhook arrives with no signed-in company, so row-level security hides every row from it. Each of these
 * returns, for one Stripe id, the single company the server itself recorded it for, and nothing else: one text value,
 * or null when there is not exactly one. Each must have exactly this body (spaces and capitals aside), a fixed
 * search_path, and be STABLE: a function that does more, or reads another column, is reported like any other.
 */
export const NARROW_LOOKUPS: Record<string, string> = {
  "public.billing_company_of_session":
    "select case when count(*) = 1 then min(org_id) end from public.checkout_sessions where stripe_session_id = session_id",
  "public.billing_company_of_subscription":
    "select case when count(*) = 1 then min(org_id) end from public.company_plans where stripe_subscription_id = subscription_id",
};

/** A function's body, the way the check compares it: lower case, single spaces, no semicolon at the end. */
export const bodyOf = (source: string) => source.toLowerCase().replace(/\s+/g, " ").replace(/;\s*$/, "").trim();

export type RoleCheck = {
  /** Everything that is wrong. Empty when the database is set up as it must be. */
  problems: string[];
  /** Every role that can skip row-level security. The server's user must not be among them. */
  canSkipRowLevelSecurity: string[];
  /** Every table that holds company data: the ones with an org_id column. */
  companyTables: string[];
};

// Postgres keeps its own tables in schemas whose names start with "pg_", and
// in information_schema. Everything else was made by somebody.
const NOT_POSTGRES_ITSELF = "n.nspname <> 'information_schema' and n.nspname !~ '^pg_'";

const ROLES_SQL = `
  select r.rolname        as name,
         r.rolsuper       as superuser,
         r.rolbypassrls   as bypass,
         r.rolcreaterole  as createrole,
         r.rolcreatedb    as createdb,
         r.rolreplication as replication,
         coalesce((select string_agg(g.rolname, ', ' order by g.rolname)
                   from pg_auth_members m
                   join pg_roles g on g.oid = m.roleid
                   where m.member = r.oid), '') as member_of
  from pg_roles r
  where r.rolname !~ '^pg_'
  order by r.rolname`;

const COMPANY_TABLES_SQL = `
  select n.nspname || '.' || c.relname as name,
         c.relrowsecurity               as enabled,
         c.relforcerowsecurity          as forced,
         pg_get_userbyid(c.relowner)    as owner,
         has_table_privilege(c.relowner, c.oid, 'TRUNCATE') as owner_may_truncate
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p') and ${NOT_POSTGRES_ITSELF}
    and exists (select 1 from pg_attribute a
                where a.attrelid = c.oid and a.attname = 'org_id' and not a.attisdropped)
  order by 1`;

// Every table, view and materialized view the server's user may touch, and how.
// A right can also be given on single columns of a table. That counts too,
// which is what has_any_column_privilege is for.
const SERVER_REACH_SQL = `
  select n.nspname || '.' || c.relname                    as name,
         c.relkind::text                                  as kind,
         coalesce(array_to_string(c.reloptions, ','), '') as options,
         string_agg(p.privilege, ', ' order by p.privilege) as privileges
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) as p(privilege)
  where c.relkind in ('r', 'p', 'v', 'm', 'f') and ${NOT_POSTGRES_ITSELF}
    and case when p.privilege in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
             then has_any_column_privilege($1, c.oid, p.privilege)
             else has_table_privilege($1, c.oid, p.privilege) end
  group by 1, 2, 3
  order by 1`;

// The columns of one table that the server's user may change, whether the
// right was given on the column itself or on the whole table.
const CHANGEABLE_COLUMNS_SQL = `
  select coalesce(string_agg(a.attname, ', ' order by a.attname), '') as columns
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
  where n.nspname || '.' || c.relname = $2
    and has_column_privilege($1, c.oid, a.attnum, 'UPDATE')`;

const POLICIES_SQL = `
  select schemaname || '.' || tablename as table_name,
         policyname                     as name,
         permissive                     as permissive,
         array_to_string(roles, ', ')   as roles,
         cmd                            as command,
         coalesce(qual, '')             as using_rule,
         coalesce(with_check, '')       as check_rule
  from pg_policies
  order by 1, 2`;

const KEYS_SQL = `
  select n.nspname || '.' || c.relname as table_name,
         con.contype::text             as kind,
         pg_get_constraintdef(con.oid) as rule
  from pg_constraint con
  join pg_class c     on c.oid = con.conrelid
  join pg_namespace n on n.oid = c.relnamespace
  where con.contype in ('p', 'u', 'f') and ${NOT_POSTGRES_ITSELF}
  order by 1, 2, 3`;

// A SECURITY DEFINER function runs with the rights of the role that owns it,
// whoever calls it. One written by an owner that skips row-level security
// skips it too.
const DEFINER_FUNCTIONS_SQL = `
  select n.nspname || '.' || p.proname                              as name,
         p.prosrc                                                    as body,
         p.provolatile::text                                         as volatility,
         format_type(p.prorettype, null)                             as returns,
         coalesce(array_to_string(p.proconfig, ','), '')             as settings,
         has_function_privilege('public', p.oid, 'EXECUTE')          as anyone_may_run
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where p.prosecdef and ${NOT_POSTGRES_ITSELF}
    and has_function_privilege($1, p.oid, 'EXECUTE')
  order by 1`;

// A unique index is a key too, also when it was not written as a constraint.
const LOOSE_UNIQUE_INDEXES_SQL = `
  select n.nspname || '.' || c.relname  as table_name,
         i.relname                      as name,
         coalesce((select a.attname from pg_attribute a
                   where a.attrelid = c.oid and a.attnum = x.indkey[0]), '') as first_column
  from pg_index x
  join pg_class c     on c.oid = x.indrelid
  join pg_class i     on i.oid = x.indexrelid
  join pg_namespace n on n.oid = c.relnamespace
  where x.indisunique and ${NOT_POSTGRES_ITSELF}
    and not exists (select 1 from pg_constraint con where con.conindid = x.indexrelid)
  order by 1, 2`;

// A value kept for a role or a database is set on every new connection. One
// for app.tenant_id would give "no company set" a company after all.
const STORED_SETTINGS_SQL = `
  select coalesce(r.rolname, 'every role')     as role_name,
         coalesce(d.datname, 'every database') as database_name,
         setting                               as setting
  from pg_db_role_setting s
  left join pg_roles r    on r.oid = s.setrole
  left join pg_database d on d.oid = s.setdatabase
  cross join unnest(s.setconfig) as setting
  where s.setdatabase = 0 or d.datname = current_database()
  order by 1, 2, 3`;

const SEQUENCES_SQL = `
  select n.nspname || '.' || c.relname as name
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where c.relkind = 'S' and ${NOT_POSTGRES_ITSELF}
    and (has_sequence_privilege($1, c.oid, 'USAGE')
      or has_sequence_privilege($1, c.oid, 'SELECT')
      or has_sequence_privilege($1, c.oid, 'UPDATE'))
  order by 1`;

const TEMPORARY_TABLES_SQL = "select has_database_privilege($1, current_database(), 'TEMPORARY') as allowed";

const SCHEMAS_SQL = `
  select n.nspname                                as name,
         has_schema_privilege($1, n.oid, 'USAGE')  as may_use,
         has_schema_privilege($1, n.oid, 'CREATE') as may_create
  from pg_namespace n
  where ${NOT_POSTGRES_ITSELF}
  order by 1`;

type Row = Record<string, unknown>;
const text = (value: unknown): string => (value === null || value === undefined ? "" : String(value));

/** Runs every check and returns what it found. */
export async function checkRoles(db: CatalogDatabase): Promise<RoleCheck> {
  const rows = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows as Row[];
  const problems: string[] = [];

  // 1. Who can skip row-level security, and is the server's user one of them?
  const roles = await rows(ROLES_SQL);
  const canSkipRowLevelSecurity = roles.filter((role) => role.superuser || role.bypass).map((role) => text(role.name));
  const server = roles.find((role) => role.name === SERVER_ROLE);
  if (!server) {
    return { problems: [`The role ${SERVER_ROLE} does not exist.`], canSkipRowLevelSecurity, companyTables: [] };
  }
  for (const [right, meaning] of [
    ["superuser", "is a superuser"],
    ["bypass", "may skip row-level security (BYPASSRLS)"],
    ["createrole", "may create roles"],
    ["createdb", "may create databases"],
    ["replication", "may copy the whole database (REPLICATION)"],
  ] as const) {
    if (server[right]) problems.push(`${SERVER_ROLE} ${meaning}.`);
  }
  // A member of a role can become that role, with everything it may do.
  if (server.member_of) problems.push(`${SERVER_ROLE} is a member of ${text(server.member_of)}. It must be a member of nothing.`);

  // 2. Every table with company data is locked, and nobody may empty it.
  const tables = await rows(COMPANY_TABLES_SQL);
  const companyTables = tables.map((table) => text(table.name));
  for (const table of tables) {
    if (!table.enabled) problems.push(`${text(table.name)} has no row-level security.`);
    else if (!table.forced) problems.push(`${text(table.name)} has row-level security, but it is not forced.`);
    if (table.owner === SERVER_ROLE) problems.push(`${text(table.name)} is owned by ${SERVER_ROLE}.`);
    if (table.owner_may_truncate) problems.push(`${text(table.owner)}, the owner, may TRUNCATE ${text(table.name)}.`);
  }

  // 3. The server's user may do exactly what is listed in SERVER_MAY.
  const reach = await rows(SERVER_REACH_SQL, [SERVER_ROLE]);
  for (const thing of reach) {
    const name = text(thing.name);
    const privileges = text(thing.privileges);
    if (thing.kind === "m") {
      problems.push(`${SERVER_ROLE} may read the materialized view ${name}. A materialized view is a copy that no policy guards.`);
    } else if (thing.kind === "v" && !/security_invoker=(true|on)/.test(text(thing.options))) {
      problems.push(`${SERVER_ROLE} may read the view ${name}, which is not security_invoker, so it reads with its owner's rights.`);
    } else if (SERVER_MAY[name] !== privileges) {
      problems.push(`${SERVER_ROLE} may ${privileges} on ${name}. It should have ${SERVER_MAY[name] ?? "nothing"}.`);
    }
  }
  for (const [name, privileges] of Object.entries(SERVER_MAY)) {
    if (!reach.some((thing) => thing.name === name)) problems.push(`${SERVER_ROLE} has no rights on ${name}. It should have ${privileges}.`);
  }
  //    And where it may change only some columns of a table, it may change exactly those.
  for (const [name, columns] of Object.entries(SERVER_MAY_CHANGE_ONLY)) {
    const [found] = await rows(CHANGEABLE_COLUMNS_SQL, [SERVER_ROLE, name]);
    const may = String(found?.columns ?? "");
    const should = [...columns].sort().join(", ");
    if (may !== should) problems.push(`${SERVER_ROLE} may change these columns of ${name}: ${may || "(none)"}. It should be able to change only: ${should}.`);
  }

  // 4. Every policy says the same thing, for the server's user only. Policies
  //    add up, so one loose policy opens the table whatever the others say.
  const policies = await rows(POLICIES_SQL);
  for (const policy of policies) {
    const where = `The policy ${text(policy.name)} on ${text(policy.table_name)}`;
    if (policy.roles !== SERVER_ROLE) problems.push(`${where} applies to ${text(policy.roles)}. It should apply to ${SERVER_ROLE} only.`);
    if (policy.using_rule !== TENANT_RULE) problems.push(`${where} has the USING rule ${text(policy.using_rule) || "(none)"}.`);
    if (policy.check_rule !== TENANT_RULE) problems.push(`${where} has the WITH CHECK rule ${text(policy.check_rule) || "(none)"}.`);
    if (policy.permissive !== "PERMISSIVE" || policy.command !== "ALL") {
      problems.push(`${where} is ${text(policy.permissive)} for ${text(policy.command)}. It should be PERMISSIVE for ALL.`);
    }
  }
  for (const name of Object.keys(SERVER_MAY)) {
    if (!policies.some((policy) => policy.table_name === name)) problems.push(`${name} has no policy, so ${SERVER_ROLE} sees nothing in it.`);
  }

  // 5. The company is in every key. Postgres checks keys against every
  //    company's rows, whatever the policies say. A key without the company
  //    would let one company learn that another already uses a value.
  const keys = (await rows(KEYS_SQL)).filter((key) => companyTables.includes(text(key.table_name)));
  for (const name of companyTables) {
    if (!keys.some((key) => key.table_name === name && key.kind === "p")) problems.push(`${name} has no primary key.`);
  }
  for (const key of keys) {
    const rule = text(key.rule);
    const startsWithCompany =
      key.kind === "f"
        ? /^FOREIGN KEY \(org_id, [^)]+\) REFERENCES [^(]+\(org_id, /.test(rule)
        : /^(PRIMARY KEY|UNIQUE) \(org_id[,)]/.test(rule);
    if (!startsWithCompany) problems.push(`A key of ${text(key.table_name)} does not start with org_id: ${rule}`);
  }
  for (const index of await rows(LOOSE_UNIQUE_INDEXES_SQL)) {
    if (companyTables.includes(text(index.table_name)) && index.first_column !== "org_id") {
      problems.push(`The unique index ${text(index.name)} on ${text(index.table_name)} does not start with org_id.`);
    }
  }

  // 6. No way around the policies, but for the two narrow lookups of Stripe's webhook, each exactly as written
  //    in NARROW_LOOKUPS, which only the server's user may run.
  for (const fn of await rows(DEFINER_FUNCTIONS_SQL, [SERVER_ROLE])) {
    const name = text(fn.name);
    const expected = NARROW_LOOKUPS[name];
    if (expected === undefined) {
      problems.push(`${SERVER_ROLE} may run ${name}, a SECURITY DEFINER function, which runs with its owner's rights.`);
      continue;
    }
    if (bodyOf(text(fn.body)) !== bodyOf(expected)) problems.push(`${name}, a narrow lookup, has another body than NARROW_LOOKUPS says: it could return more than one company id.`);
    if (fn.volatility !== "s") problems.push(`${name}, a narrow lookup, must be STABLE: it only reads.`);
    if (fn.returns !== "text") problems.push(`${name}, a narrow lookup, must return text (one company id), not ${text(fn.returns)}.`);
    if (!/(^|,)search_path=/.test(text(fn.settings))) problems.push(`${name}, a narrow lookup, has no fixed search_path, so a table of the caller's could stand in for the real one.`);
    if (fn.anyone_may_run) problems.push(`${name}, a narrow lookup, may be run by every role (PUBLIC). Only ${SERVER_ROLE} may.`);
  }
  for (const schema of await rows(SCHEMAS_SQL, [SERVER_ROLE])) {
    if (schema.may_create) problems.push(`${SERVER_ROLE} may create things in the schema ${text(schema.name)}.`);
    if (schema.may_use && schema.name !== "public") problems.push(`${SERVER_ROLE} may look inside the schema ${text(schema.name)}.`);
  }

  // 7. Nothing that outlasts a transaction, and nothing that sets a company
  //    before forTenant does.
  for (const sequence of await rows(SEQUENCES_SQL, [SERVER_ROLE])) {
    problems.push(`${SERVER_ROLE} may use the sequence ${text(sequence.name)}. It needs none: the tables number their own rows.`);
  }
  if ((await rows(TEMPORARY_TABLES_SQL, [SERVER_ROLE]))[0]?.allowed) {
    problems.push(`${SERVER_ROLE} may create temporary tables, which no policy guards and which outlast a transaction.`);
  }
  for (const stored of await rows(STORED_SETTINGS_SQL)) {
    if (/^app\.tenant_id=/i.test(text(stored.setting))) {
      problems.push(
        `A value for app.tenant_id is stored for ${text(stored.role_name)} in ${text(stored.database_name)}. A query that set no company would then see that company's rows.`,
      );
    }
  }

  return { problems, canSkipRowLevelSecurity, companyTables };
}
