// What a tool gives back, in the shapes every tool here uses.

export type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

/**
 * A normal result has two parts: a short text a person can read, and the same
 * data in typed form (structuredContent) that a client can check and display.
 */
export function result(summary: string, data: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text: summary }], structuredContent: data };
}

/**
 * The first answer of a tool that runs as an MCP task (step 14): a handle that
 * the chat app follows with tasks/get, instead of the tool's result. Only a
 * chat app that says it supports the Tasks extension ever gets one.
 */
export type TaskHandle = {
  resultType: "task";
  taskId: string;
  status: "working" | "input_required" | "completed" | "failed" | "cancelled";
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number | null;
  pollIntervalMs?: number;
};

/** An error result: it tells the model what went wrong and what to try next. */
export function errorResult(message: string): ToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

// Annotations are hints for the client. Claude and ChatGPT use them to decide
// when to ask the user before running a tool. They are advice, not security:
// the server must still be safe if a client ignores them.
export const READS_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

// A tool that adds a record. It changes and removes nothing that was there
// (not destructive), and calling it twice adds two records (not idempotent),
// so a client must not repeat the call by itself.
export const ADDS_A_RECORD = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

// A tool that replaces or removes something that was there. That is what
// "destructive" means here: the old state is gone afterwards. Calling it
// twice with the same input ends in the same state (idempotent).
export const CHANGES_WHAT_WAS_THERE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

// A tool that puts something on the user's own draft order (step 11). A
// draft is a note the user is still writing, not a record: nothing of the
// company's is replaced or removed, so it is not destructive. And putting
// the same thing on it twice leaves it as it was after the first time
// (idempotent), so a client may repeat the call.
export const SETS_ON_A_DRAFT = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };

// A tool that adds a record, and adds it once however often it is called
// (step 11: submitting a draft). It changes and removes nothing that was
// there. The draft carries a key, so a second call for the same draft finds
// the first order and adds nothing (idempotent).
export const ADDS_ONCE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };

/** One value in a table of results: text, a number, or nothing. */
export type Cell = string | number | null;

/** A table of results, as every sales tool returns it. */
export type Table = { columns: string[]; rows: Record<string, Cell>[] };

/** Writes a table as lines of text, with numbers a person can read. */
export function tableAsText(table: Table): string[] {
  const show = (cell: Cell) => (typeof cell === "number" ? cell.toLocaleString("en-US") : (cell ?? "-"));
  return [
    table.columns.join(" | "),
    ...table.rows.map((row) => table.columns.map((column) => show(row[column] ?? null)).join(" | ")),
  ];
}

/** An amount of money as a person reads it: 6,406,310 rupees. */
export const rupees = (amount: number): string => `${amount.toLocaleString("en-US")} rupees`;
