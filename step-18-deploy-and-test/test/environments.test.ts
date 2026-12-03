// The environments (step 18, see PRODUCTION.md): production at the top level
// of wrangler.jsonc, staging in env.staging. Wrangler passes no binding,
// variable or secret down to an environment, so staging must list every one
// of its own. These tests check that it does, and that the two share nothing
// a company's data or settings could cross by: no sign-in database, Neon
// branch, cache, queue, Workflow, call counter or address. And that every
// script that deploys or migrates says which environment it means.

import { describe, expect, it } from "vitest";
import configText from "../wrangler.jsonc?raw";
import packageJson from "../package.json";
import { addressOf, environmentOf, hyperdriveIdIn, onlyEnvironment, workerNameOf } from "../scripts/environments";
import { QUEUE_ROLES, queueRole } from "../src/queue-roles";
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
    "KV namespace": (settings.kv_namespaces ?? []).map((namespace) => namespace.id),
    "call counter": (settings.ratelimits ?? []).map((limit) => limit.namespace_id),
    Workflow: (settings.workflows ?? []).map((workflow) => workflow.name),
    queue: [
      ...(settings.queues?.producers ?? []).map((producer) => producer.queue),
      ...(settings.queues?.consumers ?? []).flatMap((consumer) => [consumer.queue, ...(consumer.dead_letter_queue ? [consumer.dead_letter_queue] : [])]),
    ],
    address: Object.values(settings.vars ?? {}),
  };
}

