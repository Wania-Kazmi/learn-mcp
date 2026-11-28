import { McpServer } from "@modelcontextprotocol/server";
import { registerNotePrompts } from "./prompts";
import { registerNoteResources } from "./resources";
import { registerNoteTools } from "./tools";

/**
 * Builds a brand-new MCP server.
 *
 * The handler in index.ts calls this factory for every request, so each
 * request gets its own server and nothing from one request can reach another.
 * The notes themselves live in Workers KV (see notes.ts), never in memory.
 *
 * `notesChanged` is how a tool reports that a note was saved or deleted. It is
 * passed in because the notifier belongs to the handler, not to this server.
 */
export function createServer(notesChanged: () => void): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-03",
    version: "0.1.0",
  });

  registerNoteTools(server, notesChanged); // chosen by the model
  registerNoteResources(server); // chosen by the app or the user
  registerNotePrompts(server); // chosen by the user

  return server;
}
