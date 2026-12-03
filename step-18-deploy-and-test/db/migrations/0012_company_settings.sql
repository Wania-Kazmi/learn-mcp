-- Migration 0012: each company's own settings.
--
-- One row for each company: the currency its amounts are in, the month its
-- fiscal year starts, and the amount above which a sale counts as a large one.
--
-- A COMPANY'S RULES ARE DATA, NOT CODE. The server has one way of working
-- for every company. What differs between companies is in this table, and
-- each company's row is read inside that company's own transaction, like any
-- other data. So one company's threshold can never be applied to another's
-- orders: the policy below does not let the server see another company's row.
--
-- THERE IS NO DEFAULT ROW. A company has settings once one of its admins has
-- set them. Until then the tools say so. A default that silently applied to
-- everyone would be a rule nobody chose.

create table company_settings (
  org_id                  text           primary key check (org_id <> ''),
  -- The three-letter code of a currency, such as PKR.
  currency                text           not null check (currency ~ '^[A-Z]{3}$'),
  -- 1 for January to 12 for December.
  fiscal_year_start_month integer        not null check (fiscal_year_start_month between 1 and 12),
  -- A sale above this amount counts as a large one. 0 means every sale does.
  sales_threshold         numeric(12, 2) not null check (sales_threshold >= 0),
  -- Who last changed the settings, and when.
  updated_by              text           not null check (updated_by <> ''),
  updated_at              timestamptz    not null default now()
);

comment on table company_settings is 'One company''s own settings: its currency, the month its fiscal year starts, and its threshold for a large sale.';

-- The same lock as every table with company data: on, forced, and one policy.
alter table company_settings enable row level security;
alter table company_settings force row level security;

create policy company_settings_own_company on company_settings for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- The server reads the settings, and an admin's tool call sets them. Setting
-- them replaces the row, which needs INSERT and UPDATE. It gets no DELETE.
grant select, insert, update on company_settings to stockroom_server;

-- TRUNCATE ignores row-level security, so the owner gives up its own right
-- to it here too (see migration 0007).
revoke truncate on company_settings from current_user;
