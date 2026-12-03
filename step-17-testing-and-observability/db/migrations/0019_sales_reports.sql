-- Migration 0019: year-end sales reports, built by a Workflow.
--
-- From step 13 a member can ask for a sales report of a year with the tool
-- start_sales_report. The tool records the report here and starts a
-- Cloudflare Workflow, which reads the year's orders a month at a time, ranks
-- the products and customers, saves the report, and then waits for an admin
-- to approve it before it is published (see src/sales-report-workflow.ts).
--
-- A Workflow keeps a finished run for 3 days on the Free plan. The report is
-- kept here, for good: this table is what get_report_status reads.
--
-- WHAT THE STAGE SAYS:
--
--   starting           recorded; the job has not read anything yet
--   reading            reading the year, a month at a time (months_read)
--   summing            ranking the products and customers
--   waiting-approval   the report is ready, and waits for an admin
--   published          approved and published
--   refused            stopped: somebody lost the right to ask or to approve
--   expired            nobody approved it in time
--   failed             the job stopped, or never started

create table sales_reports (
  org_id       text        not null check (org_id <> ''),
  report_id    uuid        not null,
  year         integer     not null check (year between 2000 and 2100),
  -- The member who asked for it.
  created_by   text        not null check (created_by <> ''),
  stage        text        not null default 'starting'
                           check (stage in ('starting', 'reading', 'summing', 'waiting-approval', 'published', 'refused', 'expired', 'failed')),
  months_read  integer     not null default 0 check (months_read between 0 and 12),
  -- The finished report, from the moment it waits for approval.
  summary      jsonb,
  -- The admin who approved it, and when it was published.
  approved_by  text        check (approved_by is null or approved_by <> ''),
  published_at timestamptz,
  -- Why it was refused, expired or failed.
  stopped_why  text        check (stopped_why is null or char_length(stopped_why) between 1 and 300),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),

  primary key (org_id, report_id),
  check ((stage in ('refused', 'expired', 'failed')) = (stopped_why is not null)),
  check ((stage = 'published') = (published_at is not null and approved_by is not null)),
  -- A report that waits for approval, or was published, has its summary.
  check (stage not in ('waiting-approval', 'published') or summary is not null)
);

-- One unfinished report of a year at a time in a company. Asking again while
-- one is being made gives back that one, and starts no second job.
create unique index sales_reports_one_unfinished on sales_reports (org_id, year)
  where stage in ('starting', 'reading', 'summing', 'waiting-approval');

comment on table sales_reports is 'One year-end sales report, built by a Workflow and published once an admin approves it.';

-- The same lock as every table with company data: on, forced, and one policy.
alter table sales_reports enable row level security;
alter table sales_reports force row level security;
create policy sales_reports_own_company on sales_reports for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- The server records a report and moves it along. It never deletes one.
grant select, insert, update on sales_reports to stockroom_server;

-- TRUNCATE ignores row-level security, so the owner gives up its own right
-- to it here too (see migration 0007).
revoke truncate on sales_reports from current_user;
