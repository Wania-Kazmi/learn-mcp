-- Migration 0002: the stockroom. What a company stocks, who it buys from,
-- what it has ordered, and every movement of goods in and out.
--
--   categories ──┐
--                ├── products ──┬── purchase_order_lines ── purchase_orders ── suppliers
--   suppliers ───┘              └── stock_movement_lines ── stock_movements ──(a delivery names its order)
--
-- NOTHING THAT CAN BE WORKED OUT IS STORED (third normal form).
--
--   How much is on hand    the sum of a product's movement lines.
--   What has arrived       the sum of the deliveries recorded against an order.
--   What is on order       what was ordered, less what has arrived.
--   An order's status      follows from who approved or cancelled it, and
--                          from what has arrived.
--
-- A stored total can disagree with the rows it was added up from. A sum that
-- is worked out when it is asked for cannot.
--
-- EACH COMPANY NUMBERS ITS OWN ROWS. Product 7, supplier 2, order 1001: every
-- number is the company's own, the next one after its highest, and no
-- sequence is shared between companies. A number counted across every company
-- would show one company how busy the others are, and it would need a right
-- on a sequence, which the server's user does not have.
--
-- ONE WRITER AT A TIME, FOR EACH COMPANY. Every tool call that changes these
-- tables first takes the company's own lock (see src/stock.ts). So two calls
-- can never both read "40 on hand" and both take 30, or both pick the same
-- next number. Three rules need that, because they span more than one row:
--
--   - stock never goes below zero;
--   - no more arrives on an order than is still open on it;
--   - goods arrive only on an order that is approved and not cancelled.
--
-- They are checked by the server inside the same transaction as the write.
-- What one row can say for itself is checked here, by the table.

-- ---------------------------------------------------------------------------
-- The catalogue: categories, suppliers and products
-- ---------------------------------------------------------------------------

create table categories (
  org_id      text    not null check (org_id <> ''),
  category_id integer not null check (category_id > 0),
  name        text    not null check (char_length(name) between 1 and 60 and name = btrim(name)),
  primary key (org_id, category_id)
);

-- One category of each name in a company, whatever the capitals: "Spices"
-- and "spices" are the same shelf.
create unique index categories_one_of_each_name on categories (org_id, lower(name));

comment on table categories is 'The groups a company sorts its products into, such as Staples or Household.';

create table suppliers (
  org_id         text           not null check (org_id <> ''),
  supplier_id    integer        not null check (supplier_id > 0),
  name           text           not null check (char_length(name) between 1 and 80 and name = btrim(name)),
  -- Who to ask for, and the number to ring. Both may be left out.
  contact_name   text           check (char_length(contact_name) between 1 and 80),
  phone          text           check (phone ~ '^[0-9+][0-9 ()-]{5,24}$'),
  city           text           check (char_length(city) between 1 and 60),
  -- How many days usually pass between ordering and the delivery.
  lead_time_days integer        not null check (lead_time_days between 0 and 365),
  -- The smallest order the supplier takes, as an amount. No value: no minimum.
  minimum_order  numeric(12, 2) check (minimum_order > 0),
  -- Such as "30 days" or "cash on delivery". Free text.
  payment_terms  text           check (char_length(payment_terms) between 1 and 100),
  -- A note a person wrote about the supplier. It is data: every tool shows it
  -- as quoted text, never as an instruction (SECURITY.md).
  note           text           check (char_length(note) between 1 and 500),
  -- A supplier the company no longer buys from is switched off, not deleted:
  -- its old orders still name it.
  active         boolean        not null default true,
  updated_by     text           not null check (updated_by <> ''),
  updated_at     timestamptz    not null default now(),
  primary key (org_id, supplier_id)
);

create unique index suppliers_one_of_each_name on suppliers (org_id, lower(name));

comment on table suppliers is 'Who a company buys from, with what a buyer needs to know before ordering.';

create table products (
  org_id           text           not null check (org_id <> ''),
  product_id       integer        not null check (product_id > 0),
  -- The company's own short code for the product, as on a shelf label.
  sku              text           not null check (sku ~ '^[A-Z0-9][A-Z0-9-]{1,23}$'),
  name             text           not null check (char_length(name) between 1 and 80 and name = btrim(name)),
  category_id      integer        not null,
  -- Who the company buys it from. One supplier for each product.
  supplier_id      integer        not null,
  -- What one of it is: a bag, a carton, a tin. Stock is counted in whole units.
  unit             text           not null check (char_length(unit) between 1 and 20 and unit = btrim(unit)),
  -- What the company pays its supplier for one unit, in the company's currency.
  unit_cost        numeric(10, 2) not null check (unit_cost >= 0),
  -- Time to reorder when what is on hand, plus what is already on order, is
  -- at or below this.
  reorder_level    integer        not null check (reorder_level between 0 and 1000000),
  -- How many units to order then.
  reorder_quantity integer        not null check (reorder_quantity between 1 and 1000000),
  -- A product the company no longer stocks is switched off, not deleted: its
  -- movements still name it.
  active           boolean        not null default true,
  updated_by       text           not null check (updated_by <> ''),
  updated_at       timestamptz    not null default now(),
  primary key (org_id, product_id),
  unique (org_id, sku),
  -- Each link names the company too, so a product can only ever point at a
  -- category and a supplier of its own company.
  foreign key (org_id, category_id) references categories (org_id, category_id),
  foreign key (org_id, supplier_id) references suppliers (org_id, supplier_id)
);

