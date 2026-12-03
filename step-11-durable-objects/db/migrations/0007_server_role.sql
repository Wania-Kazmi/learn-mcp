-- Migration 0007: the database user the server connects as, with the least it needs.
--
-- Two database users, each with one job:
--
--   The owner            runs these migrations. It may create and change
--                        tables, and on Neon it may skip row-level security.
--                        It never answers a request.
--   stockroom_server     is the user the Worker connects as, through
--                        Hyperdrive. It may read the five sales tables and
--                        add orders. It cannot change a table, cannot skip
--                        row-level security, and cannot see the staging tables.

-- THE READ-ONLY USER OF STEP 5 IS RETIRED.
-- This branch started as a copy of the step 5 branch, password included. A
-- password that opens step 5 must not also open this step. A role can only be
-- dropped once everything it was given has been taken back.
do $$
begin
  if exists (select from pg_roles where rolname = 'stockroom_reader') then
    revoke all on categories, customers, products, orders, order_items from stockroom_reader;
    revoke all on staging.flat_sales from stockroom_reader;
    revoke all on schema public, staging from stockroom_reader;
    drop role stockroom_reader;
  end if;
end
$$;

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

-- "usage" on a schema lets the role look inside it. It gets none on staging.
grant usage on schema public to stockroom_server;

-- It may read all five tables.
grant select on categories, customers, products, orders, order_items to stockroom_server;

-- It may add rows to two of them, because recording an order is the only
-- writing any tool does. It gets no UPDATE and no DELETE: no tool changes or
-- removes a row, so the server's user cannot either.
grant insert on orders, order_items to stockroom_server;

-- NEITHER USER MAY TRUNCATE.
-- TRUNCATE empties a whole table at once, and row-level security does not
-- apply to it. The server's user was never given that right. Here the owner
-- gives up its own as well, so that a TRUNCATE typed by mistake is refused.
-- This closes one door, not every door: the owner could give itself the
-- right back, and on Neon it may skip row-level security, so a DELETE with
-- no WHERE would still remove every company's rows. The real protection is
-- that the owner never answers a request (see NOTES.md).
-- "current_user" is whoever runs this migration: the owner.
revoke truncate on categories, customers, products, orders, order_items from current_user;
revoke truncate on staging.flat_sales, staging.sales_1nf, staging.orders_2nf, staging.products_2nf, staging.order_items_2nf from current_user;
