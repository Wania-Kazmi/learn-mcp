// A company's own settings: who may read them, who may set them, and what
// may be set. That one company can never read or change another's settings
// is proved in tests/tenancy/cross-tenant.test.ts.

import { beforeAll, describe, expect, it } from "vitest";
import { changedPurchaseOrderSchema } from "../src/widget-contract";
import { type User, memberOf, userWithSampleData } from "./companies";
import { type Connection, newUser } from "./connect";
import { dataOf, mcpClient, textOf } from "./mcp";
import { sql, sqlAsServer } from "./sales-db";

type Settings = { currency: string; approvalThreshold: number | null; updatedAt: string };
const GOOD = { currency: "PKR", approval_threshold: 50_000 };

let manager: User;
let staff: Connection;

beforeAll(async () => {
  // A new company: no stock, and no settings yet.
  manager = await newUser("Settings Manager");
  staff = await memberOf(manager, "Settings Manager");
});

const get = async (user: { accessToken: string }) => mcpClient(user.accessToken).callTool("get_company_settings");
const set = (user: { accessToken: string }, values: Record<string, unknown>) => mcpClient(user.accessToken).callTool("update_company_settings", values);
const stored = (orgId: string) => sql("select currency, approval_threshold::float8 as approval_threshold, updated_by from company_settings where org_id = $1", [orgId]);

