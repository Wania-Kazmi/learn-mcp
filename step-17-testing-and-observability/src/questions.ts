// The ten business questions this server can answer.
//
// Each question is a fixed SQL text, written and reviewed here. The model
// chooses a question by its name. It can never send SQL of its own, so it can
// never ask for something these queries do not allow.
//
// Four rules hold in every query below:
//   1. $1 is the caller's company, and every table is filtered by it.
//   2. Every join also matches org_id, so a row can only meet rows of its own company.
//   3. Results are cast to text, whole numbers or plain numbers (see db.ts).
//   4. $4 is the most rows to return. No answer is ever longer than MOST_ROWS,
//      so an answer always fits in what a model can read at once.

import type { Database } from "./db";
import type { DateRange } from "./periods";
import type { Table } from "./results";

/** $2 and $3 are the first day of the period and the first day after it. A null means no limit. */
export const IN_PERIOD = `
  and ($2::date is null or o.ordered_on >= $2::date)
  and ($3::date is null or o.ordered_on <  $3::date)`;

/** What one line of one order is worth. */
export const LINE_TOTAL = "i.quantity * i.unit_price";

/** No answer holds more rows than this, whatever the question and the period. */
export const MOST_ROWS = 50;

type Question = {
  title: string;
  /** Told to the model, so it can choose the right question. */
  answers: string;
  /** True when the caller's limit decides how many rows come back. Otherwise it is MOST_ROWS. */
  takesLimit: boolean;
  /**
   * True when the rows are months, oldest first. When there are too many, the
   * newest months are the ones kept, because they are the ones people ask about.
   */
  newestKept?: boolean;
  sql: string;
};

