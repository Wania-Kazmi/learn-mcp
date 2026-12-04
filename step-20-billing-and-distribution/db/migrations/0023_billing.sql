-- Migration 0023: what each company pays for (step 20).
--
-- Stockroom sells three plans (see src/plans.ts): Free, Pro and Team. A
-- company pays on Stripe's own page, never in the chat, and Stripe tells the
-- server by a signed web request, the webhook (see src/stripe-webhook.ts).
-- These tables are what the server knows about that, kept like the tenants
-- table: what Stockroom knows about a customer, read and written on the
-- SHARED database for every company (see forBilling in src/for-tenant.ts).
-- The migration runs on every database, so a company's own database has the
-- same tables, empty.
--
-- Every table has the company in it and in every key, and the same forced
-- policy as every other table with company data. So the server sees only the
-- rows of the company set for its transaction.
--
-- THE ONE WAY AROUND THAT (see ARCHITECTURE.md, rule 1). Stripe's webhook
-- comes with no signed-in company, so the policies hide every row from it.
-- The two functions at the end each return the ONE company the server
-- recorded a Stripe id for, and nothing else. The webhook then sets that
-- company like any other call before it reads or changes a row.
-- scripts/role-check.ts refuses any other such function, or either of these
-- with another body.

-- A company's plan. A company with no row is on Free: every company starts there.
create table company_plans (
  org_id                 text        primary key check (org_id <> ''),
  -- The plan paid for. When the subscription ends, the row stays (with its
  -- time, so an older event cannot bring the plan back) and the status says so.
  plan                   text        not null check (plan in ('pro', 'team')),
  status                 text        not null check (status in ('active', 'past_due', 'canceled')),
  stripe_customer_id     text        check (stripe_customer_id ~ '^cus_[A-Za-z0-9]{1,250}$'),
  stripe_subscription_id text        check (stripe_subscription_id ~ '^sub_[A-Za-z0-9]{1,250}$'),
  -- When Stripe made the event that last changed this row. An event made
  -- earlier than this changes nothing: Stripe may deliver events out of order.
  changed_by_event_at    timestamptz not null,
  updated_at             timestamptz not null default now()
);

comment on table company_plans is 'The plan a company pays for, as Stripe last said. No row: the Free plan.';

-- Each Checkout Session the server made, for the company and the person who
-- asked. The webhook finds the company from this record, and only from it:
-- never from what the session's metadata says.
create table checkout_sessions (
  org_id            text        not null check (org_id <> ''),
  stripe_session_id text        not null check (stripe_session_id ~ '^cs_(test|live)_[A-Za-z0-9]{1,250}$'),
  plan              text        not null check (plan in ('pro', 'team')),
  created_by        text        not null check (created_by <> ''),
  created_at        timestamptz not null default now(),
  completed_at      timestamptz,
  primary key (org_id, stripe_session_id)
);

comment on table checkout_sessions is 'The Checkout Sessions the server made, each for one company, one plan and one admin.';

-- Each Stripe event already acted on. Stripe may send the same event more
-- than once: the second time, its id is here, and nothing more happens.
create table stripe_events (
  org_id       text        not null check (org_id <> ''),
  event_id     text        not null check (event_id ~ '^evt_[A-Za-z0-9]{1,250}$'),
  event_type   text        not null check (length(event_type) between 1 and 100),
  -- When Stripe made the event, as Stripe says.
  made_at      timestamptz not null,
  processed_at timestamptz not null default now(),
  primary key (org_id, event_id)
);

comment on table stripe_events is 'The Stripe events acted on, each once.';

-- The same lock as every table with company data: on, forced, and one policy.
alter table company_plans enable row level security;
alter table company_plans force row level security;
create policy company_plans_own_company on company_plans for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table checkout_sessions enable row level security;
alter table checkout_sessions force row level security;
create policy checkout_sessions_own_company on checkout_sessions for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table stripe_events enable row level security;
alter table stripe_events force row level security;
create policy stripe_events_own_company on stripe_events for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- The webhook sets the plan (insert or update) and notes a session as
-- completed. An event is noted once and never changed. Nothing is deleted.
grant select, insert, update on company_plans to stockroom_server;
grant select, insert, update on checkout_sessions to stockroom_server;
grant select, insert on stripe_events to stockroom_server;

-- TRUNCATE ignores row-level security, so the owner gives up its own right
-- to it here too (see migration 0007).
revoke truncate on company_plans from current_user;
revoke truncate on checkout_sessions from current_user;
revoke truncate on stripe_events from current_user;

-- The two narrow lookups. Each runs with its owner's rights (SECURITY
-- DEFINER), so the policies do not hide the row from it, and returns one
-- company id for one Stripe id: null when there is not exactly one. STABLE: it
-- only reads. The search_path is fixed, so no table of the caller's can stand
-- in for the real one. Only the server's user may run them.
create function billing_company_of_session(session_id text) returns text
  language sql stable security definer set search_path = pg_catalog, public
  as $$ select case when count(*) = 1 then min(org_id) end from public.checkout_sessions where stripe_session_id = session_id $$;

create function billing_company_of_subscription(subscription_id text) returns text
  language sql stable security definer set search_path = pg_catalog, public
  as $$ select case when count(*) = 1 then min(org_id) end from public.company_plans where stripe_subscription_id = subscription_id $$;

revoke execute on function billing_company_of_session(text) from public;
revoke execute on function billing_company_of_subscription(text) from public;
grant execute on function billing_company_of_session(text) to stockroom_server;
grant execute on function billing_company_of_subscription(text) to stockroom_server;
