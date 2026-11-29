-- Migration 0006: what the tables need before the server may record orders.
--
-- Until now every order came from the spreadsheet. From this step the server
-- records new ones (the create_order tool) and pages through them (list_orders).

-- WHO RECORDED AN ORDER, AND WHEN.
-- An order that came from the spreadsheet has neither. An order the server
-- recorded has both: the signed-in user from the token, and the time.
alter table orders add column created_by text;
alter table orders add column created_at timestamptz;
alter table orders add constraint orders_created_by_and_at_together
  check ((created_by is null) = (created_at is null));
alter table orders add constraint orders_created_by_not_empty
  check (created_by <> '');

comment on column orders.created_by is 'The signed-in user who recorded this order through the server. Empty for an order that came from the spreadsheet.';
comment on column orders.created_at is 'When the server recorded this order. Empty for an order that came from the spreadsheet.';

-- NO ROW WITHOUT A COMPANY.
-- Migration 0008 lets the server see a row only when its org_id equals the
-- company set for the current transaction. Between two transactions that
-- setting reads as an empty text. A row whose org_id is empty would then be
-- visible to everyone, so the tables refuse such a row.
alter table categories  add constraint categories_org_id_not_empty  check (org_id <> '');
alter table customers   add constraint customers_org_id_not_empty   check (org_id <> '');
alter table products    add constraint products_org_id_not_empty    check (org_id <> '');
alter table orders      add constraint orders_org_id_not_empty      check (org_id <> '');
alter table order_items add constraint order_items_org_id_not_empty check (org_id <> '');

-- AN INDEX FOR PAGING.
-- list_orders shows a company's orders newest first, a page at a time. This
-- index keeps them in exactly that order, so the database reads one page and
-- stops, however many orders the company has.
--
-- The middle column is the length of the order number. As text, 'SO-999' sorts
-- after 'SO-1000'. Sorting by length first puts SO-1000 after SO-999, as a
-- person expects.
create index orders_newest_first_idx
  on orders (org_id, ordered_on desc, (length(order_no)) desc, order_no desc);
