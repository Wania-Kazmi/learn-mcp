// The logic of the screens: how they write numbers and days, how they read a
// tool's answer, the numbers behind the chart, and the rules of the form.
//
// These parts touch no page, so they are tested here without a browser.
// That a screen really draws in a browser was checked by hand (see NOTES.md).

import { describe, expect, it } from "vitest";
import { safeInsideScriptElement } from "../scripts/inline-script";
import { NOT_CONFIRMED, NOT_RECORDED, NOT_RECORDED_IN_TIME, recordedButNotShown } from "../src/create-order-tool";
import {
  MAY_OR_MAY_NOT_BE_RECORDED,
  MOST_LINES_ON_AN_ORDER,
  NOTHING_WAS_RECORDED,
  type OrderFormData,
  type OrderRow,
  type OrderWithLines,
  type OrdersPage,
  type RecordedOrder,
  type SalesSummary,
  ordersPageSchema,
  recordedOrderSchema,
  salesSummarySchema,
} from "../src/widget-contract";
import { BEING_MADE_STAGES } from "../src/sales-reports";
import { REPORT_BEING_MADE, type ReportFigures, type ReportOnScreen } from "../src/widget-contract";
import { POLL_INTERVAL_MS, POLL_WHILE_ASKING_MS } from "../src/report-tasks";
import { pageOf } from "../src/widgets";
import { bestThree, monthBars, moreInList, nextLookIn, periodInWords, progressOf, reportOfAnswer, stageInWords, stillBeingMade } from "../widgets/report";
import { type Answered, NO_DATA, UNREADABLE, orAskInChat, read, wordsOf } from "../widgets/answers";
import { askAgain, barsOf, headingOf } from "../widgets/chart";
import {
  DOES_NOT_SAY,
  type Draft,
  MOST_ORDERS_OF_A_DAY,
  MOST_TO_READ,
  type Sent,
  attemptOf,
  couldBe,
  customerLabels,
  customerOf,
  draftTotal,
  findTheOrder,
  inWords,
  isTheOrder,
  lineTotal,
  localDay,
  lookFor,
  newDraft,
  problemsOf,
  quantityOf,
  sentOf,
  toRecord,
} from "../widgets/draft";
import { count, dates, day, month, rupees, whole } from "../widgets/format";
import { FORECAST_MONTHS, MOST_HISTORY_MONTHS } from "../src/forecast";
import {
  DASHBOARD_VIEWS,
  type Dashboard,
  MOST_BARS,
  MOST_PANELS,
  VIEWS_WITH_A_CHOICE,
  dashboardFrameSchema,
  dashboardSchema,
  panelSchema,
} from "../src/widget-contract";
import { barsFrom, cellText, changeOf, figureText, totalsFigures } from "../widgets/figures";

describe("writing the script into the page", () => {
  it("leaves no text in a script that would end its own <script> element", () => {
    const script = 'const a = "</script>"; const b = "</SCRIPT >"; const c = /<\\/script/; const d = "<!-- not a comment -->"; const e = "<script>";';
    const safe = safeInsideScriptElement(script);

    expect(safe).not.toMatch(/<\/script/i);
    expect(safe).not.toContain("<!--");
    // Each one is still there, with a backslash that JavaScript ignores inside a string.
    expect(safe).toContain('const a = "<\\/script>"');
    expect(safe).toContain('const b = "<\\/SCRIPT >"');
    expect(safe).toContain('const d = "<\\!-- not a comment -->"');
    // What needs no change is left alone.
    expect(safe).toContain('const e = "<script>";');
    expect(safeInsideScriptElement("const total = a < b && b > c;")).toBe("const total = a < b && b > c;");
  });

  it("is what the build really does to the page it hands out", () => {
    // The page holds one </script>: the one that ends the element.
    const page = pageOf("order-form");
    expect(page.match(/<\/script/gi)).toHaveLength(1);
    expect(page.trimEnd().endsWith("</script>\n</body>\n</html>")).toBe(true);
  });
});

describe("numbers, money and days", () => {
  it("writes whole numbers and money with thousands apart", () => {
    expect(whole(6406310)).toBe("6,406,310");
    expect(whole(0)).toBe("0");
    expect(rupees(6406310)).toBe("Rs 6,406,310");
    // Paisa are written with both digits, or not at all.
    expect(rupees(1234.5)).toBe("Rs 1,234.50");
    expect(rupees(51578.3)).toBe("Rs 51,578.30");
    expect(rupees(0.129)).toBe("Rs 0.13");
    expect(rupees(799.999)).toBe("Rs 800");
  });

  it("writes a day from its text, and leaves anything else as it was", () => {
    expect(day("2026-11-05")).toBe("5 Nov 2026");
    expect(day("2026-01-31")).toBe("31 Jan 2026");
    expect(month("2026-11")).toBe("Nov 2026");
    for (const odd of ["", "yesterday", "2026-13-01", "2026-11", "05/11/2026"]) expect(day(odd), odd).toBe(odd);
    for (const odd of ["", "2026", "2026-00", "November"]) expect(month(odd), odd).toBe(odd);
  });

  it("says the days of a search in words", () => {
    expect(dates(null, null)).toBe("all time");
    expect(dates("2026-10-01", "2026-10-31")).toBe("1 Oct 2026 to 31 Oct 2026");
    expect(dates("2026-10-01", "2026-10-01")).toBe("1 Oct 2026");
    expect(dates("2026-10-01", null)).toBe("from 1 Oct 2026");
    expect(dates(null, "2026-10-31")).toBe("until 31 Oct 2026");
  });

  it("counts one thing and many", () => {
    expect(count(1, "order")).toBe("1 order");
    expect(count(0, "order")).toBe("0 orders");
    expect(count(1234, "order")).toBe("1,234 orders");
    expect(count(2, "more group")).toBe("2 more groups");
  });
});