describe("a company's settings", () => {
  it("says so when no manager has set them yet, and what that means for its orders", async () => {
    const reply = await get(staff);
    expect(reply.result.isError).toBeFalsy();
    expect(reply.result.structuredContent).toEqual({ settings: null });
    expect(textOf(reply)).toBe("Your company has no settings yet, so every purchase order waits for a manager's approval. A manager of your company can set them with update_company_settings.");
  });

  it("asks the manager before a company's first settings set an approval limit, then sets them and records who did", async () => {
    // Until a limit is set, every order waits for a manager. A limit lets smaller orders through without one, so
    // the first one is a manager's own yes too, not something a model can set in passing.
    const first = await mcpClient(manager.accessToken, { elicitation: true, confirm: "ask" }).callTool("update_company_settings", GOOD);
    expect(first.result.resultType).toBe("input_required");
    expect(first.result.inputRequests?.confirm?.params.message).toBe(
      "This sets your company's first settings, for everybody in it: the currency from none to PKR; the amount from which a purchase order waits for a manager from none (every order waits for a manager) to 50,000. From then on, a purchase order worth 50,000 or more waits for a manager's approval; one worth less is approved at once, without anybody being asked. To go ahead, type the word change: change",
    );
    expect(await stored(manager.orgId)).toEqual([]);

    // The test client says yes for the manager.
    const reply = await set(manager, GOOD);

    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    expect(dataOf<{ settings: Settings }>(reply).settings).toMatchObject({ currency: "PKR", approvalThreshold: 50_000 });
    // With a limit, the settings also say what is counted against it.
    expect(textOf(reply)).toContain(
      "- Approval: a purchase order worth 50,000 or more waits for a manager's approval; one worth less is approved at once. One person's orders to one supplier count together against the limit when they are dated the same day or were recorded on the same day\n",
    );
    expect(await stored(manager.orgId)).toEqual([{ currency: "PKR", approval_threshold: 50_000, updated_by: manager.userId }]);
  });

  it("takes first settings that set no limit without asking: every order still waits for a manager", async () => {
    const other = await newUser("Settings No Limit");
    const reply = await mcpClient(other.accessToken, { elicitation: true, confirm: "ask" }).callTool("update_company_settings", { currency: "PKR", approval_threshold: null });
    expect(reply.result.resultType).not.toBe("input_required");
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
    expect(await stored(other.orgId)).toEqual([{ currency: "PKR", approval_threshold: null, updated_by: other.userId }]);
  });

  it("asks the manager first before it changes settings that are there, and says what changes", async () => {
    const first = await mcpClient(manager.accessToken, { elicitation: true, confirm: "ask" }).callTool("update_company_settings", { currency: "USD", approval_threshold: null });
    expect(first.result.resultType).toBe("input_required");
    expect(first.result.inputRequests?.confirm?.params.message).toBe(
      "This changes your company's settings, for everybody in it: the currency from PKR to USD; the amount from which a purchase order waits for a manager from 50,000 to none (every order waits for a manager). To go ahead, type the word change: change",
    );
    expect(await stored(manager.orgId)).toMatchObject([{ currency: "PKR", approval_threshold: 50_000 }]);

    const done = await set(manager, { currency: "USD", approval_threshold: null });
    expect(dataOf<{ settings: Settings }>(done).settings).toMatchObject({ currency: "USD", approvalThreshold: null });
    expect(textOf(done)).toContain("- Approval: every purchase order waits for a manager's approval (no limit is set)\n");
    // With no limit there is nothing to count against.
    expect(textOf(done)).not.toContain("count together");
    // The same values again change nothing, and ask nobody.
    const again = await mcpClient(manager.accessToken, { elicitation: true, confirm: "ask" }).callTool("update_company_settings", { currency: "USD", approval_threshold: null });
    expect(again.result.resultType).not.toBe("input_required");
    expect(again.result.isError).toBeFalsy();
    await set(manager, GOOD);
  });

  it("shows the staff the settings, but does not let them change any", async () => {
    expect(dataOf<{ settings: Settings }>(await get(staff)).settings).toMatchObject({ currency: "PKR", approvalThreshold: 50_000 });
    const refused = await set(staff, { currency: "USD", approval_threshold: 1 });
    expect(refused.result.isError).toBe(true);
    expect(textOf(refused)).toBe(
      "Not allowed (403 Forbidden): only a manager of your company can change its settings, and you are one of its staff. Calling this tool again will give the same answer. A manager of your company can do it, or can make you a manager.",
    );
    expect(await stored(manager.orgId)).toMatchObject([{ currency: "PKR", approval_threshold: 50_000 }]);
  });

  it("takes a currency and a limit of the right kind, and nothing else", async () => {
    const bad: [Record<string, unknown>, string][] = [
      [{ ...GOOD, currency: "rupees" }, "currency must be one of: PKR, USD, AED, SAR, GBP, EUR."],
      [{ ...GOOD, approval_threshold: 0 }, "approval_threshold must be a number above 0"],
      [{ ...GOOD, approval_threshold: -5 }, "approval_threshold must be a number above 0"],
      [{ ...GOOD, approval_threshold: 10.005 }, "with at most two decimals"],
      [{ ...GOOD, approval_threshold: 2_000_000_000 }, "up to 1,000,000,000"],
      [{ ...GOOD, approval_threshold: "a lot" }, "approval_threshold must be a number"],
      [{ currency: "PKR" }, "approval_threshold must be a number"],
      [{ ...GOOD, org_id: "somebody-else" }, "update_company_settings does not take: org_id."],
      [{ ...GOOD, sales_threshold: 5 }, "update_company_settings does not take: sales_threshold."],
    ];
    for (const [values, words] of bad) {
      const reply = await set(manager, values);
      expect(reply.result.isError, JSON.stringify(values)).toBe(true);
      expect(textOf(reply), JSON.stringify(values)).toContain(words);
    }
    expect(await stored(manager.orgId)).toMatchObject([{ currency: "PKR", approval_threshold: 50_000 }]);
    // The edges are fine: two decimals, the highest amount, every currency.
    for (const values of [{ currency: "AED", approval_threshold: 0.01 }, { currency: "EUR", approval_threshold: 1_000_000_000 }, { currency: "GBP", approval_threshold: 99.99 }]) {
      expect((await set(manager, values)).result.isError, JSON.stringify(values)).toBeFalsy();
    }
  });

  it("decides on the settings as they are now: a new limit counts from the very next order", async () => {
    const shop = await userWithSampleData("Settings Shop");
    // Each order goes to another supplier: one person's orders to one supplier on one day count together, and this
    // test is about the limit alone.
    const order = async (supplier: string, product: string) =>
      changedPurchaseOrderSchema.parse((await mcpClient(shop.accessToken).callTool("create_purchase_order", { supplier, lines: [{ product, quantity: 10 }] })).result.structuredContent).order;

    // 10 bags at 1,150 are worth 11,500: under the sample's limit of 100,000.
    expect(await order("Clifton Household Supplies", "DET-3")).toMatchObject({ worth: 11_500, status: "ordered", approval: { kind: "under_limit", limit: 100_000 } });
    // Nothing is remembered between two calls: the limit is read in the order's own transaction.
    // 10 tins at 1,400 are worth 14,000: exactly the new limit, so the order waits.
    await set(shop, { currency: "PKR", approval_threshold: 14_000 });
    expect(await order("Indus Oil Traders", "GHEE-2-5")).toMatchObject({ worth: 14_000, status: "waiting", approval: null });
    // 10 packs at 355 are worth 3,550: one hundredth under the limit after that, so the order goes through.
    await set(shop, { currency: "PKR", approval_threshold: 3_550.01 });
    expect(await order("Khyber Spice House", "TURM-400")).toMatchObject({ worth: 3_550, status: "ordered", approval: { kind: "under_limit", limit: 3_550.01 } });
  });

  it("is a table the server's user may read and write for its own company, and never delete from", async () => {
    await set(manager, GOOD);
    await expect(sqlAsServer(manager.orgId, "delete from company_settings where org_id = $1", [manager.orgId])).rejects.toThrow(/permission denied/);
    await expect(sqlAsServer(manager.orgId, "truncate company_settings")).rejects.toThrow(/permission denied/);
    // The database itself refuses what the tool's checks refuse.
    await expect(sqlAsServer(manager.orgId, "update company_settings set approval_threshold = 0 where org_id = $1", [manager.orgId])).rejects.toThrow(/check constraint/);
    await expect(sqlAsServer(manager.orgId, "update company_settings set currency = 'rupees' where org_id = $1", [manager.orgId])).rejects.toThrow(/check constraint/);
  });
});
