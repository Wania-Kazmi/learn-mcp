// The screens, as the server hands them out.
//
// HOW A TOOL GETS A SCREEN (the standard MCP Apps way).
//
//   1. The page of a screen is registered as a RESOURCE whose address starts
//      with ui://. Its type, "text/html;profile=mcp-app", tells a chat app
//      that this is a page to show in a frame, not text to read.
//   2. A TOOL says which screen goes with it, in _meta.ui.resourceUri (see
//      stock-tools.ts). The tool still returns its result as before.
//   3. The chat app calls the tool, reads the resource, shows the page in a
//      locked-down frame, and hands the tool's result to the page.
//
// A chat app that shows no screens ignores step 2 and shows the tool's text.
// So every tool here still answers in words: a screen is added on top of a
// text answer, never put in its place.
//
// THE PAGE HOLDS NO DATA. It is the same text for every company and every
// person: a script, some styles, and the name of the screen. A company's data
// reaches a screen only as the result of that company's own tool call. So
// there is nothing in a page that could belong to somebody else.
//
// The page is built from widgets/ by "npm run build:widgets".

import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import { type McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { SCREEN_MARKER, WIDGET_BUILD, WIDGET_PAGE } from "../dist/widgets.generated";
import { SCREENS, type ScreenName } from "./widget-contract";

/**
 * The address of a screen. The build's own short name is part of it, so that
 * a chat app which remembers a screen by its address fetches the new page
 * after every change to it.
 */
export const screenUri = (screen: ScreenName): string => `ui://stockroom/${WIDGET_BUILD}/${screen}.html`;

/** What a chat app is told about each screen when it lists them. */
const ABOUT: Record<ScreenName, { name: string; description: string }> = {
  "stock-table": {
    name: "Stock table",
    description: "The company's products with what is on hand and on order of each, what is low and what the stock is worth, with a button for the next page. It is the screen of list_stock.",
  },
  "reorder-form": {
    name: "Reorder form",
    description: "A supplier's products with what it is time to reorder, the quantities to adjust, what the order comes to and whether it would wait for a manager, and a button that records it as a purchase order. It is the screen of open_reorder_form.",
  },
  "purchase-order": {
    name: "Purchase order",
    description: "One purchase order: its lines with what was ordered and what has arrived, what it is worth, who asked for it, who approved or cancelled it, and its deliveries. It is the screen of get_purchase_order.",
  },
  dashboard: {
    name: "Dashboard",
    description: "One to four panels the model chose and the server filled with the company's own figures: KPI cards with the change against the period before, charts and tables. It is the screen of show_dashboard.",
  },
  "my-plan": {
    name: "Your plan",
    description: "The company's plan, this month's units used and left, when they start again, and what the plan includes; for a manager, a button that opens Stripe's page outside the chat. It is the screen of get_my_plan.",
  },
};

/** The page of one screen: the built page, with the screen's name written in. */
export function pageOf(screen: ScreenName): string {
  return WIDGET_PAGE.replace(SCREEN_MARKER, screen);
}

/**
 * How the chat app should show the page. The page loads nothing from outside
 * and asks for no camera, microphone or location, so it declares no "csp" and
 * no "permissions": the frame's own rule, block everything, is the right one.
 */
const HOW_TO_SHOW = { ui: { prefersBorder: true } };

/** The short name of a build, as it stands in a screen's address: ten characters of a hash. */
const A_BUILD = /^[0-9a-f]{10}$/;

/**
 * Registers the screens on a server. They need no tenant: a page is the
 * same for everybody.
 *
 * AN ADDRESS FROM AN EARLIER BUILD STILL WORKS. A chat app remembers the
 * list of tools for a while, and with it the address of each tool's screen.
 * A message higher up in a conversation keeps the address it was made with.
 * After a deploy both still ask for the address of the build before. If the
 * server refused it, every screen would be blank until the chat app looked
 * the tools up again. So the same address with any other build's short name
 * is answered with the page of today. That page reads a tool's result
 * against the contract before it draws anything, and shows the tool's words
 * when the two do not fit (see widgets/answers.ts).
 *
 * The page holds no data, so there is nothing to protect by refusing an old
 * address. The part that varies must still look like a build's name, and
 * anything else is "not found", as before.
 */
export function registerScreens(server: McpServer): void {
  for (const screen of SCREENS) {
    const uri = screenUri(screen);
    const pageAt = (address: string) => ({ contents: [{ uri: address, mimeType: RESOURCE_MIME_TYPE, text: pageOf(screen), _meta: HOW_TO_SHOW }] });

    registerAppResource(server, ABOUT[screen].name, uri, { description: ABOUT[screen].description, _meta: HOW_TO_SHOW }, async () => pageAt(uri));

    server.registerResource(
      `${ABOUT[screen].name}, at the address of an earlier build`,
      // "list: undefined": the earlier addresses are answered, not listed. The list holds today's screens.
      new ResourceTemplate(`ui://stockroom/{build}/${screen}.html`, { list: undefined }),
      { description: `${ABOUT[screen].description} This is the same page, for a chat app that still holds the address of an earlier build.`, mimeType: RESOURCE_MIME_TYPE, _meta: HOW_TO_SHOW },
      async (address, { build }) => {
        if (typeof build !== "string" || !A_BUILD.test(build)) throw new ResourceNotFoundError(address.toString());
        return pageAt(address.toString());
      },
    );
  }
}
