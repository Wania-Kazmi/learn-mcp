// The environment (steps 19 to 21, see PRODUCTION.md). Step 18 ran staging
// and production as two Workers that share nothing; step 19 ran production
// only, at the top level of wrangler.jsonc, because its Cloudflare account's
// Free plan allows 10 Hyperdrive configurations and staging would have needed
// 2 more than were left; step 20 kept that one environment, and step 21
// starts as a copy of it. These tests
// check that the config is the one environment it says it is: every binding
// the server needs, every resource named after this step's own Worker (so
// nothing is shared with step 20, which is still being graded), the queues
// routed by what they are for, the Durable Object declared so that a release
// can go out gradually, and no script that names an environment the config
// does not have.

import { describe, expect, it } from "vitest";
import configText from "../wrangler.jsonc?raw";
import packageJson from "../package.json";
import { addressOf, environmentOf, hyperdriveIdIn, onlyEnvironment, workerNameOf } from "../scripts/environments";
import { QUEUE_ROLES, queueRole } from "../src/queue-roles";
import { type WorkerSettings, parseJsonc, wranglerConfig } from "./wrangler-config";

const production = wranglerConfig;
const worker = production.name;

/** Every name of the Worker's own resources, by kind. */
function namesOf(settings: WorkerSettings) {
  return {
    "sign-in database": (settings.d1_databases ?? []).map((database) => database.database_name),
    Workflow: (settings.workflows ?? []).map((workflow) => workflow.name),
    queue: [
      ...(settings.queues?.producers ?? []).map((producer) => producer.queue),
      ...(settings.queues?.consumers ?? []).flatMap((consumer) => [consumer.queue, ...(consumer.dead_letter_queue ? [consumer.dead_letter_queue] : [])]),
    ],
  };
}