describe("the environments", () => {
  it("has a staging environment with every binding production has, by the same names", () => {
    const bindingsOf = (settings: WorkerSettings) => ({
      d1: (settings.d1_databases ?? []).map((database) => database.binding),
      hyperdrive: (settings.hyperdrive ?? []).map((hyperdrive) => hyperdrive.binding),
      kv: (settings.kv_namespaces ?? []).map((namespace) => namespace.binding),
      ratelimits: (settings.ratelimits ?? []).map((limit) => `${limit.name} ${limit.simple.limit}/${limit.simple.period}s`),
      durableObjects: (settings.durable_objects?.bindings ?? []).map((binding) => `${binding.name} ${binding.class_name}`),
      workflows: (settings.workflows ?? []).map((workflow) => `${workflow.binding} ${workflow.class_name}`),
      producers: (settings.queues?.producers ?? []).map((producer) => producer.binding),
      consumers: (settings.queues?.consumers ?? []).length,
      ai: settings.ai?.binding,
      vars: Object.keys(settings.vars ?? {}),
      secrets: settings.secrets?.required ?? [],
    });
    expect(wranglerConfig.env).toBeDefined();
    expect(bindingsOf(staging)).toEqual(bindingsOf(production));
    // And production has them at all: a test of "equal" would pass for two empty lists.
    expect(bindingsOf(production)).toMatchObject({ d1: ["DB"], hyperdrive: ["HYPERDRIVE", "HYPERDRIVE_DEDICATED_1"], kv: ["TENANT_KV"], ai: "AI", consumers: 4 });
  });

  it("gives staging every setting of production that Wrangler does not pass down, whatever its kind", () => {
    // What Wrangler does pass down to an environment, or keeps at the top level only (its configuration docs).
    const passedDown = new Set(["$schema", "name", "main", "compatibility_date", "account_id", "compatibility_flags", "workers_dev", "preview_urls", "route", "routes", "tsconfig", "triggers", "rules", "build", "no_bundle", "find_additional_modules", "base_dir", "preserve_file_names", "minify", "keep_names", "logpush", "limits", "observability", "assets", "exports", "migrations", "placement", "upload_source_maps", "keep_vars", "send_metrics", "env"]);
    const own = Object.keys(production).filter((key) => !passedDown.has(key));
    expect(own.length).toBeGreaterThan(5);
    expect(own.filter((key) => !(key in staging)), "settings staging lacks").toEqual([]);
  });

  it("gives the two environments nothing in common: no database, branch, cache, queue, Workflow, counter or address", () => {
    const ours = resourcesOf(production);
    const theirs = resourcesOf(staging);
    for (const kind of Object.keys(ours) as (keyof typeof ours)[]) {
      expect(ours[kind].length, kind).toBeGreaterThan(0);
      expect(ours[kind].filter((name) => theirs[kind].includes(name)), `${kind} shared by production and staging`).toEqual([]);
    }
  });

  it("names each environment's resources and address after its own Worker", () => {
    for (const [environment, settings] of environments) {
      const worker = workers[environment];
      const owned = resourcesOf(settings);
      for (const name of [...owned.queue, ...owned.Workflow, ...(settings.d1_databases ?? []).map((database) => database.database_name)]) {
        expect(name, environment).toMatch(new RegExp(`^${worker}-[a-z0-9-]+$`));
        // Production's names must not be staging's: learn-mcp-step-18-staging-... also starts with learn-mcp-step-18-.
        if (environment === "production") expect(name).not.toMatch(new RegExp(`^${workers.staging}-`));
      }
      expect(settings.vars?.BETTER_AUTH_URL, environment).toMatch(new RegExp(`^https://${worker}\\.[a-z0-9-]+\\.workers\\.dev$`));
    }
  });

  it("gives each environment one queue for each of the four jobs, with its own dead-letter queues", () => {
    for (const [environment, settings] of environments) {
      const consumers = settings.queues?.consumers ?? [];
      expect(consumers.map((consumer) => queueRole(consumer.queue)).sort(), environment).toEqual([...QUEUE_ROLES].sort());
      for (const consumer of consumers.filter((one) => one.dead_letter_queue !== undefined)) {
        expect(consumers.map((one) => one.queue), environment).toContain(consumer.dead_letter_queue);
        expect(consumer.dead_letter_queue).toBe(`${consumer.queue}-dlq`);
      }
      // The producers send to this environment's own two queues.
      for (const producer of settings.queues?.producers ?? []) expect(consumers.map((one) => one.queue), environment).toContain(producer.queue);
    }
    // And the same settings in both, as the code expects them (see imports.test.ts for production's).
    const settingsOf = (settings: WorkerSettings) => (settings.queues?.consumers ?? []).map(({ queue, ...rest }) => ({ role: queueRole(queue), ...rest, dead_letter_queue: rest.dead_letter_queue === undefined ? undefined : queueRole(rest.dead_letter_queue) }));
    expect(settingsOf(staging)).toEqual(settingsOf(production));
  });

  it("declares the Durable Object class with migrations, not exports, so that a release can go out gradually", () => {
    // Cloudflare refuses "wrangler versions upload", and so gradual deployments, for a Worker that uses "exports".
    expect(wranglerConfig.exports).toBeUndefined();
    expect(wranglerConfig.migrations).toEqual([{ tag: "v1", new_sqlite_classes: ["UserState"] }]);
    // Staging takes the same class from the top level: an environment of its own would need its own migrations.
    expect((staging as { migrations?: unknown }).migrations).toBeUndefined();
    expect(staging.durable_objects?.bindings).toEqual(production.durable_objects?.bindings);
  });

  it("makes every script that deploys or migrates say which environment it means", () => {
    const scripts = packageJson.scripts as Record<string, string>;
    // Without --env, Wrangler deploys the top level and only warns; --env="" says it is meant (Wrangler's own advice).
    for (const name of ["dev", "deploy", "auth:local", "auth:remote"]) expect(scripts[name], name).toMatch(/--env=""(\s|$)/);
    for (const name of ["deploy:staging", "auth:remote:staging"]) expect(scripts[name], name).toMatch(/--env staging(\s|$)/);
    expect(scripts["check:bundle"]).toMatch(/--env="".*&&.*--env staging/);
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
    expect(() => environmentOf([], { required: true })).toThrow(/--env=staging or --env=production/);
    expect(() => environmentOf(["--env"])).toThrow(/needs a name/);
    expect(() => environmentOf(["--env", "--hyperdrive"])).toThrow(/needs a name/);
    expect(() => environmentOf(["--env=staging", "--env=production"])).toThrow(/one environment/);
    expect(() => environmentOf(["--env=Staging!"])).toThrow(/not the name/);
  });

  it("finds each environment's own address and Hyperdrive ids in wrangler.jsonc, never another's", () => {
    expect(addressOf(configText, "")).toBe(production.vars?.BETTER_AUTH_URL);
    expect(addressOf(configText, "staging")).toBe(staging.vars?.BETTER_AUTH_URL);
    for (const binding of ["HYPERDRIVE", "HYPERDRIVE_DEDICATED_1"]) {
      const ours = hyperdriveIdIn(configText, "", binding);
      const theirs = hyperdriveIdIn(configText, "staging", binding);
      expect(ours?.id).toBe(production.hyperdrive?.find((entry) => entry.binding === binding)?.id);
      expect(theirs?.id).toBe(staging.hyperdrive?.find((entry) => entry.binding === binding)?.id);
      // Where the id is, so that a script replaces it at that very place.
      expect(configText.slice(ours?.at, (ours?.at ?? 0) + (ours?.length ?? 0))).toBe(ours?.id);
      expect(configText.slice(theirs?.at, (theirs?.at ?? 0) + (theirs?.length ?? 0))).toBe(theirs?.id);
    }
    expect(() => addressOf(configText, "nowhere")).toThrow(/no environment called nowhere/);
    expect(workerNameOf(configText, "")).toBe(workers.production);
    expect(workerNameOf(configText, "staging")).toBe(workers.staging);
  });

  it("finds production's settings wherever the env block stands in the file", () => {
    const envFirst = '{ "name": "w", "env": { "staging": { "vars": { "BETTER_AUTH_URL": "https://w-staging.x.workers.dev" }, "hyperdrive": [{ "binding": "HYPERDRIVE", "id": "s" }] } }, "vars": { "BETTER_AUTH_URL": "https://w.x.workers.dev" }, "hyperdrive": [{ "binding": "HYPERDRIVE", "id": "p" }] }';
    expect(addressOf(envFirst, "")).toBe("https://w.x.workers.dev");
    expect(hyperdriveIdIn(envFirst, "", "HYPERDRIVE")?.id).toBe("p");
    expect(hyperdriveIdIn(envFirst, "staging", "HYPERDRIVE")?.id).toBe("s");
    // The blanked text keeps the file's length, so positions found in it are the file's own.
    expect(onlyEnvironment(envFirst, "staging")).toHaveLength(envFirst.length);
  });
});

describe("the queue a batch came from", () => {
  it("is known by the end of its name, in every environment", () => {
    for (const worker of Object.values(workers)) {
      expect(queueRole(`${worker}-order-imports`)).toBe("order-imports");
      expect(queueRole(`${worker}-order-imports-dlq`)).toBe("order-imports-dlq");
      expect(queueRole(`${worker}-events`)).toBe("events");
      expect(queueRole(`${worker}-events-dlq`)).toBe("events-dlq");
    }
    for (const unknown of ["learn-mcp-step-18-orders", "order-imports-extra", "events-dlq2", ""]) expect(queueRole(unknown), unknown).toBeNull();
  });
});

describe("reading wrangler.jsonc", () => {
  it("leaves comment marks inside quotes alone, and drops trailing commas", () => {
    expect(parseJsonc('{ "url": "https://a.example//x", // a comment\n "list": [1, 2,], /* more */ }')).toEqual({ url: "https://a.example//x", list: [1, 2] });
  });
});
