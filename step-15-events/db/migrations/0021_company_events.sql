-- Step 15: what the Events extension (io.modelcontextprotocol/events) reads.
--
-- 1. A MONTHLY SALES TARGET. company_settings gains monthly_sales_target: when
--    a month's sales reach it, the event sales.threshold_reached happens. It
--    is not sales_threshold, which says which single order is a large sale.
--    Empty (null) means the company has no target, and the event never
--    happens.
--
-- 2. THE COMPANY'S EVENT LOG. One row for each event that happened in a
--    company: an order was recorded (order.created), a month's sales reached
--    the target (sales.threshold_reached). Each row has a POSITION, 1, 2, 3 ...
--    in the order the company's events were recorded, so that a chat app can
--    ask for "everything after position 41" (an event cursor) and pick up where
--    it left off.
--
--    The positions are the company's own. They are counted in
--    company_event_heads, one row per company, and never taken from a
--    sequence that every company shares: from such numbers one company could
--    count another's orders.
--
--    An event is written in the same transaction as the order it is about, so
--    an event exists exactly when its order does. A row is never changed. Rows
--    older than 7 days are deleted by the server as new ones come, and
--    first_kept says from which position on the log is whole.

alter table company_settings
  add column monthly_sales_target numeric(14, 2)
    check (monthly_sales_target is null or (monthly_sales_target > 0 and monthly_sales_target <= 1000000000));

create table company_event_heads (
  org_id        text   not null check (org_id <> '') primary key,
  -- The position of the company's newest event, or 0 before its first.
  last_position bigint not null default 0 check (last_position >= 0),
  -- Every event from this position on is still in the log. Older ones were deleted.
  first_kept    bigint not null default 1 check (first_kept >= 1),
  check (first_kept <= last_position + 1)
);

comment on table company_event_heads is 'Where each company''s event log stands: its newest position, and the oldest one still kept.';

create table company_events (
  org_id      text        not null check (org_id <> ''),
  position    bigint      not null check (position >= 1),
  -- Stable for the event, so that a chat app that gets it twice can drop the copy:
  -- "order.created:SO-1125", "sales.threshold_reached:2026-12:5000000.00".
  event_id    text        not null check (event_id ~ '^[A-Za-z0-9._:-]{1,120}$'),
  name        text        not null check (name in ('order.created', 'sales.threshold_reached')),
  occurred_at timestamptz not null default now(),
  -- Small on purpose: ids and figures, never a customer's email or address.
  data        jsonb       not null check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 2000),
  primary key (org_id, position),
  unique (org_id, event_id)
);

create index company_events_by_name on company_events (org_id, name, position);
create index company_events_by_time on company_events (org_id, occurred_at);

comment on table company_events is 'A company''s events, in order, for the Events extension and list_recent_events. Kept for 7 days.';

-- Row-level security, as on every company table: the server's database user
-- sees and writes only the rows of the company set for the transaction.
alter table company_event_heads enable row level security;
alter table company_event_heads force row level security;
create policy company_event_heads_own_company on company_event_heads for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table company_events enable row level security;
alter table company_events force row level security;
create policy company_events_own_company on company_events for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- The head is added once and then moved on. An event is added once, never
-- changed, and deleted after 7 days.
grant select, insert, update on company_event_heads to stockroom_server;
grant select, insert, delete on company_events to stockroom_server;

revoke truncate on company_event_heads from current_user;
revoke truncate on company_events from current_user;
