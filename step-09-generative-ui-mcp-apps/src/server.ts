import { EXTENSION_ID } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import type { TenantContext } from "./tenant";
import { registerCompanyTools } from "./company-tools";
import { registerMemberTools } from "./members";
import { registerSearchTools } from "./search-tools";
import { registerOrderTools } from "./order-tools";
import { registerSalesTools } from "./sales-tools";
import { registerSettingsTools } from "./settings-tools";
import { registerScreens } from "./widgets";

/**
 * Builds a brand-new MCP server for one tenant.
 *
 * The handler in index.ts calls this factory for every request, so each
 * request gets its own server and nothing from one request can reach another.
 * The caller was verified before this runs, and every tool below works for
 * that caller only. The sales data lives in Neon, reached through Hyperdrive
 * one transaction at a time (see for-tenant.ts), and the sign-in data in D1
 * (see auth.ts). Nothing is kept in memory.
 */
export function createServer(tenant: TenantContext): McpServer {
  const server = new McpServer(
    {
      name: "learn-mcp-step-09",
      version: "0.1.0",
    },
    {
      // MCP Apps is an extension to MCP: screens that a chat app shows in the
      // conversation. A chat app only uses an extension when both sides say
      // they support it, and this is where the server says so.
      capabilities: { extensions: { [EXTENSION_ID]: {} } },
    },
  );

  registerSalesTools(server, tenant); // explain the database, answer fixed questions
  registerOrderTools(server, tenant); // page through orders, add up sales, record an order
  registerCompanyTools(server, tenant); // which companies the person belongs to
  registerSettingsTools(server, tenant); // the company's own settings
  registerMemberTools(server, tenant); // for admins only: list, invite and remove members
  registerSearchTools(server, tenant); // policies and products, found by meaning
  registerScreens(server); // the pages of the three screens, the same for everybody

  return server;
}