export const QUESTIONS = {
  monthly_revenue: {
    title: "Revenue by month",
    answers: "How much was sold in each month, and in how many orders.",
    takesLimit: false,
    newestKept: true,
    // The inner query takes the newest months, and the outer one puts them
    // back in the order of a calendar.
    sql: `
      select month, orders, revenue
      from (
        select to_char(o.ordered_on, 'YYYY-MM')  as month,
               count(distinct o.order_id)::int   as orders,
               sum(${LINE_TOTAL})::float8        as revenue
        from orders o
        join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
        where o.org_id = $1 ${IN_PERIOD}
        group by to_char(o.ordered_on, 'YYYY-MM')
        order by month desc
        limit $4
      ) as newest
      order by month`,
  },

  top_products: {
    title: "Best-selling products",
    answers: "Which products brought in the most money, and how many units of each were sold.",
    takesLimit: true,
    sql: `
      select p.name                      as product,
             c.name                      as category,
             sum(i.quantity)::int        as units_sold,
             sum(${LINE_TOTAL})::float8  as revenue
      from order_items i
      join orders o     on o.org_id = i.org_id and o.order_id = i.order_id
      join products p   on p.org_id = i.org_id and p.product_id = i.product_id
      join categories c on c.org_id = p.org_id and c.category_id = p.category_id
      where i.org_id = $1 ${IN_PERIOD}
      group by p.name, c.name
      order by revenue desc, product
      limit $4`,
  },

  best_customers: {
    title: "Best customers",
    answers: "Which customers bought the most, with their city and their number of orders.",
    takesLimit: true,
    // Grouped by the customer's id. Two shops may share a name and a city,
    // and they must stay two rows.
    sql: `
      select cu.name                       as customer,
             cu.city                       as city,
             count(distinct o.order_id)::int as orders,
             sum(${LINE_TOTAL})::float8    as revenue
      from customers cu
      join orders o      on o.org_id = cu.org_id and o.customer_id = cu.customer_id
      join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
      where cu.org_id = $1 ${IN_PERIOD}
      group by cu.customer_id, cu.name, cu.city
      order by revenue desc, customer, cu.customer_id
      limit $4`,
  },

  revenue_by_category: {
    title: "Revenue by category",
    answers: "How the sales split between product categories, with each one's share of the total.",
    takesLimit: false,
    // The share divides by the total of all categories. When everything in
    // the period was free, that total is 0 and nothing can be divided by it:
    // nullif turns the 0 into "no value", and the share is then shown as 0.
    sql: `
      select c.name                      as category,
             sum(i.quantity)::int        as units_sold,
             sum(${LINE_TOTAL})::float8  as revenue,
             coalesce(round(100 * sum(${LINE_TOTAL}) / nullif(sum(sum(${LINE_TOTAL})) over (), 0), 1), 0)::float8 as percent_of_revenue
      from order_items i
      join orders o     on o.org_id = i.org_id and o.order_id = i.order_id
      join products p   on p.org_id = i.org_id and p.product_id = i.product_id
      join categories c on c.org_id = p.org_id and c.category_id = p.category_id
      where i.org_id = $1 ${IN_PERIOD}
      group by c.name
      order by revenue desc, category
      limit $4`,
  },

  revenue_by_city: {
    title: "Revenue by city",
    answers:
      "Where the customers are: sales, orders and number of customers for each city. A customer counts under the city they are in today, also for orders from before they moved.",
    takesLimit: false,
    sql: `
      select cu.city                            as city,
             count(distinct cu.customer_id)::int as customers,
             count(distinct o.order_id)::int    as orders,
             sum(${LINE_TOTAL})::float8         as revenue
      from customers cu
      join orders o      on o.org_id = cu.org_id and o.customer_id = cu.customer_id
      join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
      where cu.org_id = $1 ${IN_PERIOD}
      group by cu.city
      order by revenue desc, city
      limit $4`,
  },

  average_order_value: {
    title: "Average order value by month",
    answers: "What a typical order is worth in each month.",
    takesLimit: false,
    newestKept: true,
    sql: `
      select month, orders, average_order_value
      from (
        select to_char(o.ordered_on, 'YYYY-MM') as month,
               count(distinct o.order_id)::int  as orders,
               round(sum(${LINE_TOTAL}) / count(distinct o.order_id), 2)::float8 as average_order_value
        from orders o
        join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
        where o.org_id = $1 ${IN_PERIOD}
        group by to_char(o.ordered_on, 'YYYY-MM')
        order by month desc
        limit $4
      ) as newest
      order by month`,
  },

  recent_orders: {
    title: "Most recent orders",
    answers: "The latest orders, newest first: order number, date, customer, number of products and total.",
    takesLimit: true,
    // On one day, the longer order number is the newer one: as text "SO-999"
    // would sort after "SO-1000", so the length is compared first.
    sql: `
      select o.order_no                           as order_no,
             to_char(o.ordered_on, 'YYYY-MM-DD')  as ordered_on,
             cu.name                              as customer,
             count(*)::int                        as products,
             sum(${LINE_TOTAL})::float8           as total
      from orders o
      join customers cu  on cu.org_id = o.org_id and cu.customer_id = o.customer_id
      join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
      where o.org_id = $1 ${IN_PERIOD}
      group by o.order_no, o.ordered_on, cu.name
      order by o.ordered_on desc, length(o.order_no) desc, o.order_no desc
      limit $4`,
  },

  repeat_customers: {
    title: "Customers who came back",
    answers: "Customers with more than one order, with their first and latest order dates.",
    takesLimit: true,
    sql: `
      select cu.name                                   as customer,
             cu.city                                   as city,
             count(*)::int                             as orders,
             to_char(min(o.ordered_on), 'YYYY-MM-DD')  as first_order,
             to_char(max(o.ordered_on), 'YYYY-MM-DD')  as latest_order
      from customers cu
      join orders o on o.org_id = cu.org_id and o.customer_id = cu.customer_id
      where cu.org_id = $1 ${IN_PERIOD}
      group by cu.customer_id, cu.name, cu.city
      having count(*) > 1
      order by orders desc, customer, cu.customer_id
      limit $4`,
  },

  slow_products: {
    title: "Slowest-selling products",
    answers: "Which products sold the fewest units, including products that did not sell at all.",
    takesLimit: true,
    // The "left join" keeps every product, also one with no sale in the
    // period. Its units then count as 0 instead of the product disappearing.
    sql: `
      select p.name                                          as product,
             c.name                                          as category,
             coalesce(sum(sold.quantity), 0)::int            as units_sold,
             to_char(max(sold.ordered_on), 'YYYY-MM-DD')     as last_sold_on
      from products p
      join categories c on c.org_id = p.org_id and c.category_id = p.category_id
      left join (
        select i.org_id, i.product_id, i.quantity, o.ordered_on
        from order_items i
        join orders o on o.org_id = i.org_id and o.order_id = i.order_id
        where i.org_id = $1 ${IN_PERIOD}
      ) sold on sold.org_id = p.org_id and sold.product_id = p.product_id
      where p.org_id = $1
      group by p.name, c.name
      order by units_sold, product
      limit $4`,
  },

  price_changes: {
    title: "Products sold at more than one price",
    answers:
      "Which products were charged at different prices over time, with today's list price. It shows why each order line keeps its own price.",
    takesLimit: false,
    sql: `
      select p.name                           as product,
             p.list_price::float8             as list_price_today,
             min(i.unit_price)::float8        as lowest_price_charged,
             max(i.unit_price)::float8        as highest_price_charged,
             count(distinct i.unit_price)::int as different_prices
      from products p
      join order_items i on i.org_id = p.org_id and i.product_id = p.product_id
      join orders o      on o.org_id = i.org_id and o.order_id = i.order_id
      where p.org_id = $1 ${IN_PERIOD}
      group by p.name, p.list_price
      having count(distinct i.unit_price) > 1
      order by product
      limit $4`,
  },
} as const satisfies Record<string, Question>;

export type QuestionName = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

/** An answer, and whether the question has more rows than the answer holds. */
export type Answer = Table & { moreRows: boolean };

/**
 * Runs one named question for one company, and returns the rows.
 *
 * It asks the database for one row more than it will return. If that extra
 * row comes back, there are more, and the answer says so instead of ending
 * as if it were complete.
 */
export async function answer(
  db: Database,
  orgId: string,
  name: QuestionName,
  range: DateRange,
  limit: number,
): Promise<Answer> {
  const question: Question = QUESTIONS[name];
  const most = question.takesLimit ? Math.min(limit, MOST_ROWS) : MOST_ROWS;

  const table = await db(question.sql, [orgId, range.from, range.to, most + 1]);
  const moreRows = table.rows.length > most;
  // Months come oldest first, so the row that is one too many is the first one.
  const rows = !moreRows ? table.rows : question.newestKept ? table.rows.slice(-most) : table.rows.slice(0, most);

  return { columns: table.columns, rows, moreRows };
}