describe("reading what a tool sent", () => {
  const page = { orders: [], returned: 0, nextCursor: null, matching: { orders: 0, revenue: 0, firstOrderOn: null, lastOrderOn: null }, search: { from_date: null, to_date: null, customer: null, product: null } };

  it("hands the data on when it has the shape the screen expects", () => {
    expect(read({ content: [{ type: "text", text: "No orders match." }], structuredContent: page }, ordersPageSchema)).toEqual({ kind: "data", data: page });
    // A field the screen does not know is no trouble.
    expect(read({ structuredContent: { ...page, addedLater: true } }, ordersPageSchema).kind).toBe("data");
  });

  it("shows the tool's own words when the tool refused or failed", () => {
    const refusal = { isError: true, content: [{ type: "text", text: "cursor is not one this server gave you for this company." }] };
    expect(read(refusal, ordersPageSchema)).toEqual({ kind: "problem", why: "refused", message: "cursor is not one this server gave you for this company." });
    // Even if data came with it, an error is an error.
    expect(read({ ...refusal, structuredContent: page }, ordersPageSchema)).toMatchObject({ kind: "problem", why: "refused" });
    expect(read({ isError: true }, ordersPageSchema)).toEqual({ kind: "problem", why: "refused", message: "The tool could not answer, and did not say why." });
  });

  it("draws nothing it cannot read, and says so with the tool's words", () => {
    const broken = ["a table", 7, {}, { orders: "many" }, { ...page, orders: [{ order_no: 1001 }] }, { ...page, matching: null }];
    for (const structuredContent of broken) {
      const arrived = read({ content: [{ type: "text", text: "Orders 1 to 20 of 123." }], structuredContent }, ordersPageSchema);
      // "unreadable" is not "refused": the tool did answer, without an error.
      expect(arrived, JSON.stringify(structuredContent)).toEqual({ kind: "problem", why: "unreadable", message: `${UNREADABLE}\n\nOrders 1 to 20 of 123.` });
    }
    expect(read({ structuredContent: {} }, ordersPageSchema)).toEqual({ kind: "problem", why: "unreadable", message: UNREADABLE });
  });

  it("says so when the chat app handed over the words but not the data", () => {
    // A different fault from a wrong shape, and the screen says which, so a screenshot is enough to tell.
    for (const structuredContent of [undefined, null]) {
      expect(read({ content: [{ type: "text", text: "Orders 1 to 20 of 123." }], structuredContent }, ordersPageSchema)).toEqual({ kind: "problem", why: "unreadable", message: `${NO_DATA}\n\nOrders 1 to 20 of 123.` });
    }
    expect(read({}, ordersPageSchema)).toEqual({ kind: "problem", why: "unreadable", message: NO_DATA });
    expect(NO_DATA).not.toBe(UNREADABLE);
  });

  it("adds what to do instead only to a call that the chat app did not complete", () => {
    expect(orAskInChat({ why: "no-answer", message: "The chat app did not complete the call to list_orders." })).toBe("The chat app did not complete the call to list_orders. You can ask for the same thing in the chat.");
    // A refusal already says what to do, in the tool's own words.
    for (const why of ["refused", "unreadable", "not-sent"] as const) expect(orAskInChat({ why, message: "The tool's own words." }), why).toBe("The tool's own words.");
  });

  it("reads only the text parts of an answer as words", () => {
    expect(wordsOf({ content: [{ type: "text", text: "one" }, { type: "image" }, { type: "text", text: "two" }, { type: "text" }] })).toBe("one\ntwo");
    expect(wordsOf({})).toBe("");
  });
});

describe("the numbers behind the sales chart", () => {
  const summary = (groupBy: SalesSummary["groupBy"], rows: SalesSummary["rows"], dates: SalesSummary["dates"] = { from_date: null, to_date: null }): SalesSummary =>
    salesSummarySchema.parse({ columns: Object.keys(rows[0] ?? {}), rows, groupBy, dates, totals: { orders: 0, units: 0, revenue: 0, averageOrderValue: 0 }, notShown: { groups: 0, revenue: 0 }, limit: 12 });

  it("makes one bar for each month, in the order given, the biggest at full length", () => {
    const bars = barsOf(summary("month", [{ month: "2026-09", orders: 10, revenue: 500_000 }, { month: "2026-10", orders: 1, revenue: 1_000_000 }, { month: "2026-11", orders: 3, revenue: 250_000 }]));

    expect(bars.map((bar) => [bar.label, bar.detail, bar.revenueText, bar.percent])).toEqual([
      ["Sep 2026", "10 orders", "Rs 500,000", 50],
      ["Oct 2026", "1 order", "Rs 1,000,000", 100],
      ["Nov 2026", "3 orders", "Rs 250,000", 25],
    ]);
    expect(headingOf(summary("month", []))).toBe("Sales by month");
  });

  it("labels products and customers with what the tool sent for each", () => {
    expect(barsOf(summary("product", [{ product: "Cooking Oil 5L", category: "Oil & Ghee", units_sold: 420, revenue: 1_323_000 }]))[0]).toMatchObject({ label: "Cooking Oil 5L", detail: "Oil & Ghee, 420 units" });
    expect(barsOf(summary("customer", [{ customer: "Lahore Traders", city: "Lahore", orders: 1, revenue: 90_000 }]))[0]).toMatchObject({ label: "Lahore Traders", detail: "Lahore, 1 order" });
  });

  it("never draws a bar that stands for something as nothing, and copes with what is missing", () => {
    const bars = barsOf(summary("customer", [{ customer: "Big", city: "Karachi", orders: 9, revenue: 9_000_000 }, { customer: "Tiny", city: "Quetta", orders: 1, revenue: 10 }, { customer: "None", city: "", orders: 0, revenue: 0 }, { revenue: null }]));

    expect(bars.map((bar) => bar.percent)).toEqual([100, 1, 0, 0]);
    expect(bars[2]).toMatchObject({ label: "None", detail: "0 orders", revenueText: "Rs 0" });
    expect(bars[3]).toMatchObject({ label: "(no name)", revenue: 0 });
    // No sales at all: no bar has a length, and nothing is divided by zero.
    expect(barsOf(summary("month", [{ month: "2026-11", orders: 0, revenue: 0 }]))[0]?.percent).toBe(0);
    expect(barsOf(summary("month", []))).toEqual([]);
  });

  it("asks for the same days again when the split is changed", () => {
    expect(askAgain(summary("month", [], { from_date: "2026-10-01", to_date: "2026-10-31" }), "product")).toEqual({ group_by: "product", limit: 12, from_date: "2026-10-01", to_date: "2026-10-31" });
    expect(askAgain(summary("month", [], { from_date: "2026-01-01", to_date: null }), "customer")).toEqual({ group_by: "customer", limit: 12, from_date: "2026-01-01" });
    // With neither date the tool looks at all time, which is what was on screen.
    expect(askAgain(summary("product", []), "month")).toEqual({ group_by: "month", limit: 12 });
  });

  it("asks for as many groups as were asked for at first, however often the split is changed", () => {
    // Somebody asked for the thirty best products. After a look at the months, "By product" still shows thirty.
    const thirty = { ...summary("product", []), limit: 30 };
    const months = { ...summary("month", []), limit: askAgain(thirty, "month").limit };
    expect(askAgain(months, "product")).toEqual({ group_by: "product", limit: 30 });
  });
});

