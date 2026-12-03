-- Step 16: two things the security review (SECURITY.md) asked for.
--
-- 1. AN ORDER NOTE. An order may carry a short note from the person who
--    recorded it, such as "deliver before Eid". It is free text that anybody
--    in the company can write, so it is DATA: every tool shows it marked as
--    text a person wrote, never as instructions (SECURITY.md, R1). At most
--    500 characters. No note is null, never an empty text.
--
-- 2. THE AUDIT LOG. One row for each tool call and each change to a webhook
--    subscription: who (the person and the app), what (the tool, and what it
--    acted on when that is not personal data, such as an order number), when,
--    and how it ended. Never what the tool was sent or what it answered, so
--    the log is no second copy of anybody's data (SECURITY.md, R8).
--
--    Rows are only ever added. The server's database user may not change or
--    delete one, so nobody can make the server cover its own tracks. Old rows
--    are removed by the operator, as the owner, on their own computer.
--
--    The rows' ids are random, not counted: counted ids from one sequence
--    shared by every company would let one company count another's calls.

alter table orders
  add column note text check (note is null or char_length(note) between 1 and 500);

create table audit_log (
  org_id     text        not null check (org_id <> ''),
  entry_id   uuid        not null default gen_random_uuid(),
  at         timestamptz not null default clock_timestamp(),
  user_id    text        not null check (char_length(user_id) between 1 and 100),
  -- The app the token was given to (the token's azp): which chat app acted.
  app        text        not null check (char_length(app) between 1 and 200),
  -- A tool's name, or an events method such as events/subscribe.
  action     text        not null check (action ~ '^[a-z][a-z0-9_/]{0,59}$'),
  -- What the action was about, when that is a record's id and not a person's
  -- data: an order number, a report, an import, a policy document, a member's
  -- user id. Null when there is nothing to name.
  target     text        check (target is null or char_length(target) between 1 and 120),
  outcome    text        not null check (outcome in ('ok', 'refused', 'limited', 'failed', 'asked_to_confirm', 'declined')),
  -- How the person said yes to a tool that asks first: in a form the chat app
  -- showed them, or in two calls, where the server cannot see the person's
  -- answer. Null when nobody was asked.
  confirmed_with text    check (confirmed_with is null or confirmed_with in ('form', 'two_calls')),
  request_id text        not null check (char_length(request_id) between 1 and 100),
  primary key (org_id, entry_id)
);

create index audit_log_newest_first on audit_log (org_id, at desc, entry_id desc);

comment on table audit_log is 'Who did what in each company: one row per tool call and per webhook subscription change. Only ever added to.';

alter table audit_log enable row level security;
alter table audit_log force row level security;
create policy audit_log_own_company on audit_log for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

grant select, insert on audit_log to stockroom_server;
revoke truncate on audit_log from current_user;