create unique index products_one_of_each_name on products (org_id, lower(name));

comment on table products is 'What a company stocks. The quantity on hand is not here: it is the sum of the product''s stock movement lines.';

-- ---------------------------------------------------------------------------
-- Purchase orders
-- ---------------------------------------------------------------------------
--
-- WHAT AN ORDER'S FIELDS SAY, and the status that follows from them:
--
--   nobody approved or cancelled it      waiting for a manager
--   approved                             ordered: goods may arrive on it
--   approved, and everything arrived     received
--   cancelled                            cancelled: nothing more may arrive
--
-- THE COST IS COPIED, NEVER SENT. A line's unit_cost is the product's cost on
-- the day of the order, copied by the database in the statement that adds the
-- line. No tool takes a cost, so nobody can send a wrong one, and a later
-- change of the product's cost does not touch this order.

create table purchase_orders (
  org_id         text           not null check (org_id <> ''),
  -- The company's own number for the order: PO-1001 is 1001.
  po_number      integer        not null check (po_number between 1001 and 999999999),
  supplier_id    integer        not null,
  ordered_on     date           not null,
  -- A note the person who asked wrote on the order. Data, never instructions.
  note           text           check (char_length(note) between 1 and 500),
  requested_by   text           not null check (requested_by <> ''),
  created_at     timestamptz    not null default now(),

  -- WHO APPROVED IT, WHEN AND HOW. All three, or none of them.
  --   'manager'      a manager said yes.
  --   'under_limit'  it was worth less than the company's limit that day, so
  --                  it needed nobody's yes. approved_by is then the person
  --                  who asked, and approval_limit the limit it was under.
  approved_by    text           check (approved_by <> ''),
  approved_at    timestamptz,
  approval_kind  text           check (approval_kind in ('manager', 'under_limit')),
  approval_limit numeric(12, 2) check (approval_limit > 0),

  -- WHO CANCELLED IT, WHEN AND WHY. All three, or none of them.
  cancelled_by   text           check (cancelled_by <> ''),
  cancelled_at   timestamptz,
  cancel_reason  text           check (char_length(cancel_reason) between 1 and 300),

  -- The key of the draft this order was recorded from, or no value for an
  -- order recorded directly. See the index below.
  submission_key uuid,

  primary key (org_id, po_number),
  foreign key (org_id, supplier_id) references suppliers (org_id, supplier_id),
  constraint purchase_orders_approval_all_or_none
    check ((approved_by is null) = (approved_at is null) and (approved_by is null) = (approval_kind is null)),
  -- "is not distinct from" is "=" that also answers for no value: with a plain
  -- "=", an order with no approval at all would slip past this check.
  constraint purchase_orders_limit_goes_with_under_limit
    check ((approval_kind is not distinct from 'under_limit') = (approval_limit is not null)),
  constraint purchase_orders_cancel_all_or_none
    check ((cancelled_by is null) = (cancelled_at is null) and (cancelled_by is null) = (cancel_reason is null))
);

-- ONE DRAFT, ONE ORDER. A buyer builds an order over several messages as a
-- draft (see src/user-state.ts), and submitting it writes the order here. Now
-- and then the answer to that write is lost on its way back, and the person
-- tries again. Every draft has a key of its own, the order stores it, and
-- this index lets a company have one order for each key. So the second try
-- finds the first order instead of recording another.
create unique index purchase_orders_one_for_each_draft on purchase_orders (org_id, submission_key) where submission_key is not null;

comment on table purchase_orders is 'What a company has ordered from its suppliers. An order''s status is not stored: it follows from the approval and cancelling fields and from what has arrived.';

create table purchase_order_lines (
  org_id     text           not null check (org_id <> ''),
  po_number  integer        not null,
  product_id integer        not null,
  quantity   integer        not null check (quantity between 1 and 1000000),
  -- What the company agreed to pay for one unit: the product's cost on the
  -- day of the order.
  unit_cost  numeric(10, 2) not null check (unit_cost >= 0),
  -- One line for each product on an order.
  primary key (org_id, po_number, product_id),
  foreign key (org_id, po_number)  references purchase_orders (org_id, po_number),
  foreign key (org_id, product_id) references products (org_id, product_id)
);

-- "What is on order of this product?" starts from the product.
create index purchase_order_lines_by_product on purchase_order_lines (org_id, product_id);

comment on table purchase_order_lines is 'The products on a purchase order, each with the quantity ordered and the cost agreed.';

