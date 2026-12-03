-- Migration 0018: when each row of an import was dealt with.
--
-- bulk_import_orders treats the same file, sent again, as the same import
-- (migration 0017). While that import is still going, its rows are not sent
-- again: the messages that carry them are on the queue already. Only an
-- import that has gone quiet, with no row dealt with and no new start for
-- ten minutes, is sent again (see startImport in src/imports.ts). This
-- column tells when the import last moved.
--
-- It is a new column, added with a default, so it changes no row that is
-- there and takes nothing away: a migration that has run is never edited,
-- so this change gets a migration of its own.

alter table import_rows add column dealt_at timestamptz not null default now();

comment on column import_rows.dealt_at is 'When the row was dealt with: imported as an order, or noted as failed. bulk_import_orders reads it to tell an import that is still going from one that has gone quiet.';
