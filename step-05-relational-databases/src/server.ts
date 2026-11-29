import { McpServer } from "@modelcontextprotocol/server";
import type { Caller } from "./caller";
import { registerCompanyTools } from "./members";
import { registerSalesTools } from "./sales-tools";

/**
 * Builds a brand-new MCP server for one caller.
 *
 * The handler in index.ts calls this factory for every request, so each
 * request gets its own server and nothing from one request can reach another.
 * The caller was verified before this runs, and every tool below works for
 * that caller only. The sales data lives in Neon (see db.ts) and the sign-in
 * data in D1 (see auth.ts), never in memory.
 */
export function createServer(caller: Caller): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "0.1.0",
  });

  registerSalesTools(server, caller); // the sales database, read-only
  registerCompanyTools(server, caller); // for admins only

  return server;
}
