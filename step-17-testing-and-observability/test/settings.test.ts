// A company's own settings: who may read them, who may set them, and what
// may be set. That one company can never read or change another's settings
// is proved in tests/tenancy/cross-tenant.test.ts.

import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { tenantKey } from "../src/tenant";
import { type User, memberOf, userWithSampleData } from "./companies";
import { dataOf, mcpClient, textOf } from "./mcp";
import { sql, sqlAsServer } from "./sales-db";

type Settings = { currency: string; fiscalYearStartMonth: number; salesThreshold: number; monthlySalesTarget: number | null; updatedAt: string };
const GOOD = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50_000 };

let admin: User;

beforeAll(async () => {
  admin = await userWithSampleData("Settings Admin");
});

const get = async (user: { accessToken: string }) => mcpClient(user.accessToken).callTool("get_company_settings");
const set = (user: { accessToken: string }, values: Record<string, unknown>) => mcpClient(user.accessToken).callTool("update_company_settings", values);
const stored = (orgId: string) => sql("select currency, fiscal_year_start_month, sales_threshold::float8 as sales_threshold, updated_by from company_settings where org_id = $1", [orgId]);

describe("a company's settings", () => {
  it("says so when no admin has set them yet", async () => {
    const reply = await get(admin);

    expect(reply.result.isError).toBeFalsy();
    expect(dataOf<{ settings: Settings | null }>(reply).settings).toBeNull();
    expect(textOf(reply)).toContain("Your company has no settings yet");
    expect(await stored(admin.orgId)).toEqual([]);
  });

  it("lets an admin set them, and records who did", async () => {
    const reply = await set(admin, GOOD);

    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    const { settings } = dataOf<{ settings: Settings }>(reply);
    expect(settings).toMatchObject({ currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 50_000 });
    expect(settings.updatedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(textOf(reply)).toContain("Fiscal year starts in: July");
    expect(textOf(reply)).toContain("more than: 50,000");
    // The person comes from the token, never from the input.
    expect(await stored(admin.orgId)).toEqual([{ currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50_000, updated_by: admin.userId }]);

    expect(dataOf<{ settings: Settings }>(await get(admin)).settings).toEqual(settings);
  });

  it("keeps the monthly sales target when it is left out, removes it with null, and refuses one of 0 or less", async () => {
    const admin = await userWithSampleData("Settings Target");
    const base = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50_000 };
    expect(dataOf<{ settings: Settings }>(await set(admin, base)).settings.monthlySalesTarget).toBeNull();
    expect(dataOf<{ settings: Settings }>(await set(admin, { ...base, monthly_sales_target: 2_500_000.5 })).settings.monthlySalesTarget).toBe(2_500_000.5);
    // Changing the currency, with the target left out, keeps it.
    const kept = await set(admin, { ...base, currency: "USD" });
    expect(dataOf<{ settings: Settings }>(kept).settings).toMatchObject({ currency: "USD", monthlySalesTarget: 2_500_000.5 });
    expect(textOf(kept)).toContain("Monthly sales target: 2,500,000.5");
    expect(dataOf<{ settings: Settings }>(await set(admin, { ...base, monthly_sales_target: null })).settings.monthlySalesTarget).toBeNull();
    for (const bad of [0, -5, 1.234]) {
      const refused = await set(admin, { ...base, monthly_sales_target: bad });
      expect(refused.result.isError, String(bad)).toBe(true);
      expect(textOf(refused), String(bad)).toContain("monthly_sales_target must be a number above 0");
    }
  });

  it("replaces all three values at once, and doing it twice changes nothing more", async () => {
    const first = dataOf<{ settings: Settings }>(await set(admin, { currency: "USD", fiscal_year_start_month: 1, sales_threshold: 1234.5 })).settings;
    const second = dataOf<{ settings: Settings }>(await set(admin, { currency: "USD", fiscal_year_start_month: 1, sales_threshold: 1234.5 })).settings;

    expect({ ...second, updatedAt: "" }).toEqual({ currency: "USD", fiscalYearStartMonth: 1, salesThreshold: 1234.5, monthlySalesTarget: null, updatedAt: "" });
    expect({ ...first, updatedAt: "" }).toEqual({ ...second, updatedAt: "" });
    // One row for a company, however often it is set.
    expect(await stored(admin.orgId)).toHaveLength(1);
  });

  it("shows a member the settings, but does not let them change any", async () => {
    await set(admin, GOOD);
    const member = await memberOf(admin, "Settings Admin");

    expect(dataOf<{ settings: Settings }>(await get(member)).settings).toMatchObject({ currency: "PKR", salesThreshold: 50_000 });

    const reply = await set(member, { currency: "EUR", fiscal_year_start_month: 4, sales_threshold: 1 });
    expect(reply.result.isError).toBe(true);
    expect(textOf(reply)).toContain("Not allowed (403 Forbidden): only an admin of your company can change its settings");
    expect(reply.result.structuredContent).toBeUndefined();
    expect(await stored(admin.orgId)).toEqual([{ currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50_000, updated_by: admin.userId }]);
  });

  it("takes all three values, each of the right kind, and nothing else", async () => {
    await set(admin, GOOD);
    const bad: [values: Record<string, unknown>, says: string][] = [
      [{}, "currency must be one of"],
      [{ ...GOOD, currency: "pkr" }, "currency must be one of: PKR, USD, AED, SAR, GBP, EUR"],
      [{ ...GOOD, currency: "XYZ" }, "currency must be one of"],
      [{ ...GOOD, currency: 5 }, "currency must be one of"],
      [{ currency: "PKR", sales_threshold: 5 }, "fiscal_year_start_month must be a whole number from 1 (January) to 12 (December)"],
      [{ ...GOOD, fiscal_year_start_month: 0 }, "fiscal_year_start_month must be a whole number"],
      [{ ...GOOD, fiscal_year_start_month: 13 }, "fiscal_year_start_month must be a whole number"],
      [{ ...GOOD, fiscal_year_start_month: 7.5 }, "fiscal_year_start_month must be a whole number"],
      [{ ...GOOD, fiscal_year_start_month: "July" }, "fiscal_year_start_month must be a whole number"],
      [{ currency: "PKR", fiscal_year_start_month: 7 }, "sales_threshold must be a number from 0 to 1,000,000,000"],
      [{ ...GOOD, sales_threshold: -1 }, "sales_threshold must be a number from 0"],
      [{ ...GOOD, sales_threshold: 1_000_000_000.01 }, "sales_threshold must be a number from 0"],
      [{ ...GOOD, sales_threshold: 10.001 }, "at most two decimals"],
      [{ ...GOOD, sales_threshold: "50000" }, "sales_threshold must be a number from 0"],
      [{ ...GOOD, sales_threshold: Number.NaN }, "sales_threshold must be a number from 0"],
      [{ ...GOOD, updated_by: "somebody-else" }, "does not take: updated_by"],
      [{ ...GOOD, org_id: "another-company" }, "does not take: org_id"],
    ];

    for (const [values, says] of bad) {
      const reply = await set(admin, values);
      expect(reply.result.isError, JSON.stringify(values)).toBe(true);
      expect(textOf(reply), JSON.stringify(values)).toContain(says);
    }
    // Nothing was changed by any of them.
    expect(await stored(admin.orgId)).toEqual([{ currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50_000, updated_by: admin.userId }]);
  });

  it("accepts the edges: zero, the highest amount, two decimals, every month and every currency", async () => {
    for (const [values, threshold] of [
      [{ ...GOOD, sales_threshold: 0 }, 0],
      [{ ...GOOD, sales_threshold: 1_000_000_000 }, 1_000_000_000],
      [{ ...GOOD, sales_threshold: 0.01 }, 0.01],
      // 0.1 + 0.2 is 0.30000000000000004 in a computer. It is still thirty paisa.
      [{ ...GOOD, sales_threshold: 0.1 + 0.2 }, 0.3],
      [{ ...GOOD, sales_threshold: 19.99, fiscal_year_start_month: 12, currency: "EUR" }, 19.99],
      [{ ...GOOD, sales_threshold: 5, fiscal_year_start_month: 1, currency: "AED" }, 5],
    ] as const) {
      const reply = await set(admin, values);
      expect(reply.result.isError, textOf(reply)).toBeFalsy();
      expect(dataOf<{ settings: Settings }>(reply).settings.salesThreshold).toBe(threshold);
      expect(Number((await stored(admin.orgId))[0]?.sales_threshold)).toBe(threshold);
    }
  });

  it("decides a large sale on the database's row, not on the remembered copy", async () => {
    await set(admin, { ...GOOD, sales_threshold: 1_000_000 });
    await get(admin); // leaves a copy in KV
    // The copy is made to lie: it says every order is a large sale.
    await env.TENANT_KV.put(tenantKey(admin, "settings"), JSON.stringify({ currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 0, updatedAt: "2026-01-01T00:00:00Z" }));

    const order = dataOf<{ order: { total: number; largeSale: boolean; salesThreshold: number } }>(
      await mcpClient(admin.accessToken).callTool("create_order", { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 1 }] }),
    ).order;

    expect(order).toMatchObject({ total: 3150, largeSale: false, salesThreshold: 1_000_000 });
    await env.TENANT_KV.delete(tenantKey(admin, "settings"));
  });

  it("says when an order is a large sale, and only then", async () => {
    await set(admin, { ...GOOD, sales_threshold: 3150 });
    const order = async (quantity: number) => mcpClient(admin.accessToken).callTool("create_order", { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity }] });

    // Exactly the threshold is not more than the threshold.
    const exactly = await order(1);
    expect(dataOf<{ order: { largeSale: boolean } }>(exactly).order.largeSale).toBe(false);
    expect(textOf(exactly)).not.toContain("large sale");

    const over = await order(2);
    expect(dataOf<{ order: { largeSale: boolean } }>(over).order.largeSale).toBe(true);
    expect(textOf(over)).toContain("This is a large sale for your company: it is over the threshold of 3,150 in its settings.");
  });

  it("is a table the server's user may read and write for its own company, and never delete from", async () => {
    await set(admin, GOOD);
    await expect(sqlAsServer(admin.orgId, "delete from company_settings where org_id = $1", [admin.orgId])).rejects.toThrow(/permission denied/);
    await expect(sqlAsServer(admin.orgId, "truncate company_settings")).rejects.toThrow(/permission denied/);
    // The database itself refuses what the tool's checks refuse.
    await expect(sqlAsServer(admin.orgId, "update company_settings set fiscal_year_start_month = 13 where org_id = $1", [admin.orgId])).rejects.toThrow(/check constraint/);
    await expect(sqlAsServer(admin.orgId, "update company_settings set sales_threshold = -1 where org_id = $1", [admin.orgId])).rejects.toThrow(/check constraint/);
    await expect(sqlAsServer(admin.orgId, "update company_settings set currency = 'rupees' where org_id = $1", [admin.orgId])).rejects.toThrow(/check constraint/);
  });
});
