// The environments (see PRODUCTION.md): production at the top level of
// wrangler.jsonc, staging in env.staging. Wrangler passes no binding,
// variable or secret down to an environment, so staging must list every one
// of its own. These tests check that it does, and that the two share nothing
// a company's data or settings could cross by: no sign-in database, Neon
// branch, call counter or address. And that every script that deploys or
// migrates says which environment it means.

import { describe, expect, it } from "vitest";
import packageJson from "../package.json";
import { addressOf, environmentOf, hyperdriveIdIn, onlyEnvironment, workerNameOf } from "../scripts/environments";
import configText from "../wrangler.jsonc?raw";
import { type WorkerSettings, parseJsonc, wranglerConfig } from "./wrangler-config";

const production = wranglerConfig;
const staging = wranglerConfig.env?.staging ?? {};
/** Cloudflare names an environment's Worker <name>-<environment>. */
const workers = { production: production.name, staging: `${production.name}-staging` };
const environments: [keyof typeof workers, WorkerSettings][] = [
  ["production", production],
  ["staging", staging],
];

/** Every name and id of an environment's own resources, by kind. */
function resourcesOf(settings: WorkerSettings) {
  return {
    "sign-in database": (settings.d1_databases ?? []).flatMap((database) => [database.database_name, database.database_id]),
    "Hyperdrive configuration": (settings.hyperdrive ?? []).map((hyperdrive) => hyperdrive.id),
    "call counter": (settings.ratelimits ?? []).map((limit) => limit.namespace_id),
    address: [settings.vars?.BETTER_AUTH_URL ?? ""],
  };
}

