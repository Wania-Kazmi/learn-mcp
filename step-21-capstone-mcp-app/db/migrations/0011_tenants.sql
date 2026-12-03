-- Migration 0011: which database does each company's data live in?
--
-- Most companies share these tables. An enterprise company gets a database
-- of its own (see TENANCY.md). This table is the list: one row for each
-- company that is NOT on the shared tables. A company with no row here is
-- on the shared tier, which is where every company starts.
--
-- The server reads a company's row once for each request, to decide which
-- database to open (see src/tenant-router.ts).
--
-- ONLY THE OPERATOR WRITES HERE, as the owner, with a script. The server's
-- user gets SELECT and nothing else, and a policy that shows it the row of
-- the company it is working for. So no tool call, whatever it is sent, can
-- move a company to another database or read where another company lives.
--
-- "database_binding" is the name of a Hyperdrive binding in wrangler.jsonc.
-- The server only opens a binding that is also on a list in its own code
-- (src/tenant.ts), so a wrong name here is an error, never a guess.

create table tenants (
  org_id           text        primary key check (org_id <> ''),
  tier             text        not null check (tier in ('shared', 'dedicated')),
  database_binding text        not null check (database_binding ~ '^HYPERDRIVE(_DEDICATED_[0-9]{1,3})?$'),
  changed_at       timestamptz not null default now(),

  -- The two always go together: the shared tier is the shared database.
  constraint tenants_tier_matches_database check ((tier = 'shared') = (database_binding = 'HYPERDRIVE'))
);

comment on table tenants is 'Which database a company''s data lives in. A company with no row is on the shared tables.';

-- The same lock as every table with company data: on, forced, and one policy.
alter table tenants enable row level security;
alter table tenants force row level security;

create policy tenants_own_company on tenants for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- Read only. No tool changes where a company's data lives.
grant select on tenants to stockroom_server;

-- TRUNCATE ignores row-level security, so the owner gives up its own right
-- to it here too (see migration 0007).
revoke truncate on tenants from current_user;
