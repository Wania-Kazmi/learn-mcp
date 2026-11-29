-- Migration 0008: row-level security. The database itself keeps the companies apart.
--
-- Until now, one thing stopped a company from seeing another company's rows:
-- the "where org_id = $1" in every query. A filter in code protects only the
-- queries that remember it. This migration adds a rule in the database, which
-- protects every query, including one that forgets.
--
-- HOW IT WORKS. At the start of every tool call the server opens a
-- transaction and stores the caller's company in a setting, app.tenant_id,
-- that lasts for that one transaction (see src/for-tenant.ts). Each table
-- below gets a policy: a test the database runs on every row.
--
--   USING       decides which existing rows a command may see.
--   WITH CHECK  decides which new rows it may write.
--
-- Both say the same thing: the row's org_id must equal app.tenant_id.
--
-- IT FAILS CLOSED. current_setting(..., true) gives nothing, instead of an
-- error, when no company was set. Nothing equals no company, so a query that
-- runs without a company sees no rows at all. A mistake shows up as an empty
-- answer, never as another company's data.
--
--   ENABLE  turns the policies on for a table.
--   FORCE   holds the table's owner to them too. The owner on Neon may skip
--           them anyway, by a right of its own (BYPASSRLS), which is why the
--           server never connects as the owner. FORCE is a second lock that
--           costs nothing: it holds on any database where the owner has no
--           such right.
--
-- Each policy is written "to stockroom_server". A policy with no "to" would
-- apply to every role, and policies add up: a second one can only show more
-- rows, never fewer.

alter table categories enable row level security;
alter table categories force row level security;
create policy categories_own_company on categories for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table customers enable row level security;
alter table customers force row level security;
create policy customers_own_company on customers for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table products enable row level security;
alter table products force row level security;
create policy products_own_company on products for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table orders enable row level security;
alter table orders force row level security;
create policy orders_own_company on orders for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table order_items enable row level security;
alter table order_items force row level security;
create policy order_items_own_company on order_items for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- THE STAGING TABLES hold the spreadsheet and the steps that tidied it. They
-- hold company data too, so they are locked as well. They get no policy at
-- all, and a table with row-level security and no policy shows nothing to any
-- role that cannot skip it. The server's user cannot even open the schema.
alter table staging.flat_sales enable row level security;
alter table staging.flat_sales force row level security;
alter table staging.sales_1nf enable row level security;
alter table staging.sales_1nf force row level security;
alter table staging.orders_2nf enable row level security;
alter table staging.orders_2nf force row level security;
alter table staging.products_2nf enable row level security;
alter table staging.products_2nf force row level security;
alter table staging.order_items_2nf enable row level security;
alter table staging.order_items_2nf force row level security;