describe("the order on the form, before it is recorded", () => {
  const LAHORE = "buying@lahoretraders.example";
  const form: OrderFormData = {
    customers: [{ name: "Lahore Traders", city: "Lahore", email: LAHORE }, { name: "Karachi Foods", city: "Karachi", email: "orders@karachifoods.example" }],
    products: [
      { name: "Cooking Oil 5L", category: "Oil & Ghee", list_price: 3150 },
      { name: "Sugar 5kg", category: "Staples", list_price: 800 },
      { name: "Odd Price", category: "Staples", list_price: 0.1 },
    ],
    moreCustomers: false,
    moreProducts: false,
    customer: null,
    customerSearch: null,
    orderedOn: { today: "2026-11-15", earliest: "2025-11-14", latest: "2026-11-16" },
  };
  const filled: Draft = { customer: LAHORE, orderedOn: "2026-11-15", lines: [{ product: "Cooking Oil 5L", quantity: "10" }, { product: "Sugar 5kg", quantity: "3" }] };

  it("opens with today, one empty line, and the customer the request named", () => {
    expect(newDraft(form, "2026-11-15")).toEqual({ customer: "", orderedOn: "2026-11-15", lines: [{ product: "", quantity: "1" }] });
    expect(newDraft({ ...form, customer: "orders@karachifoods.example" }, "2026-11-15").customer).toBe("orders@karachifoods.example");
  });

  it("opens on the person's own day, which east of the server is already tomorrow for part of the night", () => {
    // The server's day is the day in UTC. At 02:00 on the 16th in Pakistan it is still the 15th there.
    expect(newDraft(form, "2026-11-16").orderedOn).toBe("2026-11-16");
    // West of the server it can still be the day before.
    expect(newDraft(form, "2026-11-14").orderedOn).toBe("2026-11-14");
    // A browser whose clock is far off, or says nothing usable, is not believed: the server's day is used.
    for (const odd of ["2026-11-17", "2026-11-13", "2031-01-01", "1970-01-01", "", "today", "2026-11-16T02:00"]) expect(newDraft(form, odd).orderedOn, odd).toBe("2026-11-15");
    // Its own day is never outside the days the server allows.
    expect(newDraft({ ...form, orderedOn: { today: "2026-11-15", earliest: "2025-11-14", latest: "2026-11-15" } }, "2026-11-16").orderedOn).toBe("2026-11-15");
    // With nothing passed it reads the browser's clock, and still lands on a day the server allows.
    const { earliest, latest } = form.orderedOn;
    expect(newDraft(form).orderedOn >= earliest && newDraft(form).orderedOn <= latest).toBe(true);
    expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
  });

  it("knows a customer by email, and writes the email beside two that would read the same", () => {
    expect(customerOf(filled, form)).toEqual({ name: "Lahore Traders", city: "Lahore", email: LAHORE });
    expect(customerOf({ ...filled, customer: "Lahore Traders" }, form)).toBeUndefined();
    expect(customerLabels(form)).toEqual(["Lahore Traders (Lahore)", "Karachi Foods (Karachi)"]);

    const twins: OrderFormData = {
      ...form,
      customers: [
        { name: "General Store", city: "Lahore", email: "one@general.example" },
        { name: "General Store", city: "Karachi", email: "two@general.example" },
        { name: "GENERAL STORE", city: "lahore", email: "three@general.example" },
      ],
    };
    expect(customerLabels(twins)).toEqual(["General Store (Lahore), one@general.example", "General Store (Karachi)", "GENERAL STORE (lahore), three@general.example"]);
    // Each of the three can be chosen, and each order goes to the one that was chosen.
    for (const customer of twins.customers) {
      const draft = { ...filled, customer: customer.email };
      expect(problemsOf(draft, twins), customer.email).toEqual([]);
      expect(toRecord(draft).customer).toBe(customer.email);
    }
  });

  it("takes a quantity only when it is a whole number from 1 to 100,000", () => {
    for (const [typed, quantity] of [["1", 1], [" 12 ", 12], ["100000", 100_000], ["007", 7]] as const) expect(quantityOf(typed), typed).toBe(quantity);
    for (const typed of ["", " ", "0", "-1", "1.5", "1e3", "100001", "1000000", "ten", "1,000", "+5", "0x10"]) expect(quantityOf(typed), typed).toBeNull();
  });

  it("adds up the lines at today's list prices, and only the complete ones", () => {
    expect(lineTotal({ product: "Cooking Oil 5L", quantity: "10" }, form)).toBe(31_500);
    expect(lineTotal({ product: "", quantity: "10" }, form)).toBeNull();
    expect(lineTotal({ product: "Cooking Oil 5L", quantity: "" }, form)).toBeNull();
    expect(lineTotal({ product: "No Such Product", quantity: "1" }, form)).toBeNull();
    expect(draftTotal(filled, form)).toBe(33_900);
    expect(draftTotal({ ...filled, lines: [...filled.lines, { product: "", quantity: "5" }] }, form)).toBe(33_900);
    // 0.1 three times is 0.30000000000000004 in plain arithmetic. The total says 0.3.
    expect(draftTotal({ ...filled, lines: [{ product: "Odd Price", quantity: "3" }] }, form)).toBe(0.3);
  });

  it("finds nothing wrong with a complete order", () => {
    expect(problemsOf(filled, form)).toEqual([]);
    // An empty line left at the end is ignored, not complained about.
    expect(problemsOf({ ...filled, lines: [...filled.lines, { product: "", quantity: "1" }] }, form)).toEqual([]);
  });

  it("says, in words, each thing that stops an order from being recorded", () => {
    expect(problemsOf(newDraft(form), form)).toEqual(["Choose the customer.", "Add at least one product."]);
    expect(problemsOf({ ...filled, customer: "somebody@else.example" }, form)).toEqual(["Choose the customer."]);
    // The name is not the choice: the email is.
    expect(problemsOf({ ...filled, customer: "Lahore Traders" }, form)).toEqual(["Choose the customer."]);
    expect(problemsOf({ ...filled, orderedOn: "" }, form)).toEqual(["Choose the day of the order."]);
    expect(problemsOf({ ...filled, orderedOn: "2025-11-13" }, form)).toEqual(["The day must be from 2025-11-14 to 2026-11-16."]);
    expect(problemsOf({ ...filled, orderedOn: "2026-11-17" }, form)).toEqual(["The day must be from 2025-11-14 to 2026-11-16."]);
    expect(problemsOf({ ...filled, lines: [{ product: "", quantity: "5" }] }, form)).toEqual(["Line 1: choose the product."]);
    expect(problemsOf({ ...filled, lines: [{ product: "Sugar 5kg", quantity: "0" }] }, form)).toEqual(["Line 1: the quantity must be a whole number from 1 to 100,000."]);
    expect(problemsOf({ ...filled, lines: [{ product: "Sugar 5kg", quantity: "2" }, { product: "Sugar 5kg", quantity: "1" }] }, form)).toEqual([
      "Line 2: Sugar 5kg is already on the order. Put each product once, with the total quantity.",
    ]);
    // A product that is not one of the company's cannot be on the order, whatever the page was made to say.
    expect(problemsOf({ ...filled, lines: [{ product: "Somebody Else's Product", quantity: "1" }] }, form)).toEqual(["Line 1: choose the product."]);
  });

  it("numbers a line as the form numbers it, empty lines counted", () => {
    // The form shows every line with its number. The second line is "Line 2" although the first is still empty.
    expect(problemsOf({ ...filled, lines: [{ product: "", quantity: "1" }, { product: "Sugar 5kg", quantity: "0" }] }, form)).toEqual(["Line 2: the quantity must be a whole number from 1 to 100,000."]);
    expect(problemsOf({ ...filled, lines: [{ product: "Sugar 5kg", quantity: "1" }, { product: "", quantity: "" }, { product: "Sugar 5kg", quantity: "2" }] }, form)).toEqual([
      "Line 3: Sugar 5kg is already on the order. Put each product once, with the total quantity.",
    ]);
  });

  it("counts a product twice whatever the capitals, as create_order does", () => {
    // The database allows two products whose names differ only in capitals. create_order refuses both on one order.
    const both: OrderFormData = { ...form, products: [...form.products, { name: "SUGAR 5KG", category: "Staples", list_price: 790 }] };
    expect(problemsOf({ ...filled, lines: [{ product: "Sugar 5kg", quantity: "1" }, { product: "SUGAR 5KG", quantity: "1" }] }, both)).toEqual([
      "Line 2: SUGAR 5KG is already on the order. Put each product once, with the total quantity.",
    ]);
    // One of them alone is fine, by its own exact name.
    expect(problemsOf({ ...filled, lines: [{ product: "SUGAR 5KG", quantity: "1" }] }, both)).toEqual([]);
  });

  it("keeps an order to fifty products", () => {
    const many = (lines: number): Draft => ({ ...filled, lines: Array.from({ length: lines }, () => ({ product: "Sugar 5kg", quantity: "1" })) });
    expect(MOST_LINES_ON_AN_ORDER).toBe(50);
    expect(problemsOf(many(51), form)).toContain("An order holds at most 50 products. Record a bigger order as two orders.");
    expect(problemsOf(many(50), form)).not.toContain("An order holds at most 50 products. Record a bigger order as two orders.");
  });

  it("turns the form into exactly what create_order takes: names and quantities, and no price", () => {
    expect(toRecord({ ...filled, lines: [...filled.lines, { product: "", quantity: "1" }] })).toEqual({
      // The customer goes by email: a name can mean two customers, an email cannot.
      customer: LAHORE,
      items: [{ product: "Cooking Oil 5L", quantity: 10 }, { product: "Sugar 5kg", quantity: 3 }],
      ordered_on: "2026-11-15",
    });
    expect(JSON.stringify(toRecord(filled))).not.toMatch(/price|total|org|user/i);
  });

  it("can say the order in words, for a chat app that will not let a screen call a tool", () => {
    expect(inWords(filled, form)).toBe(
      [`Record this order with create_order, dated 2026-11-15, for the customer "Lahore Traders" (${LAHORE}):`, '- 10 of "Cooking Oil 5L"', '- 3 of "Sugar 5kg"', "At today's list prices it comes to Rs 33,900."].join("\n"),
    );
  });

  it("knows what it is about to send: the customer, the day, and each product with its quantity", () => {
    expect(sentOf({ ...filled, lines: [...filled.lines, { product: "", quantity: "1" }] }, form)).toEqual({
      customer: { name: "Lahore Traders", city: "Lahore", email: LAHORE },
      orderedOn: "2026-11-15",
      lines: [{ product: "Cooking Oil 5L", quantity: 10 }, { product: "Sugar 5kg", quantity: 3 }],
    });
    expect(sentOf({ ...filled, customer: "" }, form)).toBeNull();
  });
});

