// Confirmations (step 16): a tool that removes, replaces or publishes
// something asks the person before it acts.
//
// WHY. The model calls tools, and the model can be wrong, or misled by text
// in the data (SECURITY.md, R1 and R2). A read that goes wrong can be read
// again; a removed member, replaced settings or a published report cannot be
// taken back as easily. So these tools do nothing until the PERSON has said
// yes, in words the model cannot type for them.
//
// HOW IT ASKS, in a chat app that can show a form (MCP elicitation, form
// mode). The first call answers input_required, the multi round-trip pattern
// of the 2026-07-28 spec: a form that says exactly what will happen and asks
// the person to type a word that the tool names (the member's email address,
// "publish", the number of rows...), with a sealed requestState. The chat app
// shows the form, and calls the tool again with the person's answer and that
// state. Only a typed word that matches lets the tool go ahead. A "no", or a
// closed form, does nothing.
//
// HOW IT ASKS, in a chat app without forms: two calls. The first does nothing,
// and answers what would happen with a sealed confirmation. The model must
// show that to the person and ask; the second call sends the confirmation
// back. This is weaker: nothing stops a model from sending it back without
// asking, which is why a chat app that CAN show a form is always asked with a
// form, even when a confirmation is sent.
//
// THE STATE IS SEALED. requestState and the confirmation travel through the
// chat app and come back as input that anybody could have changed. Each is
// signed with CONFIRMATION_SECRET (HMAC-SHA256, the MCP SDK's own codec), and
// holds: the tool, a digest of its arguments, the word to type, a random id,
// and an expiry 5 minutes on; the SDK also binds it to the company and the
// person. A retry whose state is missing, changed, expired, made for another
// person or company, for another tool or other arguments, or used once
// already, is refused, and nothing is done.
//
// ONCE ONLY. The random id is noted in the person's own Durable Object the
// moment the tool goes ahead, so the same confirmation cannot be sent again
// within its 5 minutes.
//
// NEVER A SECRET. A form asks only for a word that is already on the screen:
// never a password, a token or payment details (the spec forbids that in form
// mode).

import { env } from "cloudflare:workers";
import { type InputRequiredResult, type ServerContext, createRequestStateCodec, inputRequired, inputResponse } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type ConfirmedWith, withAudit } from "./audit";
import { myState } from "./my-state";
import { type ToolResult, errorResult } from "./results";
import type { TenantContext } from "./tenant";

/** How long a confirmation stays good: long enough to read and type, too short to keep for later. */
export const CONFIRMATION_SECONDS = 300;

/** What a sealed confirmation holds. Readable by anybody, changeable by nobody. */
export type ConfirmationNote = {
  tool: string;
  /** A digest of the arguments it was made for: other arguments, and it fits nothing. */
  args: string;
  /** The word the person types to confirm. */
  word: string;
  /** A random id, so that it works once. */
  nonce: string;
};

/** What a tool asks the person to confirm. */
export type Ask = {
  tool: string;
  /**
   * The tool's arguments, without the confirmation itself, and whatever else the yes must hold to, such as what the
   * call replaces: a confirmation works only for the same digest of all of it.
   */
  args: Record<string, unknown>;
  /** What will happen, in plain words, for the person to read. */
  whatHappens: string;
  /** The word the person types, such as the member's email address. */
  word: string;
  /** What that word is, for the form: "their email address", "the word publish". */
  wordIs: string;
};

/**
 * The input every confirming tool takes for the two-call way: the
 * confirmation its first answer gave. The model leaves it out on the first
 * call.
 */
export const confirmationInput = () =>
  z
    .string({ error: "confirmation must be the confirmation this tool gave in its last answer." })
    .max(2000, "confirmation is not one this server gave you.")
    .optional()
    .describe("Leave it out. Only when this tool answered that the user must confirm, and the user did, send back the confirmation that answer gave, with the same arguments.");

/** Whether the tool may go ahead, or the answer to give instead. */
export type Decision = { go: true; confirmedWith: ConfirmedWith } | { go: false; answer: ToolResult | InputRequiredResult };

/**
 * The key that signs confirmations. Without a real one, nothing is confirmed: a forgeable confirmation is no
 * confirmation. The empty value of .dev.vars.example is refused too.
 */
