-- Migration 0001: the two database users, and the two tables everything else
-- leans on: each company's settings, and the audit log.
--
-- Stockroom Inventory starts here, with a database of its own. The rules it
-- starts with are the ones Stockroom's sales server arrived at before it,
-- written down once:
--
-- TWO DATABASE USERS, each with one job.
--
--   The owner            runs these migrations. It may create and change
--                        tables, and on Neon it may skip row-level security.
--                        It never answers a request.
--   stockroom_server     is the user the Worker connects as, through
--                        Hyperdrive. It gets, table by table, only what a
--                        tool needs. It cannot change a table and cannot
--                        skip row-level security.
--
-- EVERY TABLE WITH COMPANY DATA IS BUILT THE SAME WAY.
--
--   1. The company comes first: org_id is the first column of every key, so
--      two companies can both have a product 7 or an order 1001, and the two
--      never meet.
--   2. No row without a company: org_id may not be empty.
--   3. Row-level security, on and forced, with one policy for the server's
--      user: a row is seen, and may be written, only when its org_id equals
--      app.tenant_id, the company the server sets for one transaction (see
--      src/for-tenant.ts). With no company set, the setting reads as nothing,
--      nothing equals it, and the query sees no rows at all. A mistake shows
--      up as an empty answer, never as another company's data.
--   4. Nobody may TRUNCATE. It empties a whole table at once and row-level
--      security does not apply to it, so the owner gives up its own right.
--
-- scripts/role-check.ts reads all of this back from the database's own
-- catalog, on every test run and with "npm run db:check-roles".

-- THE SERVER'S USER.
-- It is made here, in SQL, on purpose. A role made in Neon's dashboard is
-- given the right to skip row-level security (BYPASSRLS). A role made with
-- CREATE ROLE gets only what is written here. Every "no..." below is already
-- the default. They are spelled out so that nobody has to wonder.
--
-- It has no password yet, so no password is ever written in git. The script
-- scripts/server-access.ts gives it one.
do $$
begin
  if not exists (select from pg_roles where rolname = 'stockroom_server') then
    create role stockroom_server nologin nosuperuser nobypassrls nocreatedb nocreaterole noreplication;
  end if;
end
$$;

-- "usage" on a schema lets the role look inside it.
grant usage on schema public to stockroom_server;

-- NO TEMPORARY TABLES.
-- In Postgres every role may create temporary tables in a database, unless
-- that right is taken away. It comes from PUBLIC, the group every role is in.
-- A temporary table lives until its connection closes, row-level security
-- does not guard it, and the server's connections are shared through a pool.
-- So it is a place where rows could outlive the transaction they belong to.
-- "format" with %I writes the database's name into the statement safely:
-- REVOKE cannot take it as a parameter.
do $$
begin
  execute format('revoke temporary on database %I from public', current_database());
end
$$;

-- ---------------------------------------------------------------------------
-- Each company's own settings
-- ---------------------------------------------------------------------------
--
-- A COMPANY'S RULES ARE DATA, NOT CODE. The server has one way of working for
-- every company. What differs between companies is in this table, and each
-- company's row is read inside that company's own transaction, like any other
-- data. So one company's limit can never be applied to another's order.
--
-- THERE IS NO DEFAULT ROW. A company has settings once one of its managers
-- has set them. Until then it has no approval limit, which is the strict
-- answer: every purchase order waits for a manager.

create table company_settings (
  org_id             text           primary key check (org_id <> ''),
  -- The three-letter code of the currency its costs are in, such as PKR.
  currency           text           not null check (currency ~ '^[A-Z]{3}$'),
  -- A purchase order worth this much or more waits for a manager. One worth
  -- less is approved at once. No value: every order waits for a manager.
  -- There is no 0: it would be a second way to say "every order".
  approval_threshold numeric(12, 2) check (approval_threshold > 0),
  -- Who last changed the settings, and when.
  updated_by         text           not null check (updated_by <> ''),
  updated_at         timestamptz    not null default now()
);

comment on table company_settings is 'One company''s own settings: the currency of its costs, and the amount from which a purchase order waits for a manager.';

alter table company_settings enable row level security;
alter table company_settings force row level security;
create policy company_settings_own_company on company_settings for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- The server reads the settings, and a manager's tool call sets them. Setting
-- them replaces the row, which needs INSERT and UPDATE. It gets no DELETE.
grant select, insert, update on company_settings to stockroom_server;
-- "current_user" is whoever runs this migration: the owner.
revoke truncate on company_settings from current_user;

-- ---------------------------------------------------------------------------
-- The audit log
-- ---------------------------------------------------------------------------
--
-- One row for each tool call: who (the person and the app), what (the tool,
-- and what it acted on when that is a record's own number, such as PO-1004),
-- when, and how it ended. Never what the tool was sent or what it answered,
-- so the log is no second copy of anybody's data.
--
-- Rows are only ever added. The server's database user may not change or
-- delete one, so nobody can make the server cover its own tracks. Old rows
-- are removed by the operator, as the owner, on their own computer.
--
-- The rows' ids are random, not counted: an id counted across every company
-- would let one company see how busy the others are.

create table audit_log (
  org_id         text        not null check (org_id <> ''),
  entry_id       uuid        not null default gen_random_uuid(),
  at             timestamptz not null default clock_timestamp(),
  user_id        text        not null check (char_length(user_id) between 1 and 100),
  -- The app the token was given to (the token's azp): which chat app acted.
  app            text        not null check (char_length(app) between 1 and 200),
  -- A tool's name. For a request that was refused at the door, its MCP
  -- method, such as tools/call.
  action         text        not null check (action ~ '^[a-z][a-z0-9_/]{0,59}$'),
  -- What the action was about, when that is a record's number and not a
  -- person's data: a purchase order, a product's code, a member's user id.
  -- No value when there is nothing to name.
  target         text        check (target is null or char_length(target) between 1 and 120),
  outcome        text        not null check (outcome in ('ok', 'refused', 'limited', 'failed', 'asked_to_confirm', 'declined')),
  -- How the person said yes to a tool that asks first: in a form the chat app
  -- showed them, or in two calls, where the server cannot see the person's
  -- answer. No value when nobody was asked.
  confirmed_with text        check (confirmed_with is null or confirmed_with in ('form', 'two_calls')),
  request_id     text        not null check (char_length(request_id) between 1 and 100),
  primary key (org_id, entry_id)
);

create index audit_log_newest_first on audit_log (org_id, at desc, entry_id desc);

comment on table audit_log is 'Who did what in each company: one row for each tool call. Only ever added to.';

alter table audit_log enable row level security;
alter table audit_log force row level security;
create policy audit_log_own_company on audit_log for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

grant select, insert on audit_log to stockroom_server;
revoke truncate on audit_log from current_user;
