-- Release 1.1.0: low-stock alerts.
--
-- 1. A SWITCH FOR THE EMAIL. company_settings gains low_stock_email. It is
--    off until a manager of the company turns it on (update_company_settings):
--    the server mails nobody who did not ask for it.
--
-- 2. THE COMPANY'S ALERTS. One row for each time a product BECAME low: a
--    stock change took it from above its reorder level to at or below it.
--    A product that stays low gets no second row.
--
--    An alert is written in the same transaction as the stock change that
--    caused it, under the company's lock, so an alert exists exactly when its
--    change does. It points at the very line of the movement that caused it.
--
--    Each alert has a NUMBER, 1, 2, 3 ... in the order the company's alerts
--    were recorded. It is the company's own: one more than its highest, taken
--    under the company's lock, never from a sequence that every company
--    shares. From such numbers one company could count another's alerts. The
--    number is also the alert's position as an event (stock.low), so a chat
--    app can ask for "everything after alert 41". Alerts are kept, so the
--    numbers never start again.
--
--    on_hand and reorder_level are what they were at that moment. They are
--    facts about the moment, not figures that could be worked out later: the
--    level may be changed afterwards.
--
--    WHAT BECAME OF THE EMAIL is on the alert, and is the only part of a row
--    that is ever changed:
--      off     the company's emails were off when it happened
--      limit   the company had reached its emails for one day
--      due     an email is to be sent
--      sent    it was sent, to email_to managers
--      failed  it could not be sent, and email_note says why in fixed words

alter table company_settings
  add column low_stock_email boolean not null default false;

create table stock_alerts (
  org_id        text        not null check (org_id <> ''),
  alert_no      integer     not null check (alert_no >= 1),
  movement_id   integer     not null,
  product_id    integer     not null,
  -- What was on hand right after the change, and the product's reorder level then.
  on_hand       integer     not null check (on_hand >= 0),
  reorder_level integer     not null check (reorder_level between 0 and 1000000),
  -- The moment of the insert, clock_timestamp(), and not now(), the start of
  -- the transaction: the company's lock is taken after that start, so a
  -- later number could otherwise get an earlier time.
  happened_at   timestamptz not null default clock_timestamp(),
  email         text        not null default 'off' check (email in ('off', 'limit', 'due', 'sent', 'failed')),
  -- How many managers it was sent to.
  email_to      smallint    check (email_to between 0 and 50),
  -- Why it could not be sent: the server's own fixed words, never an address
  -- and never what the email service said.
  email_note    text        check (char_length(email_note) between 1 and 200),
  emailed_at    timestamptz,
  primary key (org_id, alert_no),
  -- One alert for a product in a movement, on the line that caused it.
  unique (org_id, movement_id, product_id),
  foreign key (org_id, movement_id, product_id) references stock_movement_lines (org_id, movement_id, product_id),
  -- It became low: at or below its level.
  check (on_hand <= reorder_level),
  -- The outcome is there exactly when an email was tried.
  check ((email in ('sent', 'failed')) = (emailed_at is not null)),
  check ((email = 'sent') = (email_to is not null)),
  check ((email = 'failed') = (email_note is not null))
);

comment on table stock_alerts is 'Each time a product became low, with what became of its email. For list_stock_alerts and the stock.low event.';

-- Row-level security, as on every company table: the server's database user
-- sees and writes only the rows of the company set for the transaction.
alter table stock_alerts enable row level security;
alter table stock_alerts force row level security;
create policy stock_alerts_own_company on stock_alerts for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- WHAT THE SERVER MAY DO, and nothing more. An alert is added once. Afterwards
-- the server writes what became of its email, and nothing else: not its
-- product, its figures or its time. No DELETE.
grant select, insert on stock_alerts to stockroom_server;
grant update (email, email_to, email_note, emailed_at) on stock_alerts to stockroom_server;

revoke truncate on stock_alerts from current_user;
