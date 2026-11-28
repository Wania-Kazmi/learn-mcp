// A small MCP client for the tests. It talks to a server the way Claude or
// ChatGPT would, with one HTTP POST per request.

import { exports } from "cloudflare:workers";

const PROTOCOL_VERSION = "2026-07-28";

/** The parts of a tools/call reply that the tests read. */
export type ToolReply = {
  id: number;
  result: {
    content: { type: string; text: string }[];
    structuredContent?: unknown;
    isError?: boolean;
  };
};

/** One tool as tools/list describes it. This is everything the model knows about it. */
export type ToolInfo = {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  annotations?: Record<string, boolean>;
};

/** Anything that answers an HTTP request: this Worker, or a server built inside a test. */
type Fetcher = (request: Request) => Promise<Response>;

// exports.default is this Worker's own fetch handler, the one in src/index.ts.
const thisWorker: Fetcher = (request) => exports.default.fetch(request);

let nextId = 1;

/** Makes a client for one server. With no argument, it talks to this Worker. */
export function mcpClient(fetcher: Fetcher = thisWorker) {
  /** Sends one MCP request and returns the parsed reply. */
  async function send<Reply extends { id: number }>(
    method: string,
    params: Record<string, unknown>,
    toolName?: string,
  ): Promise<Reply> {
    const id = nextId++;

    const request = new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        // A real HTTP request always carries a Host header, and the handler
        // refuses requests without one. This request never crosses a network,
        // so the test sets the header by hand.
        Host: "localhost",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": PROTOCOL_VERSION,
        "Mcp-Method": method,
        ...(toolName ? { "Mcp-Name": toolName } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params: {
          ...params,
          // Since the 2026-07-28 spec there is no handshake. Every request says
          // which protocol version and capabilities the client has.
          _meta: {
            "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": { name: "notes-test", version: "0.1.0" },
          },
        },
      }),
    });

    const response = await fetcher(request);
    if (response.status !== 200) {
      throw new Error(`${method} answered HTTP ${response.status}: ${await response.text()}`);
    }
    const reply = (await response.json()) as Reply;
    if (reply.id !== id) {
      throw new Error(`${method}: sent request ${id} but got the reply for request ${reply.id}`);
    }
    return reply;
  }

  return {
    /** Calls one tool and returns the reply. */
    callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolReply> {
      return send<ToolReply>("tools/call", { name, arguments: args }, name);
    },

    /** Asks the server which tools it has. */
    async listTools(): Promise<ToolInfo[]> {
      const reply = await send<{ id: number; result: { tools: ToolInfo[] } }>("tools/list", {});
      return reply.result.tools;
    },
  };
}

// The client most tests use: it talks to this Worker.
export const { callTool, listTools } = mcpClient();

/** The text of a reply. For an error, this is the message the model would read. */
export function textOf(reply: ToolReply): string {
  return reply.result.content[0]?.text ?? "";
}

/** The structured data a tool returned. */
export function dataOf<T>(reply: ToolReply): T {
  if (reply.result.structuredContent === undefined) {
    throw new Error(`No structured content in the reply: ${textOf(reply)}`);
  }
  return reply.result.structuredContent as T;
}