describe("after the button to record was pressed", () => {
  const order: RecordedOrder = { order_no: "SO-1125", ordered_on: "2026-11-30", customer: "Lahore Traders", city: "Lahore", lines: [{ product: "Sugar 5kg", quantity: 2, unit_price: 800, line_total: 1600 }], total: 1600, largeSale: null, salesThreshold: null };
  const said = (text: string, more: object = {}) => read({ content: [{ type: "text", text }], ...more }, recordedOrderSchema);

  it("shows the order when the tool recorded it and the screen can read it", () => {
    expect(attemptOf(said("Recorded order SO-1125.", { structuredContent: { order } }))).toEqual({ ended: "recorded", order });
  });

  it("says nothing was recorded when the tool says so, and lets the person try again", () => {
    const refusals = [
      'No customer "Lahor Traders" was found. Send the customer\'s full name or email exactly. Nothing was recorded.',
      "Sugar 5kg is listed twice. Put each product once, with the total quantity. Nothing was recorded.",
      NOT_RECORDED_IN_TIME,
      NOT_RECORDED,
      // What the MCP SDK answers when what was sent does not fit the tool's inputs. The tool never ran.
      "Input validation error: Invalid arguments for tool create_order: customer: customer must be the customer's full name or email.",
    ];
    for (const words of refusals) expect(attemptOf(said(words, { isError: true })), words).toEqual({ ended: "not-recorded", words });
    expect(attemptOf({ kind: "problem", why: "not-sent", message: "The screen is not connected to the chat app yet." }).ended).toBe("not-recorded");
    // Each of the tool's own messages for "not saved" holds one of the words the form looks for.
    for (const words of [NOT_RECORDED_IN_TIME, NOT_RECORDED]) expect(NOTHING_WAS_RECORDED.some((marker) => words.includes(marker)), words).toBe(true);
  });

  it("does not take an error for 'nothing was recorded' unless the error says so", () => {
    // Each of these can arrive AFTER the order was saved. Reading them as "not recorded" would turn the button back on.
    const afterTheSave = [
      // The MCP SDK checks the tool's answer after the tool has run, and reports a mismatch as an error.
      "Output validation error: Invalid structured content for tool create_order: order.total: expected number",
      // A chat app that gave up waiting, and says so as an answer.
      "Error: upstream MCP server timed out",
      "Request timed out",
      "",
      // The server itself, when it fails after saving: it names the order, and says not to record it again.
      recordedButNotShown("SO-1125"),
    ];
    for (const words of afterTheSave) {
      const attempt = attemptOf(said(words, { isError: true }));
      expect(attempt.ended, words).toBe("unknown");
      expect(attempt.ended === "unknown" && attempt.words, words).toContain(DOES_NOT_SAY);
      for (const marker of NOTHING_WAS_RECORDED) expect(words, marker).not.toContain(marker);
    }
    expect(recordedButNotShown("SO-1125")).toBe("Order SO-1125 was recorded, but the server failed while writing its answer. Do not record it again. get_order shows it.");
  });

  it("does not know, and says so, when no answer came back at all", () => {
    // The chat app gave up waiting, or the connection dropped. The server may have recorded the order.
    const attempt = attemptOf({ kind: "problem", why: "no-answer", message: "The chat app did not complete the call to create_order (Request timed out)." });
    expect(attempt).toEqual({ ended: "unknown", words: "The chat app did not complete the call to create_order (Request timed out). The order may or may not have been recorded." });
    expect(attempt.ended === "unknown" && attempt.words).not.toMatch(/nothing (was|is known to have) changed|not recorded\./i);
  });

  it("does not know either when the server itself says that it cannot tell", () => {
    // The one refusal of create_order that does not mean "nothing was saved". The words are shared with the tool.
    expect(NOT_CONFIRMED).toContain(MAY_OR_MAY_NOT_BE_RECORDED);
    for (const other of [NOT_RECORDED_IN_TIME, NOT_RECORDED]) expect(other).not.toContain(MAY_OR_MAY_NOT_BE_RECORDED);
    expect(attemptOf(said(NOT_CONFIRMED, { isError: true }))).toEqual({ ended: "unknown", words: NOT_CONFIRMED });
  });

  it("counts the order as recorded when the tool answered without an error, even if the screen cannot read the answer", () => {
    // Treating this as a failure would turn the button back on, and a second press would record a second order.
    const noData = attemptOf(said("Recorded order SO-1125 for Lahore Traders."));
    expect(noData).toEqual({ ended: "recorded-unread", words: `${NO_DATA}\n\nRecorded order SO-1125 for Lahore Traders.` });
    expect(attemptOf(said("Recorded order SO-1125.", { structuredContent: { order: { order_no: 1125 } } })).ended).toBe("recorded-unread");
  });
});

