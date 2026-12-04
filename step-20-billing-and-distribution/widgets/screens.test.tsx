// What the screens draw.
//
// Each screen is drawn here to HTML, the way React draws it first, from data
// in the tool's own shape and with a stand-in for the chat app. That checks
// the markup: what is shown, how it is written, and which buttons a person is
// offered. What happens when a button is pressed was checked in a real
// browser (see NOTES.md).
//
// This file is in widgets/ because it is checked with the browser's types
// (widgets/tsconfig.json), like the screens themselves.

import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { OrderFormData, OrdersPage, RecordedOrder, ReportFigures, ReportScreenData, SalesSummary } from "../src/widget-contract";
import type { Arrived } from "./answers";
import type { Looked } from "./draft";
import type { Host } from "./host";
import { Form, Receipt, Unsure } from "./screens/order-form";
import { Table } from "./screens/orders-table";
import { Chart } from "./screens/sales-chart";
import { ReportView } from "./screens/task-status";
import { Shell } from "./ui";

const EVERYTHING = { callTools: true, tellModel: true, sendMessage: true, openLinks: true };
const NOTHING = { callTools: false, tellModel: false, sendMessage: false, openLinks: false };

/** A stand-in for the chat app. It allows what it is told to, and answers nothing. */
function host<T>(arrived: Arrived<T>, can = EVERYTHING, connectionProblem: string | null = null): Host<T> {
  return {
    arrived,
    connectionProblem,
    can,
    call: async () => ({ kind: "problem", why: "not-sent", message: "not in this test" }),
    tellModel: async () => {},
    say: async () => true,
    openLink: async () => true,
    insets: { top: 0, right: 0, bottom: 0, left: 0 },
  };
}
const draw = (screen: ReactNode): string => renderToStaticMarkup(screen);
/** How often a piece of markup comes up. */
const times = (html: string, piece: string): number => html.split(piece).length - 1;

const order = (n: number, more: Partial<OrdersPage["orders"][number]> = {}) => ({ order_no: `SO-${1000 + n}`, ordered_on: "2026-11-05", customer: "Lahore Traders", city: "Lahore", products: 2, units: 30, total: 60_450, ...more });
const page = (orders: OrdersPage["orders"], nextCursor: string | null, matching = 123): OrdersPage => ({
  orders,
  returned: orders.length,
  nextCursor,
  matching: { orders: matching, revenue: 6_406_310, firstOrderOn: "2026-01-02", lastOrderOn: "2026-11-27" },
  search: { from_date: "2026-10-01", to_date: "2026-10-31", customer: "traders", product: null },
});

describe("the frame around every screen", () => {
  const inside = (arrived: Arrived<string>, connectionProblem: string | null = null) =>
    draw(
      <Shell host={host(arrived, EVERYTHING, connectionProblem)} title="Orders" waiting="Loading the orders…">
        {(data) => <p>{data}</p>}
      </Shell>,
    );

  it("says what it is waiting for until the tool's result arrives", () => {
    expect(inside({ kind: "waiting" })).toContain('<h1>Orders</h1><p class="notice waiting" role="status">Loading the orders…</p>');
  });

  it("shows the reason, as an alert, when there is no data", () => {
    const html = inside({ kind: "problem", why: "refused", message: "The sales database did not answer in time." });
    expect(html).toContain('<p class="notice problem" role="alert">The sales database did not answer in time.</p>');
    expect(inside({ kind: "waiting" }, "This screen could not connect to the chat app.")).toContain('role="alert">This screen could not connect to the chat app.</p>');
  });

  it("draws the screen once the data is there", () => {
    expect(inside({ kind: "data", data: "the data" })).toContain("<p>the data</p>");
    expect(inside({ kind: "data", data: "the data" })).not.toContain("notice");
  });
});