export function confirmationKey(key: unknown = env.CONFIRMATION_SECRET): string {
  if (typeof key !== "string" || key.length < 32) {
    // The log gets the kind of a failure, never its message, so the kind says what is wrong.
    const fault = new Error("CONFIRMATION_SECRET is missing or shorter than 32 characters.");
    fault.name = "MissingSecret";
    throw fault;
  }
  return key;
}

/**
 * The codec that seals and checks confirmations for one person in one
 * company. The binding is checked by the SDK: a state made for one person,
 * sent back by another, fails before the tool runs.
 */
export function confirmationCodec(tenant: Pick<TenantContext, "orgId" | "userId" | "app">) {
  return createRequestStateCodec<ConfirmationNote>({
    key: confirmationKey(),
    ttlSeconds: CONFIRMATION_SECONDS,
    // The company, the person and the app (the spec asks for the client and the user). An id holds no line break,
    // so the three cannot run into each other.
    bind: () => `${tenant.orgId}\n${tenant.userId}\n${tenant.app}`,
  });
}

/** The arguments in one written form, keys in order, so that the same arguments always give the same digest. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** A digest of a call's arguments: the same arguments, the same digest. */
export async function argumentsDigest(args: Record<string, unknown>): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(args))));
}

/** Whether the chat app said, on this request, that it can show a form (MCP elicitation, form mode). */
export function canShowAForm(ctx: ServerContext | undefined): boolean {
  const envelope = ctx?.mcpReq.envelope as Record<string, unknown> | undefined;
  const capabilities = envelope?.["io.modelcontextprotocol/clientCapabilities"];
  const elicitation = typeof capabilities === "object" && capabilities !== null ? (capabilities as { elicitation?: unknown }).elicitation : undefined;
  if (typeof elicitation !== "object" || elicitation === null) return false;
  // An empty elicitation capability means form mode only; otherwise form mode must be named.
  const modes = Object.keys(elicitation);
  return modes.length === 0 || modes.includes("form");
}

/**
 * Whether the chat app said, on this request, that it can open a link for the person (MCP elicitation, URL mode,
 * step 20): its elicitation capability must name "url". An empty capability means form mode only.
 */
export function canOpenALink(ctx: ServerContext | undefined): boolean {
  const envelope = ctx?.mcpReq.envelope as Record<string, unknown> | undefined;
  const capabilities = envelope?.["io.modelcontextprotocol/clientCapabilities"];
  const elicitation = typeof capabilities === "object" && capabilities !== null ? (capabilities as { elicitation?: unknown }).elicitation : undefined;
  return typeof elicitation === "object" && elicitation !== null && Object.keys(elicitation).includes("url");
}

/** The words of a refusal: nothing was done, and how to start again. */
const refused = (why: string) => withAudit(errorResult(`${why} Nothing was done. To try again, call the tool again without a confirmation.`), { outcome: "refused" });

/** Whether two typed words are the same, capitals and spaces at the ends aside. */
const sameWord = (typed: string, word: string) => typed.trim().toLowerCase() === word.trim().toLowerCase();

/**
 * Decides whether a destructive tool may go ahead now, or must first ask the
 * person (see the top of this file). Call it after every check that can
 * refuse the call without asking anybody, and before anything is written.
 *
 * `confirmation` is what the model sent back in the two-call way, if anything.
 */
