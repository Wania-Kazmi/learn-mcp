// The limit on all of a person's calls (see src/call-limit.ts): the
// real limit, with Cloudflare's rate limiting binding as the test runtime
// gives it. The other test files run with it out of the way (test/call-limit.ts).

import { describe, expect, it } from "vitest";
import wranglerConfig from "../wrangler.jsonc?raw";
import { withTheRealCallLimit } from "./call-limit";
import { memberOf, userWithSampleData } from "./companies";
import { connect } from "./connect";
import { mcpClient } from "./mcp";
import { sql } from "./sales-db";

withTheRealCallLimit();

// What SECURITY.md promises, written here rather than read from the code under test: a test that took its numbers
// from src/call-limit.ts would still pass if they were changed there.
const UNITS_A_MINUTE = 120;
const UNITS_A_DASHBOARD = 8;

/**
 * Waits, when need be, until the rate limiter's minute has at least 20 seconds left. Its windows are aligned to the
 * clock (the test runtime counts in fixed minutes, as Cloudflare's period of 60 seconds says), so a test's calls that
 * ran into the next minute would find their count started again, and the test would fail now and then.
 */
async function startOfAFreshEnoughMinute(): Promise<void> {
  const left = 60_000 - (Date.now() % 60_000);
  if (left < 20_000) await new Promise((resolve) => setTimeout(resolve, left + 100));
}

describe("the limit on all of a person's calls", () => {
  it(`lets ${UNITS_A_MINUTE} units through in a minute, then answers 429 with when to try again, and keeps each person's count apart`, async () => {
    const admin = await userWithSampleData("Call Limit");
    const colleague = await memberOf(admin, "Call Limit");
    const client = mcpClient(admin.accessToken);
    // All at once, so that they land in one minute.
    await startOfAFreshEnoughMinute();
    const statuses = await Promise.all(Array.from({ length: UNITS_A_MINUTE }, async () => (await client.raw("tools/list", {})).status));
    expect(statuses.filter((status) => status !== 200)).toEqual([]);

    const limited = await client.raw("tools/list", {});
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("60");
    expect(((await limited.json()) as { error: { message: string } }).error.message).toContain("Too many calls in one minute");

    // A colleague in the same company has a count of their own.
    expect((await mcpClient(colleague.accessToken).raw("tools/list", {})).status).toBe(200);
  }, 90_000);

  it("counts the calls the scope refuses too, so that their audit rows cannot flood the log", async () => {
    const admin = await userWithSampleData("Call Limit Refused");
    // The same person's app that may only read, sending what it may not.
    const reader = await connect(admin.browser, { scope: "openid stockroom:read" });
    const order = { name: "create_purchase_order", arguments: { supplier: "Clifton Household Supplies", lines: [{ product: "DET-3", quantity: 1 }] } };
    await startOfAFreshEnoughMinute();
    const statuses = await Promise.all(Array.from({ length: UNITS_A_MINUTE }, async () => (await mcpClient(reader.accessToken).raw("tools/call", order)).status));
    expect(statuses.filter((status) => status !== 403)).toEqual([]);
    // Over the limit: turned away before the scope is looked at, and nothing more is written.
    expect((await mcpClient(reader.accessToken).raw("tools/call", order)).status).toBe(429);
    expect(await sql("select count(*)::int as n from audit_log where org_id = $1 and outcome = 'refused'", [admin.orgId])).toEqual([{ n: UNITS_A_MINUTE }]);
  }, 90_000);

  it(`counts a dashboard as ${UNITS_A_DASHBOARD} units, because it adds up as much as several calls`, async () => {
    const admin = await userWithSampleData("Call Limit Weights");
    const client = mcpClient(admin.accessToken);
    const dashboards = UNITS_A_MINUTE / UNITS_A_DASHBOARD;
    await startOfAFreshEnoughMinute();
    const statuses = await Promise.all(
      Array.from({ length: dashboards }, async () => (await client.raw("tools/call", { name: "show_dashboard", arguments: { panels: [{ show: "stock_totals" }] } })).status),
    );
    expect(statuses.filter((status) => status !== 200)).toEqual([]);
    // The dashboards used up the minute: the very next call, of any kind, waits.
    expect((await client.raw("tools/list", {})).status).toBe(429);
  }, 90_000);
});

describe("the binding the limit is counted by", () => {
  it(`is given ${UNITS_A_MINUTE} units a minute in wrangler.jsonc, the number SECURITY.md promises`, () => {
    // The binding's own settings decide the limit, not a number in the code: the tests above would pass with any limit
    // the code named, so this one reads the configuration that Cloudflare is given.
    const block = /"ratelimits"\s*:\s*\[([\s\S]*?)\]/.exec(wranglerConfig)?.[1] ?? "";
    expect(block).toMatch(/"name"\s*:\s*"MCP_CALLS"/);
    expect(block).toMatch(new RegExp(`"limit"\\s*:\\s*${UNITS_A_MINUTE}\\b`));
    expect(block).toMatch(/"period"\s*:\s*60\b/);
  });
});
