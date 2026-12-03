-- Migration 0009: an order number is at most 64 characters.
--
-- list_orders remembers the last order of a page inside its cursor, and a
-- cursor is checked like any other input: the order number in it may be at
-- most 64 characters (see src/cursor.ts). The table had no such limit. An
-- order number longer than that, from a future import for example, would end
-- a page with a cursor that the server itself refuses, and paging would stop.
--
-- So the table gets the same limit, and the two can never disagree. The
-- numbers the server gives out look like SO-1124, far below it.

alter table orders add constraint orders_order_no_length check (char_length(order_no) <= 64);
