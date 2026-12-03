-- Migration 0003: second normal form (2NF).
--
-- THE RULE: when the key is made of more than one column, every other column
-- must depend on the whole key, not on a part of it.
--
-- WHAT BREAKS IT in staging.sales_1nf, whose key is (order_no, product_name):
--   * order_date, customer_name, customer_email and customer_city depend on
--     order_no alone. The order's date is the same whatever was bought.
--   * category depends on product_name alone. Rice is a staple on every order.
--   * Only quantity and unit_price need both: how many of this product, at
--     what price, on this order.
--
-- THE FIX: three tables. Facts about an order go in one, facts about a product
-- in another, and facts about one product on one order stay in the third.

-- First, a decision only a person can make. The sheet types one product two
-- ways and one category two ways. They are the same thing, so they get one
-- spelling. Without this, the database would count them as different.
update staging.sales_1nf set product_name = 'Cooking Oil 5L' where product_name = 'Cooking Oil 5 Ltr';
update staging.sales_1nf set category = 'Tea & Drinks' where category = 'Beverages';

create table staging.orders_2nf (
  org_id         text not null,
  order_no       text not null,
  order_date     date not null,
  customer_name  text not null,
  customer_email text not null,
  customer_city  text not null,

  primary key (org_id, order_no)
);

create table staging.products_2nf (
  org_id       text not null,
  product_name text not null,
  category     text not null,

  primary key (org_id, product_name)
);

create table staging.order_items_2nf (
  org_id       text           not null,
  order_no     text           not null,
  product_name text           not null,
  quantity     integer        not null check (quantity > 0),
  unit_price   numeric(12, 2) not null check (unit_price >= 0),

  primary key (org_id, order_no, product_name),
  -- A foreign key: this row may only name an order and a product that exist.
  foreign key (org_id, order_no) references staging.orders_2nf (org_id, order_no),
  foreign key (org_id, product_name) references staging.products_2nf (org_id, product_name)
);

-- "select distinct" keeps one copy of each different row. An order with three
-- lines repeated its date and customer three times, and now has them once.
insert into staging.orders_2nf (org_id, order_no, order_date, customer_name, customer_email, customer_city)
select distinct org_id, order_no, order_date, customer_name, customer_email, customer_city
from staging.sales_1nf;

insert into staging.products_2nf (org_id, product_name, category)
select distinct org_id, product_name, category
from staging.sales_1nf;

insert into staging.order_items_2nf (org_id, order_no, product_name, quantity, unit_price)
select org_id, order_no, product_name, quantity, unit_price
from staging.sales_1nf;
