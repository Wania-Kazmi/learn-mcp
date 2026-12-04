// The screens, as the server hands them out (src/widgets.ts): which tool
// shows which screen, what a chat app is told about each page, and what a
// page holds. How each screen draws its data is in widgets/*.test.tsx.

import { describe, expect, it } from "vitest";
import { SCREENS } from "../src/widget-contract";
import { pageOf, screenUri } from "../src/widgets";
import { userWithSampleData } from "./companies";
import { mcpClient } from "./mcp";

type Listed = { uri: string; name: string; description?: string; mimeType?: string; _meta?: { ui?: Record<string, unknown> } };
type Read = { contents: { uri: string; mimeType?: string; text?: string; _meta?: { ui?: Record<string, unknown> } }[] };

/** The tool each screen belongs to. */
const TOOL_OF = {
  "stock-table": "list_stock",
  "reorder-form": "open_reorder_form",
  "purchase-order": "get_purchase_order",
  dashboard: "show_dashboard",
  "my-plan": "get_my_plan",
} as const;

const client = async () => mcpClient((await userWithSampleData("Screens Reader")).accessToken);

describe("which tool shows which screen", () => {
  it("names a screen on exactly five tools, each a tool that only reads, and no screen on any other", async () => {
    const tools = await (await client()).listTools();
    const withAScreen = tools.filter((tool) => tool._meta?.ui?.resourceUri !== undefined);
    expect(Object.fromEntries(withAScreen.map((tool) => [tool.name, tool._meta?.ui?.resourceUri]))).toEqual(Object.fromEntries(SCREENS.map((screen) => [TOOL_OF[screen], screenUri(screen)])));
    // A screen is opened by looking. No tool that changes something opens one: a change is always the tool call a person can see.
    for (const tool of withAScreen) expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
    expect(Object.keys(TOOL_OF).sort()).toEqual([...SCREENS].sort());
  });

  it("says in each of those tools' descriptions that a screen appears, so the model knows the user can see it", async () => {
    const tools = await (await client()).listTools();
    const about = (name: string) => tools.find((tool) => tool.name === name)?.description ?? "";
    expect(about("list_stock")).toContain("In an app that shows screens they appear as a table on screen");
    expect(about("open_reorder_form")).toContain("In an app that shows screens it appears as a form");
    expect(about("get_purchase_order")).toContain("on a card in an app that shows screens");
    expect(about("show_dashboard")).toMatch(/screen|dashboard/i);
    expect(about("get_my_plan")).toContain("on a small screen");
  });

  it("still answers in words and in data from each of them: a screen is added to an answer, never put in its place", async () => {
    const stockroom = await client();
    for (const [tool, args] of [
      ["list_stock", {}],
      ["open_reorder_form", {}],
      ["get_purchase_order", { po_number: "PO-1001" }],
      ["show_dashboard", { panels: [{ show: "stock_totals" }] }],
      ["get_my_plan", {}],
    ] as const) {
      const reply = await stockroom.callTool(tool, args);
      expect(reply.result.isError, tool).toBeFalsy();
      expect((reply.result.content?.[0] as { text?: string } | undefined)?.text?.length ?? 0, tool).toBeGreaterThan(20);
      expect(reply.result.structuredContent, tool).toBeDefined();
    }
  });
});

describe("the page of a screen", () => {
  it("is listed for each screen as a page to show in a frame, at an address with the build's own short name in it", async () => {
    const { resources } = await (await client()).ask<{ resources: Listed[] }>("resources/list");
    const screens = resources.filter((resource) => resource.uri.startsWith("ui://"));
    expect(screens.map((screen) => screen.uri)).toEqual(SCREENS.map(screenUri));
    expect(screens.map((screen) => screen.name)).toEqual(["Stock table", "Reorder form", "Purchase order", "Dashboard", "Your plan"]);
    for (const screen of screens) {
      expect(screen.uri).toMatch(/^ui:\/\/stockroom\/[0-9a-f]{10}\/[a-z-]+\.html$/);
      expect(screen.mimeType).toBe("text/html;profile=mcp-app");
      expect(screen.description, screen.uri).toMatch(/It is the screen of [a-z_]+\./);
      // The frame's own rule, block everything, is the right one: the page asks for nothing more.
      expect(screen._meta?.ui).toEqual({ prefersBorder: true });
    }
  });

  it("is one self-contained page that loads nothing from outside, and says which screen it is", async () => {
    const stockroom = await client();
    for (const screen of SCREENS) {
      const read = await stockroom.ask<Read>("resources/read", { uri: screenUri(screen) });
      const page = read.contents[0]?.text ?? "";
      expect(read.contents[0]?.mimeType, screen).toBe("text/html;profile=mcp-app");
      expect(read.contents[0]?._meta?.ui, screen).toEqual({ prefersBorder: true });
      expect(page, screen).toBe(pageOf(screen));
      expect(page, screen).toContain(`data-screen="${screen}"`);
      // Nothing is fetched. Everything before the page's one script (the head, the styles and the empty root) names
      // no script, style sheet, image, font or frame, and no address at all. The script itself is written into the
      // page: its tag names no file.
      const opening = '<script type="module">';
      const at = page.indexOf(opening);
      expect(at, screen).toBeGreaterThan(0);
      expect(page.slice(0, at), screen).not.toMatch(/<script|<link|<img|<iframe|<object|<embed|@import|url\(|https?:\/\//i);
      expect(page.match(/<script\b[^>]*>/g)?.[0], screen).toBe(opening);
      expect(page.length, screen).toBeGreaterThan(100_000);
    }
    // The five pages are the same bundle, and differ only in the name of the screen.
    const [first, ...others] = SCREENS.map((screen) => pageOf(screen).replace(`data-screen="${screen}"`, 'data-screen=""'));
    for (const other of others) expect(other).toBe(first);
  });

  it("is still answered at the address of an earlier build, with today's page, and not at an address that is no build's", async () => {
    const stockroom = await client();
    for (const screen of SCREENS) {
      const earlier = await stockroom.ask<Read>("resources/read", { uri: `ui://stockroom/0123456789/${screen}.html` });
      expect(earlier.contents[0]?.text, screen).toBe(pageOf(screen));
      expect(earlier.contents[0]?.uri, screen).toBe(`ui://stockroom/0123456789/${screen}.html`);
    }
    for (const uri of ["ui://stockroom/not-a-build/stock-table.html", "ui://stockroom/0123456789/no-such-screen.html", "ui://stockroom/0123456789abc/stock-table.html", "ui://elsewhere/0123456789/stock-table.html"]) {
      expect((await stockroom.send("resources/read", { uri })).error, uri).toBeDefined();
    }
  });
});
