-- Migration 0016: an order remembers the draft it was recorded from.
--
-- From step 11 a user can build an order over several messages, as a draft
-- that is kept in a Durable Object (see src/user-state.ts), and then submit
-- it. Submitting writes the order here.
--
-- THE PROBLEM. Now and then the answer to that write is lost on its way
-- back. The server then does not know whether the order was saved, and the
-- user tries again. Without anything to tell the two tries apart, the second
-- one would record the order a second time.
--
-- THE ANSWER. Every draft has a key of its own, a random id. The order that
-- is recorded from it stores that key, and the index below lets a company
-- have only one order for each key. So a second try finds the first order,
-- and one draft can only ever become one order.
--
-- An order that is recorded directly, with create_order, has no key.

alter table orders
  add column submission_key text
    check (submission_key is null or submission_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');

comment on column orders.submission_key is 'The key of the draft this order was recorded from, or NULL for an order recorded directly. A company has at most one order for each key.';

-- One order for each key, in each company. The company comes first, as in
-- every key of this table: a draft's key means nothing outside its company.
create unique index orders_one_for_each_submission on orders (org_id, submission_key) where submission_key is not null;