// ---------------------------------------------------------------------------
// Looking for an order that may or may not have been recorded
// ---------------------------------------------------------------------------

describe("looking for an order that is in doubt", () => {
  const karachi = { name: "Karachi Foods", city: "Karachi", email: "orders@karachifoods.example" };
  // An order dated in January, sent in November. The customer has newer orders, as a customer usually does.
  const sent: Sent = { customer: karachi, orderedOn: "2026-01-15", lines: [{ product: "Daal Chana 1kg", quantity: 2 }, { product: "Sugar 5kg", quantity: 10 }] };

  const row = (order_no: string, more: Partial<OrderRow> = {}): OrderRow => ({ order_no, ordered_on: "2026-01-15", customer: "Karachi Foods", city: "Karachi", products: 2, units: 12, total: 8540, ...more });
  const withLines = (order_no: string, lines: [string, number][], more: Partial<OrderWithLines> = {}): OrderWithLines => ({
    order_no,
    ordered_on: "2026-01-15",
    customer: "Karachi Foods",
    city: "Karachi",
    lines: lines.map(([product, quantity]) => ({ product, quantity, unit_price: 100, line_total: 100 * quantity })),
    total: lines.reduce((sum, [, quantity]) => sum + 100 * quantity, 0),
    ...more,
  });
  const pageOf = (orders: OrderRow[], nextCursor: string | null = null): OrdersPage => ({
    orders,
    returned: orders.length,
    nextCursor,
    matching: { orders: orders.length, revenue: 0, firstOrderOn: null, lastOrderOn: null },
    search: { from_date: "2026-01-15", to_date: "2026-01-15", customer: "Karachi Foods", product: null },
  });

  /** A stand-in for the chat app: it answers list_orders with one page, and get_order from a list of orders. */
  function hostWith(page: OrdersPage | Answered<never>, orders: OrderWithLines[] = [], failing: string[] = []) {
    const calls: [tool: string, input: Record<string, unknown>][] = [];
    const call = async <R,>(tool: string, input: Record<string, unknown>): Promise<Answered<R>> => {
      calls.push([tool, input]);
      if (tool === "list_orders") return ("kind" in page ? page : { kind: "data", data: page }) as Answered<R>;
      if (failing.includes(String(input.order_no))) return { kind: "problem", why: "no-answer", message: "The chat app did not complete the call to get_order." };
      return { kind: "data", data: { order: orders.find((order) => order.order_no === input.order_no) ?? null } } as Answered<R>;
    };
    return { call, calls };
  }

  it("asks for that customer's orders of that one day, not for the newest ones", () => {
    // The newest orders of a customer do not show an order that was dated months back.
    expect(lookFor(sent)).toEqual({ customer: "Karachi Foods", from_date: "2026-01-15", to_date: "2026-01-15", limit: 50 });
    expect(MOST_ORDERS_OF_A_DAY).toBe(50);
    // list_orders takes a part of a name of at most 80 characters.
    expect(lookFor({ ...sent, customer: { ...karachi, name: "x".repeat(120) } }).customer).toHaveLength(80);
  });

  it("picks out the orders that could be the one: the same customer, day, number of products and units", () => {
    const page = pageOf([
      row("SO-1"),
      row("SO-2", { units: 13 }),
      row("SO-3", { products: 3 }),
      row("SO-4", { city: "Lahore" }),
      row("SO-5", { customer: "Karachi Foods Ltd" }),
      row("SO-6", { ordered_on: "2026-01-16" }),
      row("SO-7", { total: 1 }),
    ]);
    // The total is not compared: a price may have changed since the form was opened.
    expect(couldBe(sent, page).map((order) => order.order_no)).toEqual(["SO-1", "SO-7"]);
  });

  it("knows the order by its lines: the same products, each with the same quantity, in any order", () => {
    expect(isTheOrder(sent, withLines("SO-1", [["Sugar 5kg", 10], ["Daal Chana 1kg", 2]]))).toBe(true);
    for (const [why, order] of [
      ["another quantity", withLines("SO-1", [["Daal Chana 1kg", 3], ["Sugar 5kg", 9]])],
      ["another product", withLines("SO-1", [["Daal Chana 1kg", 2], ["Wheat Flour 10kg", 10]])],
      ["one line more", withLines("SO-1", [["Daal Chana 1kg", 2], ["Sugar 5kg", 10], ["Matchboxes x10", 1]])],
      ["one line fewer", withLines("SO-1", [["Daal Chana 1kg", 2]])],
      ["another day", withLines("SO-1", [["Daal Chana 1kg", 2], ["Sugar 5kg", 10]], { ordered_on: "2026-01-16" })],
      ["another customer", withLines("SO-1", [["Daal Chana 1kg", 2], ["Sugar 5kg", 10]], { customer: "Lahore Traders" })],
      ["the same name in another city", withLines("SO-1", [["Daal Chana 1kg", 2], ["Sugar 5kg", 10]], { city: "Lahore" })],
    ] as const) {
      expect(isTheOrder(sent, order), why).toBe(false);
    }
  });

  it("finds the order that was recorded, however long ago it is dated", async () => {
    const host = hostWith(pageOf([row("SO-1130")]), [withLines("SO-1130", [["Daal Chana 1kg", 2], ["Sugar 5kg", 10]])]);

    expect(await findTheOrder(sent, host.call)).toEqual({ found: "there", orders: [withLines("SO-1130", [["Daal Chana 1kg", 2], ["Sugar 5kg", 10]])] });
    // It only read: the customer's orders of that day, and then the one order that could be it.
    expect(host.calls).toEqual([
      ["list_orders", { customer: "Karachi Foods", from_date: "2026-01-15", to_date: "2026-01-15", limit: 50 }],
      ["get_order", { order_no: "SO-1130" }],
    ]);
  });

  it("says it is not there when it saw every order of that customer and day, and none is it", async () => {
    // No order at all on that day.
    expect(await findTheOrder(sent, hostWith(pageOf([])).call)).toEqual({ found: "not-there" });
    // Orders on that day, but none with as many products and units: no need to read one.
    const others = hostWith(pageOf([row("SO-2", { units: 13 }), row("SO-3", { products: 5 })]));
    expect(await findTheOrder(sent, others.call)).toEqual({ found: "not-there" });
    expect(others.calls.map(([tool]) => tool)).toEqual(["list_orders"]);
    // One that looks like it, with other lines.
    const lookalike = hostWith(pageOf([row("SO-4")]), [withLines("SO-4", [["Daal Chana 1kg", 6], ["Sugar 5kg", 6]])]);
    expect(await findTheOrder(sent, lookalike.call)).toEqual({ found: "not-there" });
    expect(lookalike.calls.map(([tool]) => tool)).toEqual(["list_orders", "get_order"]);
  });

  it("reads every order that could be it, and reports each one with these very lines, the newest first", async () => {
    // The same order recorded twice before looks exactly like the one in doubt. The form cannot tell them
    // apart, so it does not pick one in silence: it reports them all, and the person decides.
    const host = hostWith(pageOf([row("SO-4"), row("SO-5"), row("SO-10")]), [
      withLines("SO-4", [["Daal Chana 1kg", 6], ["Sugar 5kg", 6]]),
      withLines("SO-5", [["Daal Chana 1kg", 2], ["Sugar 5kg", 10]]),
      withLines("SO-10", [["Sugar 5kg", 10], ["Daal Chana 1kg", 2]]),
    ]);
    const looked = await findTheOrder(sent, host.call);
    // SO-10 before SO-5: by the number, not by the letters.
    expect(looked.found === "there" && looked.orders.map((order) => order.order_no)).toEqual(["SO-10", "SO-5"]);
    expect(host.calls.map(([, input]) => input.order_no)).toEqual([undefined, "SO-4", "SO-5", "SO-10"]);
  });

  it("says that it cannot tell, and why, when it could not look or there was too much to look through", async () => {
    // The chat app did not make the call that lists the orders.
    const noList = await findTheOrder(sent, hostWith({ kind: "problem", why: "no-answer", message: "The chat app did not complete the call to list_orders." }).call);
    expect(noList).toEqual({ found: "cannot-tell", words: "The chat app did not complete the call to list_orders. You can ask for the same thing in the chat." });
    // The tool refused, in its own words.
    expect(await findTheOrder(sent, hostWith({ kind: "problem", why: "refused", message: "The sales database did not answer in time." }).call)).toEqual({ found: "cannot-tell", words: "The sales database did not answer in time." });
    // An order that could be it could not be read.
    expect((await findTheOrder(sent, hostWith(pageOf([row("SO-4")]), [], ["SO-4"]).call)).found).toBe("cannot-tell");
    // More orders of that day than one page holds: the order could be among the rest.
    const more = await findTheOrder(sent, hostWith(pageOf([row("SO-2", { units: 13 })], "a-cursor")).call);
    expect(more).toEqual({ found: "cannot-tell", words: "More than 50 orders dated 2026-01-15 match the name Karachi Foods. That is more than this screen reads through." });
    // More look-alikes than it reads line by line.
    const many = Array.from({ length: MOST_TO_READ + 1 }, (_, index) => row(`SO-${index + 1}`));
    const lookalikes = hostWith(pageOf(many), many.map((order) => withLines(order.order_no, [["Daal Chana 1kg", 6], ["Sugar 5kg", 6]])));
    expect(await findTheOrder(sent, lookalikes.call)).toEqual({ found: "cannot-tell", words: "Karachi Foods (Karachi) has more than 5 orders dated 2026-01-15 with as many products and units as this one. That is more than this screen reads through." });
    expect(lookalikes.calls.filter(([tool]) => tool === "get_order")).toHaveLength(MOST_TO_READ);
  });

  it("is not fooled by a shop of the same name in another city", async () => {
    // list_orders finds by a part of the name, so the other shop's orders are on the page too.
    const host = hostWith(pageOf([row("SO-9", { city: "Lahore" })]), [withLines("SO-9", [["Daal Chana 1kg", 2], ["Sugar 5kg", 10]], { city: "Lahore" })]);
    expect(await findTheOrder(sent, host.call)).toEqual({ found: "not-there" });
    expect(host.calls.map(([tool]) => tool)).toEqual(["list_orders"]);
  });
});

