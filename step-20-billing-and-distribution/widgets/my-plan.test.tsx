// The plan screen (step 20), drawn to HTML without a browser: what it shows,
// that it holds no checkout, and that the upgrade link only ever goes to the
// chat app to open, or is shown as text to copy.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type MyPlan, myPlanSchema } from "../src/widget-contract";
import { PlanView } from "./screens/my-plan";

const LINK = "http://localhost/billing/checkout?company=abc&s=v2.pro-1.sig";

const plan = (more: Partial<MyPlan> = {}): MyPlan =>
  myPlanSchema.parse({
    plan: { name: "free", title: "Free", status: "none", dollars_a_month: 0 },
    month: { month: "2026-12", words: "December 2026", resets_on: "2027-01-01", resets_words: "1 January 2027" },
    units: { used: 120, allowance: 300, left: 180, percent: 40 },
    includes: [
      { label: "300 units a month", included: true },
      { label: "Bulk imports of orders", included: false },
      { label: "Sales reports", included: false },
    ],
    upgrade: { plan_title: "Pro", dollars_a_month: 29, units_a_month: 5000, url: LINK, minutes: 30 },
    note: null,
    ...more,
  });

const host = (openLinks: boolean) => ({ can: { callTools: true, tellModel: true, sendMessage: true, openLinks }, openLink: async () => true });
const draw = (data: MyPlan, openLinks = true) => renderToStaticMarkup(<PlanView plan={data} host={host(openLinks)} />);

describe("the plan screen", () => {
  it("shows the plan, this month's units and when they start again, and what the plan includes", () => {
    const html = draw(plan());
    expect(html).toContain("<h1>Free plan</h1>");
    expect(html).toContain("Units of December 2026; they start again on 1 January 2027.");
    for (const figure of [">Used<", ">120<", ">Left<", ">180<", ">300<"]) expect(html).toContain(figure);
    expect(html).toContain('role="progressbar"');
    expect(html).toContain("Bulk imports of orders");
  });

  it("holds no checkout: no form, no field, no card, only a button that asks the chat app to open the link", () => {
    const html = draw(plan());
    expect(html).not.toMatch(/<form|<input|card number|cvc/i);
    expect(html).toContain(">Upgrade to Pro on Stripe</button>");
    // The link is not drawn as an address the frame would follow: the chat app opens it.
    expect(html).not.toContain(`href="${LINK}"`);
  });

  it("shows the link as text to copy where the chat app cannot open links", () => {
    const html = draw(plan(), false);
    expect(html).not.toContain("<button");
    expect(html).toContain(LINK.replaceAll("&", "&amp;"));
  });

  it("offers nothing when the server sends no upgrade: a member, the largest plan, or an app that may not be offered one", () => {
    const html = draw(plan({ upgrade: null, note: "An admin of your company can change its plan." }));
    expect(html).not.toContain("<button");
    expect(html).not.toContain("Stripe");
    expect(html).toContain("An admin of your company can change its plan.");
  });

  it("writes what it was sent as text, never as markup", () => {
    const html = draw(plan({ note: '<img src=x onerror="alert(1)">', includes: [{ label: "<script>bad()</script>", included: true }] }));
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;img");
  });
});