export async function confirmFirst(ctx: ServerContext | undefined, tenant: TenantContext, ask: Ask, confirmation: string | undefined): Promise<Decision> {
  const codec = confirmationCodec(tenant);
  const digest = await argumentsDigest(ask.args);
  const fresh = async (): Promise<{ note: ConfirmationNote; sealed: string }> => {
    const note = { tool: ask.tool, args: digest, word: ask.word, nonce: crypto.randomUUID() };
    // The SDK's codec needs the request's context only for its binding, which here comes from the tenant.
    return { note, sealed: await codec.mint(note, ctx as ServerContext) };
  };
  const madeForThis = (note: ConfirmationNote) => note.tool === ask.tool && note.args === digest;

  if (ctx && canShowAForm(ctx)) {
    // The state the chat app sent back, already checked by the SDK (createServer sets the check): its seal, its
    // expiry, and that it was made for this person in this company. Undefined on the first call.
    const state = ctx.mcpReq.requestState<ConfirmationNote | undefined>();
    if (state === undefined) {
      const { sealed } = await fresh();
      return { go: false, answer: withAudit(formFor(ask, sealed), { outcome: "asked_to_confirm" }) };
    }
    if (!madeForThis(state)) return { go: false, answer: refused("That confirmation was made for another call: other arguments, or something it would change has changed since.") };

    const response = inputResponse(ctx.mcpReq.inputResponses, "confirm");
    if (response.kind !== "elicit") {
      // No answer came back with the state: ask again, as the spec says, with a state of its own.
      const { sealed } = await fresh();
      return { go: false, answer: withAudit(formFor(ask, sealed), { outcome: "asked_to_confirm" }) };
    }
    if (response.action !== "accept") {
      return { go: false, answer: withAudit(errorResult(`Nothing was done: the person ${response.action === "decline" ? "said no" : "closed the form"}. Do not try again unless they ask for it.`), { outcome: "declined" }) };
    }
    const typed = response.content?.typed;
    if (typeof typed !== "string" || !sameWord(typed, state.word)) return { go: false, answer: refused(`What was typed was not ${ask.wordIs}.`) };
    return (await usedBefore(tenant, state)) ? { go: false, answer: refused("That confirmation was used already.") } : { go: true, confirmedWith: "form" };
  }

  // A chat app without forms: two calls.
  if (confirmation === undefined) {
    const { sealed } = await fresh();
    return { go: false, answer: withAudit(twoCallsFor(ask, sealed), { outcome: "asked_to_confirm" }) };
  }
  let note: ConfirmationNote;
  try {
    note = await codec.verify(confirmation, ctx as ServerContext);
  } catch {
    // Changed, expired, or made for another person or company: the SDK says only which, and nothing here needs more.
    return { go: false, answer: refused("That confirmation is not one this server gave you for this call, or it has expired.") };
  }
  if (!madeForThis(note)) return { go: false, answer: refused("That confirmation was made for another call: other arguments, or something it would change has changed since.") };
  return (await usedBefore(tenant, note)) ? { go: false, answer: refused("That confirmation was used already.") } : { go: true, confirmedWith: "two_calls" };
}

/** Notes a confirmation as used, in the person's own object. True when it had been used already. */
async function usedBefore(tenant: TenantContext, note: ConfirmationNote): Promise<boolean> {
  return myState(tenant).confirmationUsed({ orgId: tenant.orgId, userId: tenant.userId }, note.nonce, Date.now() + CONFIRMATION_SECONDS * 1000);
}

/** The form: what will happen, and one field to type the word in. */
function formFor(ask: Ask, sealed: string): InputRequiredResult {
  return inputRequired({
    inputRequests: {
      confirm: inputRequired.elicit({
        message: `${ask.whatHappens} To go ahead, type ${ask.wordIs}: ${ask.word}`,
        requestedSchema: {
          type: "object",
          properties: {
            // Room for the longest word there is to type: an email address may have 254 characters.
            typed: { type: "string", title: `Type ${ask.word} to confirm`, description: `Type ${ask.wordIs} to confirm. Anything else does nothing.`, maxLength: 320 },
          },
          required: ["typed"],
        },
      }),
    },
    requestState: sealed,
  });
}

/** The first of two calls: nothing done, what would happen, and the confirmation to send back once the person agrees. */
function twoCallsFor(ask: Ask, sealed: string): ToolResult {
  const answer = errorResult(
    [
      `Nothing has been done yet. This needs the user's confirmation first. ${ask.whatHappens}`,
      `Show the user exactly that, and ask them to confirm by typing ${ask.wordIs} (${ask.word}). Only if they do, call ${ask.tool} again with the same arguments and confirmation set to the value below. It works once, for ${CONFIRMATION_SECONDS / 60} minutes. Never send it without asking: the user, not you, decides.`,
      `confirmation: ${sealed}`,
    ].join("\n"),
  );
  return { ...answer, structuredContent: { confirmation_needed: true, confirmation: sealed, expires_in_seconds: CONFIRMATION_SECONDS, what_happens: ask.whatHappens } };
}
