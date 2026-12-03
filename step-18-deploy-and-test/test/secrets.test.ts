// Secrets (step 16, SECURITY.md R9): no secret in a log line, a tool's answer
// or the code.
//
// The test runs the kinds of call that log the most, with every log line
// caught: signing up, tools that read and write, a refused token, a tool
// refusal, a failure on the server's side, a confirmation, and a webhook
// subscription. Then it looks for every secret it knows of, in all of them.

import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { userWithSampleData } from "./companies";
import { mcpClient, textOf } from "./mcp";
import { breakNextStatement } from "./sales-db";
import { hookUrl, newSecret, withFakeInternet } from "./webhook-endpoint";

describe("secrets", () => {
  it("never appear in a log line or in an answer: not the two keys, a token, a password, a database address or a webhook secret", async () => {
    const written: string[] = [];
    const spies = (["log", "error", "warn", "info"] as const).map((level) => vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => void written.push(parts.map(String).join(" "))));
    const answers: string[] = [];
    const webhookSecret = newSecret();
    let tokens: string[] = [];
    try {
      const admin = await userWithSampleData("Secrets Kept");
      tokens = [admin.accessToken, admin.refreshToken, admin.idToken].filter((token) => token !== "");
      const client = mcpClient(admin.accessToken);
      const keep = async (reply: Promise<unknown>) => void answers.push(JSON.stringify(await reply));

      await keep(client.callTool("list_orders", {}));
      await keep(client.callTool("create_order", { customer: "Lahore Traders", items: [{ product: "Cooking Oil 5L", quantity: 1 }], note: "deliver before Eid" }));
      await keep(client.callTool("get_order", { order_no: "SO-0" }));
      // A refusal, and a failure on the server's side, with the database's own words in it.
      await keep(client.callTool("create_order", { customer: "Nobody Such", items: [{ product: "Cooking Oil 5L", quantity: 1 }] }));
      breakNextStatement(/^select/, Object.assign(new Error(`connection to ${env.TEST_DATABASE_URL} failed`), { code: "08006" }));
      await keep(client.callTool("list_orders", {}));
      // A confirmation, both ways.
      await keep(mcpClient(admin.accessToken, { confirm: "ask" }).callTool("update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 1 }));
      await keep(client.callTool("update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 2 }));
      // A token that is not right, and one that was changed.
      await keep((await mcpClient("not-a-token").raw("tools/list", {})).text());
      await keep((await mcpClient(`${admin.accessToken.slice(0, -2)}xx`).raw("tools/list", {})).text());
      // A webhook subscription, with its secret.
      await withFakeInternet(async () => {
        await keep(mcpClient(admin.accessToken, { events: true }).send("events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: hookUrl(), secret: webhookSecret } }));
      });
    } finally {
      for (const spy of spies) spy.mockRestore();
    }

    const secrets: [string, string][] = [
      ["BETTER_AUTH_SECRET", env.BETTER_AUTH_SECRET],
      ["CONFIRMATION_SECRET", env.CONFIRMATION_SECRET],
      ["the test database's address", String(env.TEST_DATABASE_URL)],
      ["the webhook secret", webhookSecret],
      ["the password", "a long password for tests"],
      ...tokens.map((token, index): [string, string] => [`token ${index + 1}`, token]),
    ];
    // The log was really caught: a line for each tool call, and for the events method.
    expect(written.filter((line) => line.includes('"event":"tool_call"')).length).toBeGreaterThanOrEqual(7);
    expect(written.some((line) => line.includes('"event":"event_call"'))).toBe(true);
    const everything = { "the log": written.join("\n"), "the answers": answers.join("\n") };
    for (const [name, value] of secrets) {
      expect(value.length, name).toBeGreaterThan(10);
      for (const [where, text] of Object.entries(everything)) expect(text.includes(value), `${name} in ${where}`).toBe(false);
    }
    // The failure on the server's side was answered in fixed words, and logged by its kind and code only.
    expect(answers.join("\n")).not.toContain("connection to");
  });

  it("are not in the code: no file of the server holds a database address with a password, a private key or a key in plain text", () => {
    const sources = import.meta.glob<string>("../src/**/*.ts", { query: "?raw", import: "default", eager: true });
    for (const [path, text] of Object.entries(sources)) {
      expect(text, path).not.toMatch(/postgres(ql)?:\/\/[^\s"'`]*:[^\s"'`@]+@/);
      expect(text, path).not.toMatch(/-----BEGIN [A-Z ]*PRIVATE KEY-----/);
      expect(text, path).not.toMatch(/whsec_[A-Za-z0-9+/]{32,}/);
      expect(text, path).not.toMatch(/(BETTER_AUTH_SECRET|CONFIRMATION_SECRET)\s*[:=]\s*["'`][^"'`]{8,}/);
    }
  });
});

it("is told by the tests' own setup which words never to print", () => {
  // The two keys of the tests are made up, and never used anywhere else: so a test that finds one in a log line found
  // a real leak, not a coincidence.
  expect(env.BETTER_AUTH_SECRET).toContain("for-tests-only");
  expect(env.CONFIRMATION_SECRET).toContain("for-tests-only");
  expect(textOf).toBeTypeOf("function");
});