describe("the task status screen", () => {
  const report = (changes: Partial<ReportOnScreen> = {}): ReportOnScreen => ({ report_id: "r1", period: { from: "2026-01", to: "2026-12", months: 12 }, ...changes });
  const figures: ReportFigures = {
    totals: { orders: 5, units: 50, revenue: 5000, averageOrderValue: 1000 },
    months: [
      { month: "2026-01", orders: 2, units: 20, revenue: 2000 },
      { month: "2026-02", orders: 3, units: 30, revenue: 4000 },
      { month: "2026-03", orders: 0, units: 0, revenue: 0 },
    ],
    topProducts: [{ product: "Sugar 5kg", revenue: 3000 }, { product: "Cooking Oil 5L", revenue: 2000 }, { product: "Tea 950g", revenue: 500 }, { product: "Daal 1kg", revenue: 100 }],
    otherProducts: { groups: 0, revenue: 0 },
    topCustomers: [{ customer: "Lahore Traders", revenue: 5000 }],
    otherCustomers: { groups: 0, revenue: 0 },
  };

  it("shows the report of a start or of a task, or the newest of a list", () => {
    const one = report();
    expect(reportOfAnswer({ report: one })).toBe(one);
    expect(reportOfAnswer({ reports: [one, report({ report_id: "r2" })] })).toBe(one);
    expect(reportOfAnswer({ reports: [] })).toBeNull();
    expect(moreInList({ reports: [one, report(), report()] })).toBe(2);
    expect(moreInList({ report: one })).toBe(0);
  });

  it("asks again only while the report is being made: not once it is made, stopped, or is a task's result", () => {
    for (const stage of ["starting", "confirming", "reading", "summing"]) expect(stillBeingMade(report({ stage })), stage).toBe(true);
    for (const stage of ["waiting-approval", "published", "refused", "expired", "failed", "cancelled"]) expect(stillBeingMade(report({ stage })), stage).toBe(false);
    // A task's result holds the made report and no stage.
    expect(stillBeingMade(report({ report: figures }))).toBe(false);
    expect(stillBeingMade(report({ stage: "reading", report: figures }))).toBe(false);
  });

  it("asks again as often as the server asks a chat app to look at a task, and every 30 seconds while the report waits for an answer", () => {
    for (const stage of ["starting", "reading", "summing"]) expect(nextLookIn(report({ stage })), stage).toBe(POLL_INTERVAL_MS);
    expect(nextLookIn(report({ stage: "confirming" }))).toBe(POLL_WHILE_ASKING_MS);
    expect(POLL_WHILE_ASKING_MS).toBe(30_000);
    expect(POLL_INTERVAL_MS).toBe(5_000);
  });

  it("knows the stages a report is being made in, as the server does", () => {
    expect([...REPORT_BEING_MADE]).toEqual([...BEING_MADE_STAGES]);
  });

  it("writes the period, the progress and the stage in words", () => {
    expect(periodInWords({ from: "2026-01", to: "2026-12", months: 12 })).toBe("2026");
    expect(periodInWords({ from: "2025-07", to: "2026-12", months: 18 })).toBe("Jul 2025 to Dec 2026");
    expect(periodInWords({ from: "2026-03", to: "2026-03", months: 1 })).toBe("Mar 2026");
    expect(progressOf(report({ months_read: 3 }))).toEqual({ read: 3, of: 12, percent: 25 });
    expect(progressOf(report({ months_read: 40 }))).toEqual({ read: 12, of: 12, percent: 100 });
    expect(progressOf(report())).toEqual({ read: 0, of: 12, percent: 0 });
    expect(stageInWords(report({ stage: "reading", months_read: 3 }))).toBe("Reading the orders: 3 of 12 months.");
    expect(stageInWords(report({ stage: "confirming", period: { from: "2025-01", to: "2026-06", months: 18 } }))).toContain("It covers 18 months, and waits for the person who asked for it to confirm it");
    expect(stageInWords(report({ stage: "cancelled", stopped_why: "You said no." }))).toBe("You said no.");
    expect(stageInWords(report({ report: figures }))).toBe("Made. An admin publishes it.");
  });

  it("draws a bar for each month, the best month longest, and names the three best", () => {
    expect(monthBars(figures)).toEqual([
      { label: "Jan 2026", percent: 50, revenueText: "Rs 2,000", orders: 2 },
      { label: "Feb 2026", percent: 100, revenueText: "Rs 4,000", orders: 3 },
      { label: "Mar 2026", percent: 0, revenueText: "Rs 0", orders: 0 },
    ]);
    expect(bestThree(figures.topProducts, "product").map((row) => row.name)).toEqual(["Sugar 5kg", "Cooking Oil 5L", "Tea 950g"]);
    expect(bestThree(figures.topCustomers, "customer")).toEqual([{ name: "Lahore Traders", revenueText: "Rs 5,000" }]);
  });
});

