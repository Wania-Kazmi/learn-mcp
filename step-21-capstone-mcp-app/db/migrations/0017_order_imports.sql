-- Migration 0017: bulk imports of orders, run in the background.
--
-- From step 12 an admin can send a CSV file of orders with the tool
-- bulk_import_orders. The tool records the import here, splits the rows into
-- messages of 50 and puts them on a queue. The Worker takes them off the
-- queue in the background and records each row as an order (see
-- src/import-consumer.ts). The tool answers at once, and get_import_status
-- tells how far the import has got.
--
-- TWO TABLES:
--
--   imports       one row for each import: who started it, how many rows it
--                 has, and whether it was stopped.
--   import_rows   one row for each row of the CSV that has been dealt with:
--                 the order it became, or why it failed. A row that is not
--                 here yet has not been dealt with.
--
-- How far an import has got is counted from import_rows when it is asked
-- for. Nothing keeps a running count, so two batches that are processed at
-- the same moment cannot spoil one.
--
-- SAFE TO REPEAT. A queue delivers each message at least once, and now and
-- then twice. So a row is written once, whatever happens:
--
--   * the order it becomes carries a key made from the file and the row's
--     number, in orders.submission_key, and a company has one order for each
--     key (migration 0016);
--   * its line in import_rows has the key (company, import, row), so it is
--     there once;
--   * the two are written in one transaction, so there is never one without
--     the other.
--
-- And the same file sent twice is the same import: the file's fingerprint is
-- unique in a company.

create table imports (
  org_id       text        not null check (org_id <> ''),
  import_id    uuid        not null,
  -- The admin who started it, or who started it again (see bulk_import_orders).
  created_by   text        not null check (created_by <> ''),
  -- A fingerprint of the file: the SHA-256 of its text, as 64 hex digits.
  content_hash text        not null check (content_hash ~ '^[0-9a-f]{64}$'),
  -- The rows of the file, not counting its header and empty lines.
  total_rows   integer     not null check (total_rows between 1 and 500),
  -- "queued" while it runs or once it has run. "refused" when the person who
  -- started it may no longer import orders: the rows not yet written are not
  -- written. "stalled" when a message of it kept failing: its rows are tried
  -- again when the same file is sent again. "not-queued" when its rows could
  -- not be put on the queue at all.
  state        text        not null default 'queued' check (state in ('queued', 'refused', 'stalled', 'not-queued')),
  -- Why it was refused or stalled.
  stopped_why  text        check (stopped_why is null or char_length(stopped_why) between 1 and 300),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),

  primary key (org_id, import_id),
  -- The same file is one import in a company.
  unique (org_id, content_hash),
  -- A reason is given when, and only when, the import was refused or stalled.
  check ((state in ('refused', 'stalled')) = (stopped_why is not null))
);

create table import_rows (
  org_id    text    not null,
  import_id uuid    not null,
  -- The row's number in the file: 1 is the first row under the header.
  row_no    integer not null check (row_no between 1 and 500),
  outcome   text    not null check (outcome in ('done', 'failed')),
  -- The order the row became, for a row that is done.
  order_no  text,
  -- Why the row failed, for a row that failed.
  reason    text    check (reason is null or char_length(reason) between 1 and 600),

  primary key (org_id, import_id, row_no),
  foreign key (org_id, import_id) references imports (org_id, import_id),
  check ((outcome = 'done') = (order_no is not null)),
  check ((outcome = 'failed') = (reason is not null))
);

comment on table imports is 'One bulk import of orders from a CSV file, run in the background from a queue.';
comment on table import_rows is 'One row of an import that has been dealt with: the order it became, or why it failed.';
comment on column orders.submission_key is 'The key that makes recording this order safe to repeat: the key of the draft it came from (step 11), or a key made from the imported file and the row (step 12). NULL for an order recorded directly. A company has at most one order for each key.';

-- The same lock as every table with company data: on, forced, and one policy.
alter table imports enable row level security;
alter table imports force row level security;
create policy imports_own_company on imports for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table import_rows enable row level security;
alter table import_rows force row level security;
create policy import_rows_own_company on import_rows for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- The server records an import and changes its state. A row of an import is
-- written once and never changed. Neither table may be emptied or deleted from.
grant select, insert, update on imports to stockroom_server;
grant select, insert on import_rows to stockroom_server;

-- TRUNCATE ignores row-level security, so the owner gives up its own right
-- to it here too (see migration 0007).
revoke truncate on imports, import_rows from current_user;
