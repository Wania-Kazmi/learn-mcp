-- Migration 0002: first normal form (1NF).
--
-- THE RULE: every cell holds one value, and every row can be told apart by a key.
--
-- WHAT BREAKS IT in staging.flat_sales:
--   * product_name, category, quantity and unit_price hold two values in
--     rows 1, 36 and 39, for example product_name = 'Daal Chana 1kg, Biryani Masala x12'.
--   * quantity and unit_price are text, so the database cannot add them up.
--   * The only key is the spreadsheet's row number, which says nothing about the sale.
--
-- THE FIX: one row for each product on each order, with real numbers, and a key
-- made of facts: an order holds a product once, so (order_no, product_name)
-- identifies a row.

create table staging.sales_1nf (
  org_id         text           not null,
  order_no       text           not null,
  order_date     date           not null,
  customer_name  text           not null,
  customer_email text           not null,
  customer_city  text           not null,
  product_name   text           not null,
  category       text           not null,
  quantity       integer        not null check (quantity > 0),
  unit_price     numeric(12, 2) not null check (unit_price >= 0),

  primary key (org_id, order_no, product_name)
);

-- string_to_array splits a cell at its commas: 'a, b' becomes the list {a, b}.
-- unnest then turns the four lists into rows, side by side: the first product
-- with the first category, quantity and price, the second with the second.
-- A cell with one value simply gives one row.
insert into staging.sales_1nf
  (org_id, order_no, order_date, customer_name, customer_email, customer_city, product_name, category, quantity, unit_price)
select
  flat.org_id,
  flat.order_no,
  flat.order_date,
  flat.customer_name,
  flat.customer_email,
  flat.customer_city,
  trim(cell.product_name),
  trim(cell.category),
  trim(cell.quantity)::integer,
  trim(cell.unit_price)::numeric
from staging.flat_sales as flat
cross join lateral unnest(
  string_to_array(flat.product_name, ','),
  string_to_array(flat.category, ','),
  string_to_array(flat.quantity, ','),
  string_to_array(flat.unit_price, ',')
) as cell (product_name, category, quantity, unit_price);
