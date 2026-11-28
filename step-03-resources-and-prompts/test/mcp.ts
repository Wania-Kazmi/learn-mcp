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

/** An error for a request the server refused, as opposed to a tool that ran and failed. */
export type RpcError = { code: number; message: string; data?: unknown };

/** Every reply has either a result or an error. */
export type RpcReply<Result> = { id: number | null; result?: Result; error?: RpcError };

/** Anything that answers an HTTP request: this Worker, or a server built inside a test. */
type Fetcher = (request: Request) => Promise<Response>;

// exports.default is this Worker's own fetch handler, the one in src/index.ts.
const thisWorker: Fetcher = (request) => exports.default.fetch(request);

// For these methods the Mcp-Name header must repeat one field of the body.
const NAME_FIELD: Record<string, string> = {
  "tools/call": "name",
  "prompts/get": "name",
  "resources/read": "uri",
};

let nextId = 1;

function buildRequest(id: number, method: string, params: Record<string, unknown>): Request {
  const nameField = NAME_FIELD[method];
  const name = nameField ? params[nameField] : undefined;

  return new Request("http://localhost/mcp", {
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
      ...(typeof name === "string" ? { "Mcp-Name": name } : {}),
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
}

/** Makes a client for one server. With no argument, it talks to this Worker. */
export function mcpClient(fetcher: Fetcher = thisWorker) {
  /** Sends one request and returns the reply as it is: a result or an error. */
  async function send<Result>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<RpcReply<Result>> {
    const id = nextId++;
    const response = await fetcher(buildRequest(id, method, params));
    const reply = (await response.json()) as RpcReply<Result>;
    if (reply.id !== id && reply.id !== null) {
      throw new Error(`${method}: sent request ${id} but got the reply for request ${reply.id}`);
    }
    return reply;
  }

  /** Sends one request that is expected to work, and returns its result. */
  async function ask<Result>(method: string, params: Record<string, unknown> = {}): Promise<Result> {
    const reply = await send<Result>(method, params);
    if (reply.result === undefined) {
      throw new Error(`${method} was refused: ${JSON.stringify(reply.error)}`);
    }
    return reply.result;
  }

  return {
    send,
    ask,

    /** Calls one tool and returns the reply. */
    async callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolReply> {
      const result = await ask<ToolReply["result"]>("tools/call", { name, arguments: args });
      return { id: 0, result };
    },

    /** Asks the server which tools it has. */
    async listTools(): Promise<ToolInfo[]> {
      return (await ask<{ tools: ToolInfo[] }>("tools/list")).tools;
    },
  };
}

// The client most tests use: it talks to this Worker.
export const { send, ask, callTool, listTools } = mcpClient();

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
