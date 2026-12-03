-- From step 14 a sales report covers a run of whole months, and not only a
-- calendar year: from first_month, for month_count months. The tool that is
-- also an MCP task, generate_sales_report, takes any period of up to 24
-- months; start_sales_report (step 13) still asks for a calendar year, which
-- is January to December.
--
-- Two new stages:
--
--   confirming  the report covers more than 12 months, and waits for the
--               person who asked for it to confirm it. Its MCP task is then
--               "input_required".
--   cancelled   the report was not made: the person who asked for it
--               cancelled it, said no, did not answer in time, or was no
--               longer a member when the answer came. stopped_why says which.
--
-- The reports already made keep their year, as January to December of it.

alter table sales_reports
  add column first_month date,
  add column month_count integer;

update sales_reports set first_month = make_date(year, 1, 1), month_count = 12;

alter table sales_reports
  alter column first_month set not null,
  alter column month_count set not null,
  -- The first day of a month, from January 2000 on.
  add constraint sales_reports_first_month_check
    check (extract(day from first_month) = 1 and first_month >= date '2000-01-01' and first_month < date '2101-01-01'),
  add constraint sales_reports_month_count_check check (month_count between 1 and 24),
  drop constraint sales_reports_months_read_check,
  add constraint sales_reports_months_read_check check (months_read between 0 and month_count),
  drop constraint sales_reports_stage_check,
  add constraint sales_reports_stage_check
    check (stage in ('starting', 'confirming', 'reading', 'summing', 'waiting-approval', 'published', 'refused', 'expired', 'failed', 'cancelled')),
  -- Was the unnamed check "sales_reports_check": a reason for every stop, and
  -- only for a stop. Now with "cancelled", and with a name.
  drop constraint sales_reports_check,
  add constraint sales_reports_stopped_why_check_stage
    check ((stage in ('refused', 'expired', 'failed', 'cancelled')) = (stopped_why is not null));

-- One unfinished report of a period at a time, as there was one of a year.
drop index sales_reports_one_unfinished;
create unique index sales_reports_one_unfinished on sales_reports (org_id, first_month, month_count)
  where stage in ('starting', 'confirming', 'reading', 'summing', 'waiting-approval');

-- The year is part of the period now.
alter table sales_reports drop column year;
