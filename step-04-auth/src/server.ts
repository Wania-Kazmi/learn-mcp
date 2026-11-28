import { McpServer } from "@modelcontextprotocol/server";
import type { Caller } from "./caller";
import { registerCompanyTools } from "./members";
import { registerNotePrompts } from "./prompts";
import { registerNoteResources } from "./resources";
import { registerNoteTools } from "./tools";

/**
 * Builds a brand-new MCP server for one caller.
 *
 * The handler in index.ts calls this factory for every request, so each
 * request gets its own server and nothing from one request can reach another.
 * The caller was verified before this runs, and every tool and resource below
 * works for that caller only. The notes themselves live in Workers KV (see
 * notes.ts), never in memory.
 */
export function createServer(caller: Caller): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "0.1.0",
  });

  registerNoteTools(server, caller); // chosen by the model
  registerCompanyTools(server, caller); // chosen by the model, for admins only
  registerNoteResources(server, caller); // chosen by the app or the user
  registerNotePrompts(server); // chosen by the user

  return server;
}