describe("the orders table", () => {
  const table = (first: OrdersPage, can = EVERYTHING) => draw(<Table first={first} host={host({ kind: "data", data: first }, can)} />);

  it("draws one row for each order, with money and days written for a person", () => {
    const html = table(page([order(1), order(2, { customer: "Karachi Foods", city: "Karachi", total: 1234.5 })], "a-cursor"));

    expect(times(html, "<tr>")).toBe(4); // the head, two orders, the foot
    expect(html).toContain('<th scope="row">SO-1001</th><td>5 Nov 2026</td><td>Lahore Traders</td><td>Lahore</td><td class="num">2</td><td class="num">30</td><td class="num">Rs 60,450</td>');
    expect(html).toContain('<td class="num">Rs 1,234.50</td>');
    // The foot adds up what is shown, and the line above says what the whole search is worth.
    expect(html).toContain('<td colSpan="6">The 2 orders shown</td><td class="num">Rs 61,684.50</td>');
    expect(html).toContain('<p class="sub">123 orders worth Rs 6,406,310, 1 Oct 2026 to 31 Oct 2026, customer contains &quot;traders&quot;</p>');
    expect(html).toContain("Showing 2 of 123");
  });

  it("offers Show more only when there is a next page and the chat app lets a screen call tools", () => {
    const more = '<button type="button">Show more</button>';
    expect(table(page([order(1)], "a-cursor"))).toContain(more);
    expect(table(page([order(1)], null))).not.toContain("Show more");
    const noTools = table(page([order(1)], "a-cursor"), NOTHING);
    expect(noTools).not.toContain("<button");
    expect(noTools).toContain("There are more orders. Ask for the next page in the chat.");
    // On the last page there is neither a button nor a hint.
    expect(table(page([order(1)], null), NOTHING)).not.toContain("Ask for the next page");
  });

  it("says so when no order matches, and draws no table", () => {
    const html = table(page([], null, 0));
    expect(html).toContain("No orders match this search.");
    expect(html).not.toContain("<table");
  });

  it("names the table for a screen reader, in words that are on the page and not on show", () => {
    // The "hidden" attribute would take the words away from a screen reader as well.
    const html = table(page([order(1)], null));
    expect(html).toContain('<caption class="unseen">The company&#x27;s orders, newest first</caption>');
    expect(html).not.toContain("hidden");
  });

  it("writes what the data says as text, never as markup", () => {
    const html = table(page([order(1, { customer: '<img src=x onerror="alert(1)">', city: "<b>Lahore</b>" })], null));
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  });
});

describe("the sales chart", () => {
  const summary = (more: Partial<SalesSummary> = {}): SalesSummary => ({
    columns: ["product", "category", "units_sold", "revenue"],
    rows: [
      { product: "Cooking Oil 5L", category: "Oil & Ghee", units_sold: 400, revenue: 1_000_000 },
      { product: "Sugar 5kg", category: "Staples", units_sold: 458, revenue: 250_000 },
    ],
    groupBy: "product",
    dates: { from_date: "2026-01-01", to_date: "2026-12-31" },
    totals: { orders: 113, units: 4294, revenue: 5_797_370, averageOrderValue: 51_304.16 },
    notShown: { groups: 3, revenue: 142_220 },
    limit: 12,
    ...more,
  });
  const chart = (first: SalesSummary, can = EVERYTHING) => draw(<Chart first={first} host={host({ kind: "data", data: first }, can)} />);

  it("shows the totals, and one bar for each group with its amount in words", () => {
    const html = chart(summary());

    expect(html).toContain("<h1>Sales by product</h1>");
    expect(html).toContain('<p class="sub">1 Jan 2026 to 31 Dec 2026</p>');
    expect(html).toContain("<dt>Revenue</dt><dd>Rs 5,797,370</dd>");
    expect(html).toContain("<dt>Orders</dt><dd>113</dd>");
    expect(html).toContain("<dt>Average order</dt><dd>Rs 51,304.16</dd>");
    expect(times(html, "<li>")).toBe(2);
    expect(html).toContain('<span class="who">Cooking Oil 5L<small>Oil &amp; Ghee, 400 units</small></span>');
    // The bar is decoration: its length is in the style, and the amount is in words beside it.
    expect(html).toContain('<span class="fill" style="width:100%" aria-hidden="true"></span><span class="amount">Rs 1,000,000</span>');
    expect(html).toContain('style="width:25%"');
    expect(html).toContain("And 3 more products worth Rs 142,220 together.");
  });

  it("offers the three splits only where the chat app lets a screen call tools, and marks the one shown", () => {
    const html = chart(summary());
    expect(html).toContain('<button type="button" aria-pressed="false">By month</button><button type="button" aria-pressed="true">By product</button><button type="button" aria-pressed="false">By customer</button>');
    expect(chart(summary(), NOTHING)).not.toContain("<button");
  });

  it("says so when nothing was sold, and names what is left out by what it is", () => {
    const none = chart(summary({ rows: [], totals: { orders: 0, units: 0, revenue: 0, averageOrderValue: 0 }, notShown: { groups: 0, revenue: 0 } }));
    expect(none).toContain("No sales in these days.");
    expect(none).not.toContain('class="bars"');
    expect(none).not.toContain("more product");
    expect(chart(summary({ groupBy: "customer", rows: [], notShown: { groups: 1, revenue: 10 } }))).toContain("And 1 more customer worth Rs 10 together.");
  });
});