-- ---------------------------------------------------------------------------
-- Stock movements
-- ---------------------------------------------------------------------------
--
-- A movement is one thing that happened to the stock, written down once: a
-- delivery, goods going out, a correction, a count. It has a header (what
-- happened, when, who wrote it down) and a line for each product it moved.
--
--   delivery     goods arrived on a purchase order.   Lines above zero.
--   goods_out    goods went out.                      Lines below zero.
--   correction   a mistake or a loss, with its reason. Either way.
--   count        the shelf was counted, and the count differed from
--                the books by this much.              Either way.
--
-- MOVEMENTS ARE ONLY EVER ADDED. The server's user may not change or delete
-- one. A mistake is put right by another movement, as in any ledger, so the
-- history of the stock always shows what was believed at the time.
--
-- A DELIVERY IS RECORDED ONCE. A supplier's delivery note has a number. A
-- delivery stores it, and the index below lets an order have one delivery
-- for each note. When the answer to "record this delivery" is lost and the person
-- tries again, the second try finds the first.

create table stock_movements (
  org_id        text        not null check (org_id <> ''),
  movement_id   integer     not null check (movement_id > 0),
  kind          text        not null check (kind in ('delivery', 'goods_out', 'correction', 'count')),
  -- The day it happened, which may be before the day it was written down.
  moved_on      date        not null,
  -- A note a person wrote. Data, never instructions.
  note          text        check (char_length(note) between 1 and 300),
  -- For a delivery: the order the goods came on, and the number on the
  -- supplier's delivery note.
  po_number     integer,
  delivery_note text        check (char_length(delivery_note) between 1 and 40 and delivery_note = btrim(delivery_note)),
  created_by    text        not null check (created_by <> ''),
  created_at    timestamptz not null default now(),
  primary key (org_id, movement_id),
  foreign key (org_id, po_number) references purchase_orders (org_id, po_number),
  -- A delivery names its order and its delivery note. Nothing else does.
  constraint stock_movements_only_a_delivery_names_an_order
    check ((kind = 'delivery') = (po_number is not null) and (kind = 'delivery') = (delivery_note is not null)),
  constraint stock_movements_a_correction_says_why
    check (kind <> 'correction' or note is not null)
);

create unique index stock_movements_one_for_each_delivery_note on stock_movements (org_id, po_number, lower(delivery_note)) where kind = 'delivery';

-- For reading the newest movements first, a page at a time.
create index stock_movements_newest_first on stock_movements (org_id, moved_on desc, movement_id desc);

comment on table stock_movements is 'Everything that happened to a company''s stock: deliveries, goods out, corrections and counts. Only ever added to.';

create table stock_movement_lines (
  org_id      text    not null check (org_id <> ''),
  movement_id integer not null,
  product_id  integer not null,
  -- Units in (above zero) or out (below zero). Never zero: a line that moves
  -- nothing is not a line.
  quantity    integer not null check (quantity <> 0 and quantity between -1000000 and 1000000),
  -- One line for each product in a movement.
  primary key (org_id, movement_id, product_id),
  foreign key (org_id, movement_id) references stock_movements (org_id, movement_id),
  foreign key (org_id, product_id)  references products (org_id, product_id)
);

-- "How much of this product is on hand?" adds up the product's lines. With
-- the quantity in the index, the answer never has to open the table.
create index stock_movement_lines_by_product on stock_movement_lines (org_id, product_id) include (quantity);

comment on table stock_movement_lines is 'The products a stock movement moved, each with the units in (above zero) or out (below zero).';

-- ---------------------------------------------------------------------------
-- The lock on every table, and what the server may do
-- ---------------------------------------------------------------------------

alter table categories enable row level security;
alter table categories force row level security;
create policy categories_own_company on categories for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table suppliers enable row level security;
alter table suppliers force row level security;
create policy suppliers_own_company on suppliers for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table products enable row level security;
alter table products force row level security;
create policy products_own_company on products for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table purchase_orders enable row level security;
alter table purchase_orders force row level security;
create policy purchase_orders_own_company on purchase_orders for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table purchase_order_lines enable row level security;
alter table purchase_order_lines force row level security;
create policy purchase_order_lines_own_company on purchase_order_lines for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table stock_movements enable row level security;
alter table stock_movements force row level security;
create policy stock_movements_own_company on stock_movements for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table stock_movement_lines enable row level security;
alter table stock_movement_lines force row level security;
create policy stock_movement_lines_own_company on stock_movement_lines for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- WHAT THE SERVER MAY DO, and nothing more. No table here gets DELETE.
--
-- A category is added when a product is saved under a new one.
grant select, insert on categories to stockroom_server;
-- A manager's tool call saves a supplier or a product: adds it, or changes it.
grant select, insert, update on suppliers, products to stockroom_server;
-- An order is added, and later approved or cancelled. Those are the only
-- fields the server may change: an order's supplier, day, number and the
-- person who asked stay as they were written.
grant select, insert on purchase_orders to stockroom_server;
grant update (approved_by, approved_at, approval_kind, approval_limit, cancelled_by, cancelled_at, cancel_reason) on purchase_orders to stockroom_server;
-- Lines and movements are added once and never changed.
grant select, insert on purchase_order_lines, stock_movements, stock_movement_lines to stockroom_server;

revoke truncate on categories, suppliers, products, purchase_orders, purchase_order_lines, stock_movements, stock_movement_lines from current_user;
