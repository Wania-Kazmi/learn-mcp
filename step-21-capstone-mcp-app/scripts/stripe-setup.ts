// npm run stripe:setup
//
// Makes the two paid plans' prices in Stripe's TEST mode, and writes
// their ids into wrangler.jsonc, where the server reads them (STRIPE_PRICE_PRO
// and STRIPE_PRICE_TEAM). Run it once; running it again finds the same prices
// by their lookup keys and makes nothing new.
//
// It reads STRIPE_SECRET_KEY from .dev.vars, where you paste your own test
// key (never in a prompt or a chat). It refuses a live key: this step is
// test mode only. It prints the price ids, which are not secret (anyone who
// pays sees them), and never the key.
//
// The prices are written out below, because a script may import only a few
// files of src/ (ARCHITECTURE.md, rule 4). A test keeps them the same as
// src/plans.ts (test/billing.test.ts), so the page that describes the plans
// and what Stripe charges cannot drift apart.

import { readFileSync, writeFileSync } from "node:fs";

/** The paid plans and their monthly prices in US dollars: the same as src/plans.ts. */
const PLANS = { pro: { title: "Pro", dollarsAMonth: 29 }, team: { title: "Team", dollarsAMonth: 99 } } as const;
type PaidPlan = keyof typeof PLANS;
const PAID_PLANS = Object.keys(PLANS) as PaidPlan[];

const API = "https://api.stripe.com/v1";
const key = process.env.STRIPE_SECRET_KEY ?? "";

if (!/^(sk|rk)_test_[A-Za-z0-9]{8,250}$/.test(key)) {
  console.error(
    key === ""
      ? "STRIPE_SECRET_KEY is empty. Paste your Stripe TEST secret key (sk_test_...) into .dev.vars yourself, then run this again."
      : "STRIPE_SECRET_KEY is not a Stripe test-mode key (sk_test_... or rk_test_...). This step uses test mode only, so nothing was made.",
  );
  process.exit(1);
}

/** The lookup key of a plan's monthly price: how this script finds the price again. */
// Keys of this product's own: Stockroom's sales server has prices in the same Stripe sandbox, under other keys.
const lookupKeyOf = (plan: PaidPlan) => `stockroom_inventory_${plan}_monthly`;

async function stripe(path: string, init: { method?: string; form?: URLSearchParams } = {}): Promise<Record<string, unknown>> {
  const answer = await fetch(`${API}${path}`, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${key}`, ...(init.form ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
    body: init.form,
  });
  const body = (await answer.json()) as Record<string, unknown>;
  if (!answer.ok) {
    const error = body.error as { message?: unknown } | undefined;
    throw new Error(`Stripe answered ${answer.status}: ${typeof error?.message === "string" ? error.message : "no message"}`);
  }
  return body;
}

const query = new URLSearchParams({ active: "true", limit: "10" });
for (const plan of PAID_PLANS) query.append("lookup_keys[]", lookupKeyOf(plan));
const found = ((await stripe(`/prices?${query}`)).data as { id: string; lookup_key: string; unit_amount: number; currency: string; livemode: boolean; product: string }[]) ?? [];

const ids: Record<PaidPlan, string> = { pro: "", team: "" };
/** Each price's product: the customer portal lists the plans a company may switch between by product. */
const products: Record<PaidPlan, string> = { pro: "", team: "" };
for (const plan of PAID_PLANS) {
  const cents = PLANS[plan].dollarsAMonth * 100;
  const existing = found.find((price) => price.lookup_key === lookupKeyOf(plan));
  if (existing && existing.unit_amount === cents && existing.currency === "usd" && !existing.livemode) {
    ids[plan] = existing.id;
    products[plan] = existing.product;
    console.log(`${PLANS[plan].title}: found the price ${existing.id} ($${PLANS[plan].dollarsAMonth} a month, test mode).`);
    continue;
  }
  const form = new URLSearchParams({
    "product_data[name]": `Stockroom Inventory ${PLANS[plan].title}`,
    unit_amount: String(cents),
    currency: "usd",
    "recurring[interval]": "month",
    lookup_key: lookupKeyOf(plan),
    // A price with this lookup key that has another amount gives the key up to this one.
    transfer_lookup_key: "true",
  });
  const made = await stripe("/prices", { method: "POST", form });
  if (made.livemode !== false || typeof made.id !== "string") throw new Error("Stripe did not make a test-mode price.");
  ids[plan] = made.id;
  products[plan] = String(made.product);
  console.log(`${PLANS[plan].title}: made the price ${made.id} ($${PLANS[plan].dollarsAMonth} a month, test mode).`);
}

// THE CUSTOMER PORTAL'S SETTINGS. A company that pays already changes its plan there (Pro and Team, with the
// difference prorated), its card, or cancels at the end of the paid month (see src/billing-pages.ts): a second Checkout
// would start a second subscription. The settings are kept as one configuration, found again by its name.
const PORTAL_NAME = "Stockroom Inventory plans";
const portalForm = new URLSearchParams({
  name: PORTAL_NAME,
  "features[payment_method_update][enabled]": "true",
  "features[invoice_history][enabled]": "true",
  "features[subscription_cancel][enabled]": "true",
  "features[subscription_cancel][mode]": "at_period_end",
  "features[subscription_update][enabled]": "true",
  "features[subscription_update][proration_behavior]": "create_prorations",
  "features[subscription_update][default_allowed_updates][0]": "price",
});
PAID_PLANS.forEach((plan, index) => {
  portalForm.set(`features[subscription_update][products][${index}][product]`, products[plan]);
  portalForm.set(`features[subscription_update][products][${index}][prices][0]`, ids[plan]);
});
const portals = ((await stripe("/billing_portal/configurations?active=true&limit=100")).data as { id: string; name?: string | null; livemode: boolean }[]) ?? [];
const existingPortal = portals.find((portal) => portal.name === PORTAL_NAME && !portal.livemode);
// Made once, and brought up to date on every run, so that it always offers exactly the two prices above.
const portal = await stripe(existingPortal ? `/billing_portal/configurations/${existingPortal.id}` : "/billing_portal/configurations", { method: "POST", form: portalForm });
if (portal.livemode !== false || typeof portal.id !== "string") throw new Error("Stripe did not keep a test-mode portal configuration.");
console.log(`The customer portal: ${existingPortal ? "brought up to date" : "made"} the configuration ${portal.id} (switch between Pro and Team, cancel at the end of the month, update the card).`);

const configPath = "wrangler.jsonc";
let config = readFileSync(configPath, "utf8");
const settings: [string, string][] = [...PAID_PLANS.map((plan): [string, string] => [`STRIPE_PRICE_${plan.toUpperCase()}`, ids[plan]]), ["STRIPE_PORTAL_CONFIGURATION", String(portal.id)]];
// Production and staging use this one Stripe sandbox, so each of them gets the same ids: every place
// in the file that names one of the three settings is written.
for (const [name, value] of settings) {
  const line = new RegExp(`("${name}":\\s*)"[^"]*"`, "g");
  const places = config.match(line)?.length ?? 0;
  if (places === 0) throw new Error(`${configPath} has no "${name}" under vars.`);
  config = config.replace(line, `$1"${value}"`);
}
writeFileSync(configPath, config);
console.log(`Wrote the two price ids and the portal's configuration id into ${configPath}, for production and for staging. Nothing secret was printed.`);
