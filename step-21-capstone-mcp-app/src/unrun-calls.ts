// Tool calls the MCP SDK answers by itself, without the tool running.
//
// WHY. Every tool call writes one log line, from the wrapper every tool runs in
// (tool-call.ts). But the SDK answers some calls before or after the tool:
//   - arguments that do not fit the tool's input schema are refused before it runs;
//   - a tool the server does not have is refused with a protocol error;
//   - an answer to a confirmation form whose sealed state does not fit (changed, run out, or made for somebody
//     else) is refused with a protocol error;
//   - an answer that does not fit the tool's own output schema is replaced by an error.
// For the first three the tool's line is never written; for the last it says
// "ok" while the chat app is told something went wrong. So the door reads the
// SDK's answer (see index.ts) and writes the line itself, from what this file
// finds in it. Only the kind is kept: the SDK's own words quote what was sent.

/** Why the SDK answered a tool call by itself. */
export type Unrun = "InvalidArguments" | "UnknownTool" | "InvalidRequestState" | "InvalidOutput";

/**
 * The one JSON-RPC message of an answer, which comes as plain JSON (the
 * 2026-07-28 protocol, from this server) or as one server-sent event (the
 * protocol before it, which the SDK still serves to older chat apps).
 */
export function messageOf(body: string): unknown {
  const text = body.trimStart();
  if (text.startsWith("{")) return JSON.parse(text);
  const data = text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trim())
    .find((line) => line.startsWith("{"));
  return data === undefined ? undefined : JSON.parse(data);
}

type Answer = { result?: { isError?: unknown; content?: { text?: unknown }[] }; error?: { code?: unknown; message?: unknown; data?: { reason?: unknown } } };

/** Why the SDK answered this tool call by itself, or null when the tool ran and answered. */
export function unrunCall(body: string): Unrun | null {
  // Most answers are the tool's own: a cheap look first, before anything is parsed.
  if (!body.includes("validation error:") && !body.includes('"error"')) return null;
  let answer: Answer | undefined;
  try {
    answer = messageOf(body) as Answer | undefined;
  } catch {
    return null;
  }
  if (typeof answer !== "object" || answer === null) return null;
  if (answer.error?.code === -32602 && typeof answer.error.message === "string" && /^Tool .* not found$/s.test(answer.error.message)) return "UnknownTool";
  // The SDK names the reason in the error's data: the state of a confirmation form did not pass this server's check
  // of it (see confirmationCodec in confirmations.ts), so the tool was never asked.
  if (answer.error?.code === -32602 && answer.error.data?.reason === "invalid_request_state") return "InvalidRequestState";
  const words = answer.result?.isError === true ? answer.result.content?.[0]?.text : undefined;
  if (typeof words !== "string") return null;
  if (words.startsWith("Input validation error:")) return "InvalidArguments";
  if (words.startsWith("Output validation error:")) return "InvalidOutput";
  return null;
}

/** Who made a call and what it was, by ids and names only: the fields every tool_call line has. */
export type CallFacts = { tenant: string; user: string; app: string; request: string; tool: string; ms: number };

/**
 * The log line of a call the SDK answered by itself, and whether it is an
 * error. `tool` is the call's tool when it is one of the server's. A refused
 * call gets its tool_call line, as a refusal. An answer the SDK refused gets a
 * line of its own, as an error, since the tool wrote its line already.
 */
export function lineFor(why: Unrun, call: CallFacts): { level: "log" | "error"; line: Record<string, unknown> } {
  const { tenant, user, app, request, tool, ms } = call;
  if (why === "InvalidOutput") return { level: "error", line: { event: "tool_answer_refused", tenant, user, app, tool, request, kind: why } };
  // The name a call sends for a tool the server does not have is never written: it came from outside.
  return { level: "log", line: { event: "tool_call", tenant, user, app, tool: why === "UnknownTool" ? "unknown" : tool, outcome: "refused", ms, request, kind: why } };
}
