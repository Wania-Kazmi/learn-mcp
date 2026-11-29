import { McpServer } from "@modelcontextprotocol/server";
import type { Caller } from "./caller";
import { registerCompanyTools } from "./members";
import { registerOrderTools } from "./order-tools";
import { registerSalesTools } from "./sales-tools";

/**
 * Builds a brand-new MCP server for one caller.
 *
 * The handler in index.ts calls this factory for every request, so each
 * request gets its own server and nothing from one request can reach another.
 * The caller was verified before this runs, and every tool below works for
 * that caller only. The sales data lives in Neon, reached through Hyperdrive
 * one transaction at a time (see for-tenant.ts), and the sign-in data in D1
 * (see auth.ts). Nothing is kept in memory.
 */
export function createServer(caller: Caller): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-06",
    version: "0.1.0",
  });

  registerSalesTools(server, caller); // explain the database, answer fixed questions
  registerOrderTools(server, caller); // page through orders, add up sales, record an order
  registerCompanyTools(server, caller); // for admins only

  return server;
}
