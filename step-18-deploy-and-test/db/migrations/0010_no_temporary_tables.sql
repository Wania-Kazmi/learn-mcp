-- Migration 0010: the server's user may not create temporary tables.
--
-- In Postgres every role may create temporary tables in a database, unless
-- that right is taken away. It comes from PUBLIC, the group every role is in.
--
-- No tool here creates one. But a temporary table lives until its connection
-- closes, row-level security does not guard it, and the server's connections
-- are shared through a pool. So it is a place where rows could outlive the
-- transaction they belong to. The server's user is meant to have the rights
-- it needs and no others, so this one goes.
--
-- The owner keeps the right, because it owns the database. "format" with %I
-- writes the database's name into the statement safely: REVOKE cannot take it
-- as a parameter.

do $$
begin
  execute format('revoke temporary on database %I from public', current_database());
end
$$;
