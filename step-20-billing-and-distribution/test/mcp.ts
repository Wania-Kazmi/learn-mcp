// A small MCP client for the tests. It talks to the server the way Claude or
// ChatGPT would, with one HTTP POST per request, and a token on every one.

import { exports } from "cloudflare:workers";
import { type Connection, newUser } from "./connect";

const PROTOCOL_VERSION = "2026-07-28";

/** The parts of a tools/call reply that the tests read. */
export type ToolReply = {
  id: number;
  result: {
    content: { type: string; text: string }[];
    structuredContent?: unknown;
    isError?: boolean;
    /** "input_required" when the tool asks the person something first (step 16), in a client that can show forms. */
    resultType?: string;
    inputRequests?: Record<string, { method: string; params: { message?: string; requestedSchema?: { properties?: Record<string, { title?: string; maxLength?: number }> } } }>;
    requestState?: string;
  };
};

/** One tool as tools/list describes it. Apart from _meta, which only the chat app reads, this is everything the model knows about it. */
export type ToolInfo = {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  annotations?: Record<string, boolean>;
  /** The screen the chat app shows with the tool's answer (step 09). */
  _meta?: { ui?: { resourceUri?: string } };
};

/** An error for a request the server refused, as opposed to a tool that ran and failed. */
export type RpcError = { code: number; message: string; data?: unknown };

/** Every reply has either a result or an error. */
export type RpcReply<Result> = { id: number | null; result?: Result; error?: RpcError };

/**
 * The access token to send: the token itself, a function that gets one when it
 * is first needed, or null to send no token at all.
 */
type TokenSource = string | (() => Promise<string>) | null;

// For these methods the Mcp-Name header must repeat one field of the body.
const NAME_FIELD: Record<string, string> = {
  "tools/call": "name",
  "prompts/get": "name",
  "resources/read": "uri",
  // The Tasks extension (step 14): every request about a task names it, so a load balancer can route it.
  "tasks/get": "taskId",
  "tasks/update": "taskId",
  "tasks/cancel": "taskId",
  // The Events extension (step 15): a request about a subscription names its event.
  "events/poll": "name",
  "events/stream": "name",
  "events/subscribe": "name",
  "events/unsubscribe": "name",
};

/** The extension a chat app names when it supports MCP Events (step 15). */
export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";

/** The extension a chat app names when it supports MCP Tasks (step 14). */
export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

/** What a test client says about itself on every request. */
export type ClientOptions = {
  /** Say, in every request, that this client supports MCP Tasks, as Claude does. */
  tasks?: boolean;
  /** Say, in every request, that this client supports MCP Events. */
  events?: boolean;
  /**
   * Say, in every request, that this client can show a form (MCP elicitation, form mode), as Claude does (step 16), or,
   * with "url", that it can also open a link for the person (URL mode, step 20).
   */
  elicitation?: boolean | "url";
  /**
   * What the person does when a tool asks them to confirm first (step 16, see
   * src/confirmations.ts). "yes", the default: they type the word in the form,
   * or agree in the chat and the confirmation goes back. "no": they decline.
   * "ask": callTool returns the tool's first answer as it is, for a test of
   * the asking itself.
   */
  confirm?: "yes" | "no" | "ask";
};

let nextId = 1;

function buildRequest(
  id: number,
  method: string,
  params: Record<string, unknown>,
  token: string | null,
  extraHeaders: Record<string, string> = {},
  options: ClientOptions = {},
): Request {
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
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extraHeaders,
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
          "io.modelcontextprotocol/clientCapabilities": {
            ...(options.tasks || options.events
              ? { extensions: { ...(options.tasks ? { [TASKS_EXTENSION]: {} } : {}), ...(options.events ? { [EVENTS_EXTENSION]: {} } : {}) } }
              : {}),
            ...(options.elicitation === "url" ? { elicitation: { form: {}, url: {} } } : options.elicitation ? { elicitation: {} } : {}),
          },
          "io.modelcontextprotocol/clientInfo": { name: "notes-test", version: "0.1.0" },
        },
      },
    }),
  });
}

/** Makes a client that calls this Worker as the user the token belongs to. */
export function mcpClient(tokenSource: TokenSource, options: ClientOptions = {}) {
  /** Sends one request and returns the HTTP response untouched. */
  async function raw(
    method: string,
    params: Record<string, unknown> = {},
    id = nextId++,
    extraHeaders: Record<string, string> = {},
  ) {
    const token = typeof tokenSource === "function" ? await tokenSource() : tokenSource;
    // exports.default is this Worker's own fetch handler, the one in src/index.ts.
    return exports.default.fetch(buildRequest(id, method, params, token, extraHeaders, options));
  }

  /** Sends one request and returns the reply as it is: a result or an error. */
  async function send<Result>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<RpcReply<Result>> {
    const id = nextId++;
    const response = await raw(method, params, id);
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
    raw,
    send,
    ask,

    /**
     * Calls one tool and returns the reply. When the tool asks the person to
     * confirm first (step 16), the person answers as `confirm` says: in the
     * form, in a client that can show one, or else by sending the
     * confirmation back with a second call.
     */
    async callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolReply> {
      const first = await ask<ToolReply["result"]>("tools/call", { name, arguments: args });
      const how = options.confirm ?? "yes";
      if (how === "ask") return { id: 0, result: first };

      // A form (MCP elicitation): the person types the word the form names, or declines.
      if (first.resultType === "input_required") {
        const title = first.inputRequests?.confirm?.params.requestedSchema?.properties?.typed?.title ?? "";
        const word = /^Type (.+) to confirm$/.exec(title)?.[1];
        const answer = how === "no" ? { action: "decline" } : { action: "accept", content: { typed: word } };
        const result = await ask<ToolReply["result"]>("tools/call", { name, arguments: args, inputResponses: { confirm: answer }, requestState: first.requestState });
        return { id: 0, result };
      }

      // Two calls: the person agrees in the chat, and the confirmation goes back.
      const asked = first.isError ? (first.structuredContent as { confirmation_needed?: boolean; confirmation?: string } | undefined) : undefined;
      if (asked?.confirmation_needed === true && typeof asked.confirmation === "string" && how === "yes") {
        const result = await ask<ToolReply["result"]>("tools/call", { name, arguments: { ...args, confirmation: asked.confirmation } });
        return { id: 0, result };
      }
      return { id: 0, result: first };
    },

    /** Asks the server which tools it has. */
    async listTools(): Promise<ToolInfo[]> {
      return (await ask<{ tools: ToolInfo[] }>("tools/list")).tools;
    },
  };
}

let signedUp: Promise<Connection> | undefined;

/**
 * The user most tests run as. The first call signs up a new user and connects
 * an app for them. Every later call in the same test file returns that user.
 */
export function theUser(): Promise<Connection> {
  signedUp ??= newUser();
  return signedUp;
}

// The client most tests use: it calls this Worker as that user.
export const { send, ask, callTool, listTools } = mcpClient(async () => (await theUser()).accessToken);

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