describe("the environment", () => {
  it("is production only: no env block, and every binding the server needs", () => {
    expect(wranglerConfig.env).toBeUndefined();
    expect({
      d1: (production.d1_databases ?? []).map((database) => database.binding),
      hyperdrive: (production.hyperdrive ?? []).map((hyperdrive) => hyperdrive.binding),
      kv: (production.kv_namespaces ?? []).map((namespace) => namespace.binding),
      ratelimits: (production.ratelimits ?? []).map((limit) => `${limit.name} ${limit.simple.limit}/${limit.simple.period}s`),
      durableObjects: (production.durable_objects?.bindings ?? []).map((binding) => `${binding.name} ${binding.class_name}`),
      workflows: (production.workflows ?? []).map((workflow) => `${workflow.binding} ${workflow.class_name}`),
      producers: (production.queues?.producers ?? []).map((producer) => producer.binding),
      consumers: (production.queues?.consumers ?? []).length,
      ai: production.ai?.binding,
      vars: Object.keys(production.vars ?? {}),
      secrets: production.secrets?.required ?? [],
    }).toEqual({
      d1: ["DB"],
      hyperdrive: ["HYPERDRIVE", "HYPERDRIVE_DEDICATED_1"],
      kv: ["TENANT_KV"],
      ratelimits: ["MCP_CALLS 120/60s"],
      durableObjects: ["USER_STATE UserState"],
      workflows: ["SALES_REPORTS GenerateSalesReport"],
      producers: ["ORDER_IMPORTS", "EVENT_DELIVERIES"],
      consumers: 4,
      ai: "AI",
      // The prices of the two paid plans and whether upgrades are offered (step 20): settings, not secrets.
      vars: ["BETTER_AUTH_URL", "STRIPE_PRICE_PRO", "STRIPE_PRICE_TEAM", "STRIPE_PORTAL_CONFIGURATION", "UPGRADE_OFFERS"],
      // Stripe's test-mode key and its webhook's signing secret (step 20).
      secrets: ["BETTER_AUTH_SECRET", "CONFIRMATION_SECRET", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
    });
  });

  it("names its resources and address after its own Worker, so nothing is shared with step 20", () => {
    expect(worker).toBe("learn-mcp-step-21");
    const names = namesOf(production);
    for (const kind of Object.keys(names) as (keyof typeof names)[]) {
      expect(names[kind].length, kind).toBeGreaterThan(0);
      for (const name of names[kind]) expect(name, kind).toMatch(new RegExp(`^${worker}-[a-z0-9-]+$`));
    }
    expect(production.vars?.BETTER_AUTH_URL).toMatch(new RegExp(`^https://${worker}\\.[a-z0-9-]+\\.workers\\.dev$`));
    // Two Workers with the same call counter share its counts: 2001 is step 20's.
    expect((production.ratelimits ?? []).map((limit) => limit.namespace_id)).toEqual(["2101"]);
  });

  it("gives one queue to each of the four jobs, with its own dead-letter queues", () => {
    const consumers = production.queues?.consumers ?? [];
    expect(consumers.map((consumer) => queueRole(consumer.queue)).sort()).toEqual([...QUEUE_ROLES].sort());
    for (const consumer of consumers.filter((one) => one.dead_letter_queue !== undefined)) {
      expect(consumers.map((one) => one.queue)).toContain(consumer.dead_letter_queue);
      expect(consumer.dead_letter_queue).toBe(`${consumer.queue}-dlq`);
    }
    for (const producer of production.queues?.producers ?? []) expect(consumers.map((one) => one.queue)).toContain(producer.queue);
  });

  it("declares the Durable Object class with migrations, not exports, so that a release can go out gradually", () => {
    // Cloudflare refuses "wrangler versions upload", and so gradual deployments, for a Worker that uses "exports".
    expect(wranglerConfig.exports).toBeUndefined();
    expect(wranglerConfig.migrations).toEqual([{ tag: "v1", new_sqlite_classes: ["UserState"] }]);
  });

  it("has no script for an environment the config does not have", () => {
    const scripts = packageJson.scripts as Record<string, string>;
    for (const [name, command] of Object.entries(scripts)) {
      expect(name).not.toMatch(/staging/);
      expect(command, name).not.toMatch(/--env[ =]["']?staging/);
    }
    // With no env block, a plain "wrangler deploy" is production: nothing else to name.
    for (const name of ["dev", "deploy", "auth:local", "auth:remote", "check:bundle"]) expect(scripts[name], name).toMatch(/^wrangler /);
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
    expect(() => environmentOf([], { required: true })).toThrow(/such as --env=production/);
    expect(() => environmentOf(["--env"])).toThrow(/needs a name/);
    expect(() => environmentOf(["--env", "--hyperdrive"])).toThrow(/needs a name/);
    expect(() => environmentOf(["--env=staging", "--env=production"])).toThrow(/one environment/);
    expect(() => environmentOf(["--env=Staging!"])).toThrow(/not the name/);
  });

  it("finds production's address and Hyperdrive ids in this wrangler.jsonc, and refuses an environment it does not have", () => {
    expect(addressOf(configText, "")).toBe(production.vars?.BETTER_AUTH_URL);
    for (const binding of ["HYPERDRIVE", "HYPERDRIVE_DEDICATED_1"]) {
      const found = hyperdriveIdIn(configText, "", binding);
      expect(found?.id).toBe(production.hyperdrive?.find((entry) => entry.binding === binding)?.id);
      // Where the id is, so that a script replaces it at that very place.
      expect(configText.slice(found?.at, (found?.at ?? 0) + (found?.length ?? 0))).toBe(found?.id);
    }
    expect(() => addressOf(configText, "staging")).toThrow(/no environment called staging/);
    expect(workerNameOf(configText, "")).toBe(worker);
  });

  it("finds production's settings wherever an env block stands in the file", () => {
    const envFirst = '{ "name": "w", "env": { "staging": { "vars": { "BETTER_AUTH_URL": "https://w-staging.x.workers.dev" }, "hyperdrive": [{ "binding": "HYPERDRIVE", "id": "s" }] } }, "vars": { "BETTER_AUTH_URL": "https://w.x.workers.dev" }, "hyperdrive": [{ "binding": "HYPERDRIVE", "id": "p" }] }';
    expect(addressOf(envFirst, "")).toBe("https://w.x.workers.dev");
    expect(hyperdriveIdIn(envFirst, "", "HYPERDRIVE")?.id).toBe("p");
    expect(hyperdriveIdIn(envFirst, "staging", "HYPERDRIVE")?.id).toBe("s");
    // The blanked text keeps the file's length, so positions found in it are the file's own.
    expect(onlyEnvironment(envFirst, "staging")).toHaveLength(envFirst.length);
  });
});

describe("the queue a batch came from", () => {
  it("is known by the end of its name", () => {
    expect(queueRole(`${worker}-order-imports`)).toBe("order-imports");
    expect(queueRole(`${worker}-order-imports-dlq`)).toBe("order-imports-dlq");
    expect(queueRole(`${worker}-events`)).toBe("events");
    expect(queueRole(`${worker}-events-dlq`)).toBe("events-dlq");
    for (const unknown of [`${worker}-orders`, "order-imports-extra", "events-dlq2", ""]) expect(queueRole(unknown), unknown).toBeNull();
  });
});

describe("reading wrangler.jsonc", () => {
  it("leaves comment marks inside quotes alone, and drops trailing commas", () => {
    expect(parseJsonc('{ "url": "https://a.example//x", // a comment\n "list": [1, 2,], /* more */ }')).toEqual({ url: "https://a.example//x", list: [1, 2] });
  });
});