describe("the environments", () => {
  it("has a staging environment with every binding production has, by the same names", () => {
    const bindingsOf = (settings: WorkerSettings) => ({
      d1: (settings.d1_databases ?? []).map((database) => database.binding),
      hyperdrive: (settings.hyperdrive ?? []).map((hyperdrive) => hyperdrive.binding),
      ratelimits: (settings.ratelimits ?? []).map((limit) => `${limit.name} ${limit.simple.limit}/${limit.simple.period}s`),
      durableObjects: (settings.durable_objects?.bindings ?? []).map((binding) => `${binding.name} ${binding.class_name}`),
      email: (settings.send_email ?? []).map((binding) => binding.name),
      vars: Object.keys(settings.vars ?? {}),
      secrets: settings.secrets?.required ?? [],
    });
    expect(wranglerConfig.env).toBeDefined();
    expect(Object.keys(wranglerConfig.env ?? {})).toEqual(["staging"]);
    expect(bindingsOf(staging)).toEqual(bindingsOf(production));
    // And production has them at all: a test of "equal" would pass for two empty lists.
    expect(bindingsOf(production)).toEqual({
      d1: ["DB"],
      hyperdrive: ["HYPERDRIVE"],
      ratelimits: ["MCP_CALLS 120/60s"],
      durableObjects: ["USER_STATE UserState"],
      email: ["EMAIL"],
      vars: ["BETTER_AUTH_URL", "STRIPE_PRICE_PRO", "STRIPE_PRICE_TEAM", "STRIPE_PORTAL_CONFIGURATION", "UPGRADE_OFFERS", "ALERT_EMAIL_FROM"],
      secrets: ["BETTER_AUTH_SECRET", "CONFIRMATION_SECRET", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
    });
  });

  it("gives staging every setting of production that Wrangler does not pass down, whatever its kind", () => {
    // What Wrangler does pass down to an environment, or keeps at the top level only (its configuration docs).
    const passedDown = new Set([
      "$schema", "name", "main", "compatibility_date", "account_id", "compatibility_flags", "workers_dev", "preview_urls", "route", "routes", "tsconfig", "triggers", "rules", "build",
      "no_bundle", "find_additional_modules", "base_dir", "preserve_file_names", "minify", "keep_names", "logpush", "limits", "observability", "placement", "assets", "migrations", "env",
    ]);
    const own = Object.keys(production).filter((key) => !passedDown.has(key));
    expect(own.sort()).toEqual(["d1_databases", "durable_objects", "hyperdrive", "ratelimits", "secrets", "send_email", "vars"]);
    expect(own.filter((key) => !(key in staging)), "settings staging lacks").toEqual([]);
  });

  it("gives the two environments nothing in common that data could cross by: no sign-in database, Neon branch, call counter or address", () => {
    const ours = resourcesOf(production);
    const theirs = resourcesOf(staging);
    for (const kind of Object.keys(ours) as (keyof typeof ours)[]) {
      expect(ours[kind].length, kind).toBeGreaterThan(0);
      for (const value of [...ours[kind], ...theirs[kind]]) expect(value, kind).not.toBe("");
      expect(ours[kind].filter((name) => theirs[kind].includes(name)), `${kind} shared by production and staging`).toEqual([]);
    }
  });

  it("names each environment's sign-in database and address after its own Worker", () => {
    for (const [environment, settings] of environments) {
      const worker = workers[environment];
      expect((settings.d1_databases ?? []).map((database) => database.database_name), environment).toEqual([`${worker}-auth`]);
      expect(settings.vars?.BETTER_AUTH_URL, environment).toMatch(new RegExp(`^https://${worker}\\.[a-z0-9-]+\\.workers\\.dev$`));
    }
    // Both in the same Cloudflare account: the same workers.dev name after the Worker's.
    const accountOf = (settings: WorkerSettings) => /^https:\/\/[a-z0-9-]+\.([a-z0-9-]+)\.workers\.dev$/.exec(settings.vars?.BETTER_AUTH_URL ?? "")?.[1];
    expect(accountOf(staging)).toBe(accountOf(production));
  });

  it("sells the same plans in both: one Stripe sandbox, in test mode, with each environment's own webhook secret", () => {
    for (const name of ["STRIPE_PRICE_PRO", "STRIPE_PRICE_TEAM", "STRIPE_PORTAL_CONFIGURATION", "UPGRADE_OFFERS"]) expect(staging.vars?.[name], name).toBe(production.vars?.[name]);
    // The keys themselves are secrets of each environment, never in this file.
    expect(configText).not.toMatch(/(sk|rk)_(test|live)_|whsec_/);
  });

  it("gives each environment the email service by one binding, with no address written into it, and a sender that is an address or still empty", () => {
    for (const [environment, settings] of environments) {
      // One binding, named EMAIL, and not a remote one: on a developer's computer nothing is really sent.
      expect(settings.send_email, environment).toEqual([{ name: "EMAIL" }]);
      // Empty until a sending domain is onboarded: the server then sends nothing, and says so on each alert.
      expect(settings.vars?.ALERT_EMAIL_FROM ?? "missing", environment).toMatch(/^$|^[^\s@]+@[^\s@]+\.[^\s@]+$/);
    }
    // One Cloudflare account, one email service: both environments send from the same address.
    expect(staging.vars?.ALERT_EMAIL_FROM).toBe(production.vars?.ALERT_EMAIL_FROM);
  });

  it("binds nothing the product does not use: no KV, no queue, no Workflow, no AI model, in either environment", () => {
    for (const [environment, settings] of environments) {
      for (const unused of ["kv_namespaces", "queues", "workflows", "ai", "vectorize", "r2_buckets", "services", "analytics_engine_datasets", "browser"]) {
        expect(unused in settings, `${environment}: ${unused}`).toBe(false);
      }
    }
    // One Hyperdrive configuration each: every company is in the same database.
    expect(production.hyperdrive).toHaveLength(1);
    expect(staging.hyperdrive).toHaveLength(1);
  });

  it("declares the Durable Object class with migrations, not exports, so that a release can go out gradually", () => {
    // Cloudflare refuses "wrangler versions upload", and so gradual deployments, for a Worker that uses "exports".
    expect(wranglerConfig.exports).toBeUndefined();
    expect(wranglerConfig.migrations).toEqual([{ tag: "v1", new_sqlite_classes: ["UserState"] }]);
    // Staging takes the same class from the top level: it lists the binding, and no migrations of its own.
    expect((staging as { migrations?: unknown }).migrations).toBeUndefined();
    expect(staging.durable_objects?.bindings).toEqual(production.durable_objects?.bindings);
  });

  it("makes every script that deploys or migrates say which environment it means", () => {
    const scripts = packageJson.scripts as Record<string, string>;
    // Without --env, Wrangler deploys the top level and only warns; --env="" says it is meant (Wrangler's own advice).
    for (const name of ["dev", "deploy", "auth:local", "auth:remote"]) expect(scripts[name], name).toMatch(/--env=""(\s|$)/);
    for (const name of ["deploy:staging", "auth:remote:staging"]) expect(scripts[name], name).toMatch(/--env staging(\s|$)/);
    expect(scripts["check:bundle"]).toMatch(/--env="".*&&.*--env staging/);
    // And no script deploys without saying so.
    for (const [name, script] of Object.entries(scripts)) {
      if (/wrangler (deploy|d1 migrations apply|dev)\b/.test(script)) expect(script, name).toMatch(/--env(=""| staging)/);
    }
  });
});

describe("which environment a script means (scripts/environments.ts)", () => {
  it("reads --env=name and --env name alike, and production as the top level", () => {
    expect(environmentOf(["--env=staging"])).toBe("staging");
    expect(environmentOf(["--hyperdrive", "--env", "staging"])).toBe("staging");
    expect(environmentOf(["--env=production"])).toBe("");
    expect(environmentOf(["--env", "production"])).toBe("");
    expect(environmentOf([])).toBe("");
  });

  it("refuses a missing, doubled or strange name, and no name at all when one is required", () => {
    expect(() => environmentOf([], { required: true })).toThrow(/Say which environment/);
    expect(() => environmentOf(["--env"])).toThrow(/needs a name/);
    expect(() => environmentOf(["--env", "--hyperdrive"])).toThrow(/needs a name/);
    expect(() => environmentOf(["--env=staging", "--env=production"])).toThrow(/one environment/);
    expect(() => environmentOf(["--env=Staging!"])).toThrow(/not the name/);
  });

  it("finds each environment's own address and Hyperdrive id in wrangler.jsonc, never the other's", () => {
    expect(addressOf(configText, "")).toBe(production.vars?.BETTER_AUTH_URL);
    expect(addressOf(configText, "staging")).toBe(staging.vars?.BETTER_AUTH_URL);
    const ours = hyperdriveIdIn(configText, "", "HYPERDRIVE");
    const theirs = hyperdriveIdIn(configText, "staging", "HYPERDRIVE");
    expect(ours?.id).toBe(production.hyperdrive?.[0]?.id);
    expect(theirs?.id).toBe(staging.hyperdrive?.[0]?.id);
    expect(ours?.id).not.toBe(theirs?.id);
    // Where the id is, so that a script replaces it at that very place.
    expect(configText.slice(ours?.at, (ours?.at ?? 0) + (ours?.length ?? 0))).toBe(ours?.id);
    expect(configText.slice(theirs?.at, (theirs?.at ?? 0) + (theirs?.length ?? 0))).toBe(theirs?.id);
    expect(() => addressOf(configText, "nowhere")).toThrow(/no environment called nowhere/);
    expect(workerNameOf(configText, "")).toBe(workers.production);
    expect(workerNameOf(configText, "staging")).toBe(workers.staging);
  });

  it("finds production's settings wherever the env block stands in the file", () => {
    const envFirst = '{ "name": "w", "env": { "staging": { "vars": { "BETTER_AUTH_URL": "https://w-staging.x.workers.dev" }, "hyperdrive": [{ "binding": "HYPERDRIVE", "id": "s" }] } }, "vars": { "BETTER_AUTH_URL": "https://w.x.workers.dev" }, "hyperdrive": [{ "binding": "HYPERDRIVE", "id": "p" }] }';
    expect(addressOf(envFirst, "")).toBe("https://w.x.workers.dev");
    expect(hyperdriveIdIn(envFirst, "", "HYPERDRIVE")?.id).toBe("p");
    expect(hyperdriveIdIn(envFirst, "staging", "HYPERDRIVE")?.id).toBe("s");
    expect(addressOf(envFirst, "staging")).toBe("https://w-staging.x.workers.dev");
    // What is blanked out keeps its length, so every position is still the file's own.
    expect(onlyEnvironment(envFirst, "").length).toBe(envFirst.length);
    expect(onlyEnvironment(envFirst, "staging").length).toBe(envFirst.length);
    expect(parseJsonc(envFirst)).toMatchObject({ name: "w" });
  });
});