describe("the dashboard's contract (step 19)", () => {
  /** A dashboard with one panel of each part. */
  const sample: Dashboard = {
    title: "Q3 2026 at a glance",
    window: { from_date: "2026-07-01", to_date: "2026-09-30", words: "last quarter", before: { from_date: "2026-04-01", to_date: "2026-06-30", words: "the quarter before" } },
    panels: [
      { part: "kpis", view: "totals", title: "Sales", figures: [{ label: "Revenue", value: 1000, unit: "rupees", before: 800, change: 25 }] },
      { part: "chart", view: "forecast", title: "Forecast", unit: "rupees", bars: [{ label: "2026-12", value: 900, estimate: true }], more: null, empty: "No sales." },
      { part: "table", view: "slow_products", title: "Slow products", columns: [{ key: "product", label: "Product", kind: "text" }], rows: [{ product: "Honey 500g" }], more: 0, empty: "None." },
      { part: "report", view: "reports", title: "Newest report", state: "done", words: "Published.", progress: { done: 12, of: 12, counts: "months" }, figures: [] },
    ],
  };

  it("reads a dashboard with one panel of each part, and a notice in a panel's place", () => {
    expect(dashboardSchema.safeParse(sample).success).toBe(true);
    expect(panelSchema.safeParse({ part: "notice", view: "my_draft", title: "Your draft", words: "The draft could not be read." }).success).toBe(true);
  });

  it("holds one to four panels, of the parts it knows only", () => {
    expect(MOST_PANELS).toBe(4);
    expect(dashboardSchema.safeParse({ ...sample, panels: [] }).success).toBe(false);
    expect(dashboardSchema.safeParse({ ...sample, panels: [...sample.panels, sample.panels[0]] }).success).toBe(false);
    expect(panelSchema.safeParse({ part: "gauge", view: "totals", title: "A part nobody approved" }).success).toBe(false);
  });

  it("lets the screen read each panel on its own, so one it cannot read does not blank the rest", () => {
    const withAStrangePanel = { ...sample, panels: [{ part: "gauge" }, ...sample.panels.slice(1)] };
    expect(dashboardSchema.safeParse(withAStrangePanel).success).toBe(false);
    expect(dashboardFrameSchema.safeParse(withAStrangePanel).success).toBe(true);
  });

  it("has room in a chart for a forecast's whole history and its estimated months", () => {
    expect(MOST_BARS).toBe(MOST_HISTORY_MONTHS + FORECAST_MONTHS);
  });

  it("lets the model choose a chart or a table only for views that can be both", () => {
    for (const view of VIEWS_WITH_A_CHOICE) expect(DASHBOARD_VIEWS).toContain(view);
    expect(VIEWS_WITH_A_CHOICE).not.toContain("totals");
    expect(VIEWS_WITH_A_CHOICE).not.toContain("my_draft");
  });
});

