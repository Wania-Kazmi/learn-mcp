// The plan screen (step 20): the screen of get_my_plan.
//
// It SHOWS where the company stands, and decides nothing: which plan it is
// on, this month's units, when they start again, and what the plan includes.
// Who has paid is decided on the server, on every call, never here (book
// lesson 20.15): anybody who uses a page can read it.
//
// NO CHECKOUT HERE. For an admin whose app may be offered an upgrade, the
// server sends a link to its own page, which opens Stripe's page in the
// person's browser. This screen only asks the chat app to open that link
// (MCP Apps' openLink): the chat app shows where it leads first. No card
// field, no price to agree to, nothing to buy is ever drawn in the frame. In
// a chat app that cannot open links, the link is shown as text to copy.
//
// Built from the approved parts (parts/): KPI cards, the progress bar and the
// table. Every value is written as text.

import { useState } from "react";
import { type MyPlan, myPlanSchema } from "../../src/widget-contract";
import { whole } from "../format";
import { type Host, useHost } from "../host";
import { DataTable } from "../parts/data-table";
import { KpiCards } from "../parts/kpi-cards";
import { ProgressBar } from "../parts/progress-bar";
import { Notice, Shell } from "../ui";

/** The words for how a paid plan stands, as a person reads them. */
const STANDING: Record<MyPlan["plan"]["status"], string> = {
  active: "Paid and active",
  past_due: "A payment failed: Stripe tries again",
  canceled: "The paid plan ended",
  none: "No paid plan",
};

export function MyPlanScreen() {
  const host = useHost("my-plan", myPlanSchema);
  return (
    <Shell host={host} title="Your plan" waiting="Reading your plan…">
      {(plan) => <PlanView plan={plan} host={host} />}
    </Shell>
  );
}

/** The plan itself, and the way to a bigger one where the server offers it. */
export function PlanView({ plan, host }: { plan: MyPlan; host: Pick<Host<unknown>, "can" | "openLink"> }) {
  const { units, month } = plan;
  return (
    <>
      <h1>{plan.plan.title} plan</h1>
      <p className="sub">
        {STANDING[plan.plan.status]}. Units of {month.words}; they start again on {month.resets_words}.
      </p>
      <section className="panel">
        <KpiCards
          title="This month"
          data={[
            { label: "Used", text: whole(units.used) },
            { label: "Left", text: whole(units.left) },
            { label: "A month", text: whole(units.allowance) },
          ]}
        />
        <ProgressBar done={units.used} of={units.allowance} percent={units.percent} label={`${units.percent}% of the month's units used`} />
        <p className="sub">{units.percent}% used</p>
      </section>
      <section className="panel">
        <DataTable
          title="What it includes"
          data={{
            caption: `What the ${plan.plan.title} plan includes`,
            columns: [{ label: "Feature" }, { label: "Included" }],
            rows: plan.includes.map((line) => ({ key: line.label, cells: [line.label, line.included ? "Yes" : "No"] })),
          }}
        />
      </section>
      {plan.note ? <Notice kind="hint">{plan.note}</Notice> : null}
      {plan.upgrade ? <Upgrade upgrade={plan.upgrade} host={host} /> : null}
    </>
  );
}

/** The way to a bigger plan: a link the chat app opens outside the chat, never a checkout in the frame. */
function Upgrade({ upgrade, host }: { upgrade: NonNullable<MyPlan["upgrade"]>; host: Pick<Host<unknown>, "can" | "openLink"> }) {
  const [opened, setOpened] = useState<"not-yet" | "opened" | "refused">("not-yet");
  const offer = `${upgrade.plan_title}: $${upgrade.dollars_a_month} a month, ${whole(upgrade.units_a_month)} units a month.`;
  if (!host.can.openLinks) {
    return (
      <Notice kind="hint">
        {offer} To upgrade, an admin opens this link outside the chat (it works for {upgrade.minutes} minutes, for you only): {upgrade.url}
      </Notice>
    );
  }
  return (
    <section className="panel">
      <p className="sub">{offer} Payment is taken on Stripe's page, outside the chat.</p>
      <button type="button" onClick={async () => setOpened((await host.openLink(upgrade.url)) ? "opened" : "refused")}>
        Upgrade to {upgrade.plan_title} on Stripe
      </button>
      {opened === "opened" ? <Notice kind="done">Stripe's page is open in your browser. The plan changes when Stripe confirms the payment.</Notice> : null}
      {opened === "refused" ? (
        <Notice kind="problem">
          The chat app did not open the link. Open it yourself (it works for {upgrade.minutes} minutes, for you only): {upgrade.url}
        </Notice>
      ) : null}
    </section>
  );
}