describe("the order form", () => {
  const data = (more: Partial<OrderFormData> = {}): OrderFormData => ({
    customers: [{ name: "Karachi Foods", city: "Karachi", email: "orders@karachifoods.example" }, { name: "Lahore Traders", city: "Lahore", email: "buying@lahoretraders.example" }],
    products: [{ name: "Cooking Oil 5L", category: "Oil & Ghee", list_price: 3150 }, { name: "Sugar 5kg", category: "Staples", list_price: 800 }],
    moreCustomers: false,
    moreProducts: false,
    customer: null,
    customerSearch: null,
    orderedOn: { today: "2026-11-15", earliest: "2025-11-14", latest: "2026-11-16" },
    ...more,
  });
  const form = (first: OrderFormData, can = EVERYTHING) => draw(<Form form={first} host={host({ kind: "data", data: first }, can)} />);

  it("offers the company's customers and products, and the days an order may be dated", () => {
    const html = form(data());

    // Nothing is chosen yet, so the first, empty choice is the one that is marked.
    // A customer is chosen by email, which no two customers share, and read by name and city.
    expect(html).toContain(
      '<option value="" selected="">Choose a customer</option><option value="orders@karachifoods.example">Karachi Foods (Karachi)</option><option value="buying@lahoretraders.example">Lahore Traders (Lahore)</option>',
    );
    expect(html).toContain('<option value="" selected="">Choose a product</option><option value="Cooking Oil 5L">Cooking Oil 5L</option><option value="Sugar 5kg">Sugar 5kg</option>');
    expect(html).toContain('<input id="day" type="date" min="2025-11-14" max="2026-11-16" value="2026-11-15"/>');
    expect(html).toContain('type="number" inputMode="numeric" min="1" max="100000" step="1" value="1"');
    // Every field has a name a screen reader can say.
    expect(html).toContain('<label for="customer">Customer</label>');
    expect(html).toContain('aria-label="Product on line 1"');
    expect(html).toContain('aria-label="Quantity on line 1"');
  });

  it("keeps the button off until the order is complete, and says what is missing", () => {
    const html = form(data());
    expect(html).toContain('<button type="button" class="main" disabled="">Record the order</button>');
    expect(html).toContain("<li>Choose the customer.</li><li>Add at least one product.</li>");
    // The fields can all be switched off at once, while an order is on its way or in doubt. At first they are on.
    expect(html).toContain("<fieldset>");
    expect(times(html, "<fieldset")).toBe(1);
    // It is never a form that is submitted: the frame may forbid that.
    expect(html).not.toContain("<form");
    expect(html).not.toContain('type="submit"');
  });

  it("starts with the customer the request named", () => {
    const html = form(data({ customer: "buying@lahoretraders.example" }));
    expect(html).toContain('<option value="buying@lahoretraders.example" selected="">Lahore Traders (Lahore)</option>');
    expect(html).not.toContain("<li>Choose the customer.</li>");
  });

  it("keeps two customers of the same name apart: each is its own choice", () => {
    // Two shops may share a name. With the name as the choice, the second could never be picked.
    const html = form(
      data({
        customers: [
          { name: "General Store", city: "Karachi", email: "karachi@generalstore.example" },
          { name: "General Store", city: "Lahore", email: "lahore@generalstore.example" },
          { name: "General Store", city: "Lahore", email: "second@generalstore.example" },
        ],
        customer: "lahore@generalstore.example",
      }),
    );

    expect(html).toContain('<option value="karachi@generalstore.example">General Store (Karachi)</option>');
    // Where the name and the city are the same too, the email is shown, so a person can tell them apart.
    expect(html).toContain('<option value="lahore@generalstore.example" selected="">General Store (Lahore), lahore@generalstore.example</option>');
    expect(html).toContain('<option value="second@generalstore.example">General Store (Lahore), second@generalstore.example</option>');
    expect(times(html, 'selected=""')).toBe(2); // this customer, and "Choose a product" on the one line
  });

  it("offers what the chat app allows: recording, handing the order to the chat, or neither", () => {
    expect(form(data(), { callTools: false, tellModel: false, sendMessage: true, openLinks: false })).toContain(">Send to the chat to record</button>");
    expect(form(data(), { callTools: false, tellModel: false, sendMessage: true, openLinks: false })).not.toContain("Record the order");
    const neither = form(data(), NOTHING);
    expect(neither).not.toContain('class="main"');
    expect(neither).toContain("This chat app does not let a screen record an order. Type the order in the chat instead.");
  });

  it("says when the lists are cut short, or when there is nothing to order from", () => {
    expect(form(data({ moreCustomers: true }))).toContain("Only the first 2 customers are listed.");
    expect(form(data({ moreProducts: true }))).toContain("Only the first 2 products are listed.");
    expect(form(data({ customers: [] }))).toContain("Your company has no customers yet, so there is nothing to order.");
    expect(form(data({ products: [] }))).toContain("Your company has no products yet, so there is nothing to order.");
    expect(form(data({ products: [] }))).not.toContain("<select");
  });

  it("does not say the company has no customers when only the name it was opened with fits none", () => {
    // The tool was asked for a customer whose name contains "Lahore Tradrs". The company has customers: none fits.
    const html = form(data({ customers: [], customerSearch: "Lahore Tradrs" }));
    expect(html).toContain("No customer&#x27;s name contains &quot;Lahore Tradrs&quot;. Ask in the chat to open the form again with another name, or with none.");
    expect(html).not.toContain("has no customers yet");
    // Asked for every customer, and there are none: then the company really has none.
    expect(form(data({ customers: [], customerSearch: null }))).toContain("Your company has no customers yet, so there is nothing to order.");
    // A name written as markup is text here too.
    expect(form(data({ customers: [], customerSearch: "<img src=x>" }))).not.toContain("<img");
  });

  it("writes a customer's name as text, whatever it holds", () => {
    const html = form(data({ customers: [{ name: '"><script>alert(1)</script>', city: "Karachi", email: '"><img src=x>@shop.example' }] }));
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("names its tables and the column of Remove buttons for a screen reader", () => {
    const html = form(data());
    expect(html).toContain('<caption class="unseen">The products on the order</caption>');
    expect(html).toContain('<span class="unseen">Remove</span>');
    expect(html).not.toContain("hidden");
  });
});

describe("when nobody knows whether the order was recorded", () => {
  const WORDS = "The chat app did not complete the call to create_order (Request timed out). The order may or may not have been recorded.";
  const nothing = () => {};
  const unsure = (looked: Looked | null, looking = false) => draw(<Unsure words={WORDS} looking={looking} looked={looked} onLook={nothing} onThere={nothing} onRecord={nothing} onLeave={nothing} />);
  const found = (order_no: string) => ({ order_no, ordered_on: "2026-01-15", customer: "Karachi Foods", city: "Karachi", lines: [{ product: "Daal Chana 1kg", quantity: 2, unit_price: 270, line_total: 540 }], total: 540 });

  it("says so as an alert, and offers to look for the order before anything else", () => {
    const html = unsure(null);
    expect(html).toContain(`<p class="notice problem" role="alert">${WORDS}</p>`);
    expect(html).toContain("Look for it before you record it again, or it could be recorded twice.");
    expect(html).toContain('<button type="button">Look for this order</button>');
    expect(html).toContain('<button type="button">Leave it: start a new order</button>');
  });

  it("does not offer to record again until the form has looked", () => {
    expect(unsure(null)).toContain('<button type="button" disabled="">Record it now</button>');
    // While it is looking, neither button can be pressed.
    const looking = unsure(null, true);
    expect(looking).toContain('<button type="button" disabled="">Looking…</button>');
    expect(looking).toContain('<button type="button" disabled="">Record it now</button>');
  });

  it("offers to record it once it has looked and the order is not there, and says what it found", () => {
    const html = unsure({ found: "not-there" });
    expect(html).toContain("This customer has no order of that day with these products and quantities. It was not recorded.");
    expect(html).toContain('<button type="button" class="main">Record it now</button>');
    expect(html).toContain('<button type="button">Look again</button>');
  });

  it("says which order it found with these very lines, and does not claim that it is the one", () => {
    const html = unsure({ found: "there", orders: [found("SO-1130")] });
    expect(html).toContain(
      '<p class="notice done" role="status">Order SO-1130 of this customer, dated 15 Jan 2026, has exactly these products and quantities, and is worth Rs 540. Unless you had recorded the same order before, that is this one.</p>',
    );
    // The first choice is the one that records nothing. The other says what it means to press it.
    expect(html).toContain('<button type="button" class="main">That is it: show order SO-1130</button><button type="button">It is an earlier order: record this one too</button>');
    expect(html).not.toContain("Record it now");
    expect(html).not.toContain("It was not recorded");
  });

  it("names every order it found when there are several, the newest first", () => {
    const html = unsure({ found: "there", orders: [found("SO-1131"), found("SO-1130")] });
    expect(html).toContain("2 orders of this customer, dated 15 Jan 2026, have exactly these products and quantities: SO-1131, SO-1130. The newest is SO-1131.");
    expect(html).toContain(">That is it: show order SO-1131</button>");
  });

  it("says why when it cannot tell, sends the person to the chat, and leaves the choice to them in plain words", () => {
    const html = unsure({ found: "cannot-tell", words: "The chat app did not complete the call to list_orders. You can ask for the same thing in the chat." });
    expect(html).toContain("The chat app did not complete the call to list_orders. You can ask for the same thing in the chat. Ask in the chat for this customer&#x27;s orders of that day, and look there before you record it again.");
    // The button says what the person is claiming by pressing it.
    expect(html).toContain('<button type="button">It is not there: record it</button>');
    expect(html).not.toContain("It was not recorded.");
  });
});

describe("the recorded order", () => {
  const recorded: RecordedOrder = {
    order_no: "SO-1125",
    ordered_on: "2026-11-30",
    customer: "Lahore Traders",
    city: "Lahore",
    lines: [{ product: "Cooking Oil 5L", quantity: 4, unit_price: 3150, line_total: 12_600 }, { product: "Sugar 5kg", quantity: 10, unit_price: 800, line_total: 8000 }],
    total: 20_600,
    largeSale: false,
    salesThreshold: 50_000,
  };

  it("shows the order as the server recorded it: its number, its lines at the server's prices, its total", () => {
    const html = draw(<Receipt order={recorded} onAnother={() => {}} />);

    expect(html).toContain("<h1>Order SO-1125 is recorded</h1>");
    expect(html).toContain('<p class="sub">Lahore Traders (Lahore), 30 Nov 2026</p>');
    expect(html).toContain('<th scope="row">Cooking Oil 5L</th><td class="num">4</td><td class="num">Rs 3,150</td><td class="num">Rs 12,600</td>');
    expect(html).toContain('<td colSpan="3">Total</td><td class="num">Rs 20,600</td>');
    expect(html).toContain(">Enter another order</button>");
    expect(html).not.toContain("large sale");
  });

  it("says when the order is a large sale by the company's own threshold", () => {
    const html = draw(<Receipt order={{ ...recorded, largeSale: true, salesThreshold: 20_000 }} onAnother={() => {}} />);
    expect(html).toContain("This is a large sale for your company: it is over Rs 20,000.");
    // No threshold set: nothing is said.
    expect(draw(<Receipt order={{ ...recorded, largeSale: null, salesThreshold: null }} onAnother={() => {}} />)).not.toContain("large sale");
  });
});

describe("the task status screen", () => {
  const figures: ReportFigures = {
    totals: { orders: 5, units: 50, revenue: 5000, averageOrderValue: 1000 },
    months: [
      { month: "2026-01", orders: 2, units: 20, revenue: 2000 },
      { month: "2026-02", orders: 3, units: 30, revenue: 4000 },
    ],
    topProducts: [{ product: "Sugar 5kg", revenue: 3000 }],
    otherProducts: { groups: 0, revenue: 0 },
    topCustomers: [{ customer: "Lahore Traders", revenue: 5000 }],
    otherCustomers: { groups: 0, revenue: 0 },
  };
  const year = { from: "2026-01", to: "2026-12", months: 12 };
  const view = (data: ReportScreenData, can = EVERYTHING) => draw(<ReportView first={data} host={host<ReportScreenData>({ kind: "data", data }, can)} />);

  it("shows how far a report being made has got, as a bar that a screen reader can read", () => {
    const html = view({ report: { report_id: "r1", period: year, stage: "reading", months_read: 3 } });
    expect(html).toContain("<h1>Sales report of 2026</h1>");
    expect(html).toContain("Reading the orders: 3 of 12 months.");
    expect(html).toContain('role="progressbar" aria-valuemin="0" aria-valuemax="12" aria-valuenow="3" aria-label="3 of 12 months read"');
    expect(html).toContain('style="width:25%"');
    expect(html).toContain("This screen shows the report as soon as it is made.");
  });

  it("sends the person to the chat where the chat app lets a screen call no tools", () => {
    const html = view({ report: { report_id: "r1", period: year, stage: "starting", months_read: 0 } }, NOTHING);
    expect(html).toContain("Ask in the chat how the report is doing.");
    expect(html).not.toContain("as soon as it is made");
  });

  it("shows a made report: its totals, a bar for each month with its amount in words, and the best products and customers", () => {
    // A task's result: the made report, with no stage.
    const html = view({ report: { report_id: "r1", period: { from: "2025-07", to: "2026-02", months: 8 }, report: figures } });
    expect(html).toContain("<h1>Sales report of Jul 2025 to Feb 2026</h1>");
    expect(html).toContain("Made. An admin publishes it.");
    expect(html).toContain("<dt>Revenue</dt><dd>Rs 5,000</dd>");
    expect(times(html, '<span class="amount">Rs ')).toBe(4);
    expect(html).toContain('<ol class="bars" aria-label="Revenue by month">');
    expect(html).toContain("Feb 2026<small>3 orders</small>");
    expect(html).toContain("<h2>Best products</h2>");
    expect(html).toContain("Sugar 5kg <span class=\"amount\">Rs 3,000</span>");
    expect(html).not.toContain('role="progressbar"');
  });

  it("shows why a report stopped, as an alert", () => {
    const html = view({ report: { report_id: "r1", period: year, stage: "cancelled", stopped_why: "The person who asked for this report chose not to make it." } });
    expect(html).toContain('<p class="notice problem" role="alert">The person who asked for this report chose not to make it.</p>');
  });

  it("says so when the company has no reports, and which of a list it shows", () => {
    expect(view({ reports: [] })).toContain("Your company has no sales reports yet.");
    const listed = view({ reports: [{ report_id: "r1", period: year, stage: "published", report: null }, { report_id: "r2", period: year, stage: "failed", stopped_why: "x" }] });
    expect(listed).toContain("Approved and published.");
    expect(listed).toContain("The newest of 2 reports.");
  });

  it("writes a product's name as text, whatever it holds", () => {
    const html = view({ report: { report_id: "r1", period: year, report: { ...figures, topProducts: [{ product: "<img src=x onerror=alert(1)>", revenue: 1 }] } } });
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<img");
  });
});
