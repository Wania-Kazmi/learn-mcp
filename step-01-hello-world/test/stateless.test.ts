import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const PROTOCOL_VERSION = "2026-07-28";

/** The part of a tools/call reply that this test reads. */
type GreetReply = {
  id: number;
  result: { structuredContent: { greeting: string } };
};

/** Sends one tools/call request for `greet` to the Worker and returns the parsed reply. */
async function callGreet(id: number, name: string): Promise<GreetReply> {
  // exports.default is this Worker's own fetch handler, the one in src/index.ts.
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // A real HTTP request always carries a Host header, and the handler
      // refuses requests without one. This request never crosses a network,
      // so the test sets the header by hand.
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "Mcp-Method": "tools/call",
      "Mcp-Name": "greet",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: "greet",
        arguments: { name },
        // Since the 2026-07-28 spec there is no handshake. Every request says
        // which protocol version and capabilities the client has.
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "stateless-test", version: "0.1.0" },
        },
      },
    }),
  });

  expect(response.status).toBe(200);
  return (await response.json()) as GreetReply;
}

describe("greet under concurrent requests", () => {
  it("answers 20 simultaneous calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Customer ${i + 1}`);

    // Promise.all starts every request before any of them has finished.
    const replies = await Promise.all(names.map((name, i) => callGreet(i + 1, name)));

    replies.forEach((reply, i) => {
      // Each reply must carry the id and the name of the request it answers.
      expect(reply.id).toBe(i + 1);
      expect(reply.result.structuredContent.greeting).toBe(
        `Hello, ${names[i]}! Welcome to Stockroom.`,
      );
    });

    // No two callers got the same greeting.
    const greetings = new Set(replies.map((reply) => reply.result.structuredContent.greeting));
    expect(greetings.size).toBe(20);
  });
});
