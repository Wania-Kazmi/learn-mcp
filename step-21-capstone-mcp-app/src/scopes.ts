// Scopes: what an app may do with a person's token.
//
// TWO GUARDS, NOT ONE. A person's ROLE says what the person may do: staff
// look up stock, record what happens to it and ask for purchase orders, and
// a manager also approves them and manages the company. A token's SCOPES say
// what the person allowed THIS APP to do for them, on the consent page. A
// call goes ahead only when both allow it. So an app the person allowed only
// to read cannot record a delivery, even for a manager, and an app of one of
// the staff cannot approve an order, whatever scopes it was given.
//
// THREE SCOPES, each including the ones below it, as the MCP spec asks
// ("a broader scope implies narrower ones"):
//
//   stockroom:admin   manage the company: products and suppliers, approving
//                     purchase orders, people, settings, the playbook, the
//                     audit log, the plan
//   stockroom:write   record and ask: stock movements, counts, deliveries,
//                     purchase orders, drafts
//   stockroom:read    read the company's data
//
// THE DOOR checks them (index.ts), before the MCP server is reached: a token
// without the scope a request needs gets HTTP 403 with an insufficient_scope
// challenge that names the scope, so the app can ask the person for it. Every
// tool must be in TOOL_SCOPES below: a test refuses a tool that is not.

export const SCOPES = ["stockroom:read", "stockroom:write", "stockroom:admin"] as const;
export type Scope = (typeof SCOPES)[number];

/** What each scope lets an app do, in the words of the consent page. */
export const SCOPE_WORDS: Record<Scope, string> = {
  "stockroom:read": "read your company's stock, purchase orders and settings",
  "stockroom:write": "record stock movements, counts and deliveries, and ask for purchase orders",
  "stockroom:admin": "manage your company: its products and suppliers, approving purchase orders, its people, settings and playbook, reading the audit log, and starting an upgrade of its plan",
};

/** The scope each tool needs. */
export const TOOL_SCOPES: Record<string, Scope> = {
  // Reading.
  list_stock: "stockroom:read",
  get_product: "stockroom:read",
  list_stock_movements: "stockroom:read",
  list_stock_alerts: "stockroom:read",
  list_suppliers: "stockroom:read",
  open_reorder_form: "stockroom:read",
  view_po_draft: "stockroom:read",
  list_purchase_orders: "stockroom:read",
  get_purchase_order: "stockroom:read",
  show_dashboard: "stockroom:read",
  get_company_playbook: "stockroom:read",
  get_company_settings: "stockroom:read",
  list_my_companies: "stockroom:read",
  list_company_members: "stockroom:read",
  // The company's plan and this month's units.
  get_my_plan: "stockroom:read",
  // Recording what happened to the stock, and asking for purchase orders.
  record_stock_movement: "stockroom:write",
  record_stock_count: "stockroom:write",
  receive_delivery: "stockroom:write",
  create_purchase_order: "stockroom:write",
  add_to_po_draft: "stockroom:write",
  clear_po_draft: "stockroom:write",
  submit_po_draft: "stockroom:write",
  // A person may take back their own order while it waits. Anybody else's needs a manager, which the tool checks.
  cancel_purchase_order: "stockroom:write",
  // Managing the company.
  save_product: "stockroom:admin",
  save_supplier: "stockroom:admin",
  approve_purchase_order: "stockroom:admin",
  invite_member: "stockroom:admin",
  remove_member: "stockroom:admin",
  update_company_settings: "stockroom:admin",
  update_company_playbook: "stockroom:admin",
  list_audit_log: "stockroom:admin",
  // Starting an upgrade of the company's plan, on Stripe's page outside the chat.
  upgrade_plan: "stockroom:admin",
};

/**
 * The scope a request needs, from its JSON-RPC method and, for a tool call,
 * the tool's name. A tool this server does not have needs only reading: the
 * MCP server answers that it does not exist. So does every request that is
 * not a tool call: listing tools, reading a screen's page or a skill.
 */
export function scopeNeeded(method: string, toolName: string | undefined): Scope {
  // Object.hasOwn: a name such as "constructor" is a key of every object, and must not count as a tool or a method.
  if (method === "tools/call") return toolName !== undefined && Object.hasOwn(TOOL_SCOPES, toolName) ? TOOL_SCOPES[toolName] : "stockroom:read";
  return "stockroom:read";
}

/**
 * The methods this server answers, besides tools/call: the only ones an audit
 * row names as they are (see index.ts). Anything else a request says is
 * written as "unknown", since it came from outside.
 */
export const KNOWN_METHODS: ReadonlySet<string> = new Set([
  "server/discover",
  "ping",
  "tools/list",
  "resources/list",
  "resources/read",
  "resources/templates/list",
  "prompts/list",
  "prompts/get",
  "skills/list",
  "skills/get",
  // The Events extension (release 1.1.0). Reading the company's events needs only reading.
  "events/list",
  "events/poll",
  "events/subscribe",
  "events/unsubscribe",
  "events/stream",
]);

const RANK: Record<Scope, number> = { "stockroom:read": 1, "stockroom:write": 2, "stockroom:admin": 3 };

/** Whether the scopes a token was given include the one needed, a broader one counting for a narrower one. */
export function scopeGranted(needed: Scope, granted: readonly string[]): boolean {
  return granted.some((scope) => Object.hasOwn(RANK, scope) && RANK[scope as Scope] >= RANK[needed]);
}

/** The scopes written in a token's "scope" claim, which holds them separated by spaces. */
export function scopesOf(claim: unknown): string[] {
  return typeof claim === "string" ? claim.split(" ").filter((scope) => scope !== "") : [];
}

/**
 * The most bytes a request to /mcp may hold. The largest real one
 * fits many times over, even with every character escaped in JSON. The MCP
 * SDK is given the same bound.
 */
export const MOST_BODY_BYTES = 1024 * 1024;

/**
 * A request's body as text, read from a copy, or "too large" as soon as it
 * passes MOST_BODY_BYTES: a body that says it is larger is not read at all,
 * and one that does not say is read no further than the bound.
 */
async function bodyText(request: Request): Promise<string | "too large"> {
  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > MOST_BODY_BYTES) return "too large";
  const stream = request.clone().body;
  if (!stream) return "";
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MOST_BODY_BYTES) {
      await reader.cancel();
      return "too large";
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * The method and, for a tool call, the tool's name, read from a request's
 * body without consuming it. "batch" when the body is a JSON-RPC batch: an
 * array of messages, which the door refuses (see index.ts), and "too large"
 * for a body over MOST_BODY_BYTES. Null when the body is not one JSON-RPC
 * request: the MCP server then answers it, as it does any malformed request,
 * and no tool runs.
 */
export async function methodOf(request: Request): Promise<{ method: string; toolName?: string } | "batch" | "too large" | null> {
  if (request.method !== "POST") return null;
  const text = await bodyText(request);
  if (text === "too large") return text;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (Array.isArray(body)) return "batch";
  if (typeof body !== "object" || body === null) return null;
  const { method, params } = body as { method?: unknown; params?: unknown };
  if (typeof method !== "string") return null;
  const name = typeof params === "object" && params !== null ? (params as { name?: unknown }).name : undefined;
  return { method, ...(method === "tools/call" && typeof name === "string" ? { toolName: name } : {}) };
}
