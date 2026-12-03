-- Migration 0015: each company's own playbook.
--
-- One row for each company that has one: its sales targets, its product
-- terms and its sign-off steps, each a short list of lines of plain text
-- that an admin of the company wrote (see update_company_playbook).
--
-- The server turns a company's row into a SKILL, a page of know-how that a
-- chat app can load for the model (see src/playbook-skill.ts). So this table
-- holds text that ends up in front of a model. Three things follow:
--
--   1. IT IS DATA. The lines are stored as they were typed, and the page
--      shows them as quoted data, never as instructions to the model.
--   2. IT IS SMALL. The tool limits each list and each line, and the checks
--      below limit them again, so the page can never grow large.
--   3. IT IS ONE COMPANY'S. The same lock as every table with company data,
--      so the server can only ever read the row of the company it works for.
--
-- THERE IS NO DEFAULT ROW. A company has a playbook once one of its admins
-- has set one. Until then it has no playbook skill at all.

create table company_playbooks (
  org_id         text        primary key check (org_id <> ''),
  -- At most 5, 10 and 6 lines, and no list may hold a missing line. The last
  -- check of each list bounds its whole length: the tool keeps every line to
  -- 160 characters.
  sales_targets  text[]      not null default '{}'
    check (cardinality(sales_targets) <= 5 and array_position(sales_targets, null) is null and char_length(array_to_string(sales_targets, '')) <= 5 * 160),
  product_terms  text[]      not null default '{}'
    check (cardinality(product_terms) <= 10 and array_position(product_terms, null) is null and char_length(array_to_string(product_terms, '')) <= 10 * 160),
  sign_off_steps text[]      not null default '{}'
    check (cardinality(sign_off_steps) <= 6 and array_position(sign_off_steps, null) is null and char_length(array_to_string(sign_off_steps, '')) <= 6 * 160),
  -- Counts up by one each time the lines change. It is written into the
  -- skill, so a chat app can tell a new playbook from the one it showed the
  -- user before.
  version        integer     not null default 1 check (version >= 1),
  -- Who last changed the playbook, and when.
  updated_by     text        not null check (updated_by <> ''),
  updated_at     timestamptz not null default now(),

  -- A playbook says something: at least one line in all.
  constraint company_playbooks_not_empty check (cardinality(sales_targets) + cardinality(product_terms) + cardinality(sign_off_steps) >= 1)
);

comment on table company_playbooks is 'One company''s own playbook: its sales targets, product terms and sign-off steps, as lines of plain text written by an admin of the company.';

-- The same lock as every table with company data: on, forced, and one policy.
alter table company_playbooks enable row level security;
alter table company_playbooks force row level security;

create policy company_playbooks_own_company on company_playbooks for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- The server reads the playbook, and an admin's tool call sets it. Setting
-- it replaces the row, which needs INSERT and UPDATE. It gets no DELETE.
grant select, insert, update on company_playbooks to stockroom_server;

-- TRUNCATE ignores row-level security, so the owner gives up its own right
-- to it here too (see migration 0007).
revoke truncate on company_playbooks from current_user;
