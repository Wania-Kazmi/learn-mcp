// The cross-client test plan (CLIENT-TEST-PLAN.md, step 18) covers every tool
// and every screen of the server, so a new tool cannot be left out of it.

import { describe, expect, it } from "vitest";
import plan from "../CLIENT-TEST-PLAN.md?raw";
import { screenOf } from "../scripts/tool-selection";
import { userWithSampleData } from "./companies";
import { mcpClient } from "./mcp";

describe("the cross-client test plan", () => {
  it("names every tool and every screen of the server, for claude.ai, Claude Desktop and ChatGPT", async () => {
    const admin = await userWithSampleData("Client Test Plan");
    const tools = await mcpClient(admin.accessToken).listTools();
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) expect(plan, tool.name).toContain(`\`${tool.name}\``);
    const screens = new Set(tools.map((tool) => screenOf(tool._meta?.ui?.resourceUri)).filter((screen) => screen !== null));
    expect(screens.size).toBe(4);
    for (const screen of screens) expect(plan, String(screen)).toContain(`**${screen}**`);
    expect(plan).toMatch(/\| # \| Do \| Expected \| claude\.ai \| Desktop \| ChatGPT \|/);
  });
});