describe("the parts' figures (step 19)", () => {
  it("writes a figure for its unit", () => {
    expect(figureText(1234.5, "rupees")).toBe("Rs 1,234.50");
    expect(figureText(1234, "units")).toBe("1,234");
    expect(figureText(7, "orders")).toBe("7");
  });

  it("says a change in words a screen reader says well, or nothing without a period before", () => {
    expect(changeOf(1250, 1000, 25)).toEqual({ text: "up 25%", way: "up" });
    expect(changeOf(900, 1000, -10)).toEqual({ text: "down 10%", way: "down" });
    expect(changeOf(1000, 1000, 0)).toEqual({ text: "no change", way: "same" });
    expect(changeOf(500, 0, null)).toEqual({ text: "none before", way: "up" });
    expect(changeOf(0, 0, null)).toEqual({ text: "no change", way: "same" });
    expect(changeOf(500, null, null)).toBeUndefined();
  });

  it("gives the sales chart and a made report the same four figures", () => {
    expect(totalsFigures({ orders: 3, units: 40, revenue: 1500, averageOrderValue: 500 })).toEqual([
      { label: "Revenue", text: "Rs 1,500" },
      { label: "Orders", text: "3" },
      { label: "Units", text: "40" },
      { label: "Average order", text: "Rs 500" },
    ]);
  });

  it("draws the biggest bar full, never a real one as nothing, and names an estimate", () => {
    const bars = barsFrom(
      [
        { label: "2026-10", value: 1000, estimate: false },
        { label: "2026-11", value: 4, estimate: false },
        { label: "2026-12", value: 500, estimate: true },
        { label: "Empty", value: 0, estimate: false },
      ],
      "rupees",
    );
    expect(bars.map((bar) => bar.percent)).toEqual([100, 1, 50, 0]);
    expect(bars[0]).toEqual({ label: "Oct 2026", percent: 100, amount: "Rs 1,000" });
    expect(bars[2]).toEqual({ label: "Dec 2026", detail: "estimate", estimate: true, percent: 50, amount: "Rs 500" });
  });

  it("writes a table's cells for their column, and leaves an empty one empty", () => {
    expect(cellText(1500, "rupees")).toBe("Rs 1,500");
    expect(cellText(12, "number")).toBe("12");
    expect(cellText("2026-11-27", "day")).toBe("27 Nov 2026");
    expect(cellText("<img src=x>", "text")).toBe("<img src=x>");
    expect(cellText(null, "rupees")).toBe("");
  });
});
