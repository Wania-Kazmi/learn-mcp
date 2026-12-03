-- Migration 0005: the database user the server connects as.
--
-- The migrations run as the owner of the database, who may create and change
-- anything. The deployed server must not have that power. It connects as
-- "stockroom_reader", a user that may only read, and only these tables.
-- Even a wrong query, or a stolen connection string, could then change nothing.
--
-- The role is made here without a password, so no password is ever written in
-- git. The script scripts/reader-access.ts gives it one.

do $$
begin
  if not exists (select from pg_roles where rolname = 'stockroom_reader') then
    create role stockroom_reader nologin;
  end if;
end
$$;

-- "usage" on a schema lets the role look inside it. "select" lets it read a table.
grant usage on schema public, staging to stockroom_reader;
grant select on categories, customers, products, orders, order_items to stockroom_reader;
grant select on staging.flat_sales to stockroom_reader;
