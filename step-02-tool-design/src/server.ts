import { McpServer } from "@modelcontextprotocol/server";
import { registerNoteTools } from "./tools";

/**
 * Builds a brand-new MCP server.
 *
 * The handler in index.ts calls this factory for every request, so each
 * request gets its own server and nothing from one request can reach another.
 * The notes themselves live in Workers KV (see notes.ts), never in memory.
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-02",
    version: "0.1.0",
  });

  registerNoteTools(server);

  return server;
}
