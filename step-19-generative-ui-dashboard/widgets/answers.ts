// Reading what a tool sent.
//
// A screen never trusts the shape of what arrives. It checks the result
// against the shape in the contract (src/widget-contract.ts). What it cannot
// read, it does not draw: it shows the tool's own words instead.
//
// Nothing here touches the page, so the tests can check it without a browser.

import type { z } from "zod";

/** A tool's answer, as the chat app hands it to a screen. Only the parts a screen reads. */
export type ToolAnswer = {
  content?: readonly { type: string; text?: string }[];
  structuredContent?: unknown;
  isError?: boolean;
};

/**
 * Why a screen has no data to draw. The difference matters most to a screen
 * that asked for something to be CHANGED, because each one says something
 * else about whether it was:
 *
 *   refused     the tool answered, and said no. Its words say why.
 *   unreadable  the tool answered without an error, so it did its work, but
 *               the screen cannot read the result.
 *   no-answer   the chat app did not complete the call. Nobody here knows
 *               whether the server got it.
 *   not-sent    the call never left the screen.
 */
export type Why = "refused" | "unreadable" | "no-answer" | "not-sent";

/** What a screen has to show: nothing yet, the data, or the reason there is none. */
export type Arrived<T> = { kind: "waiting" } | { kind: "data"; data: T } | { kind: "problem"; message: string; why: Why };
/** The same once an answer is in: the data, or the reason there is none. */
export type Answered<T> = Exclude<Arrived<T>, { kind: "waiting" }>;

/**
 * The words for a call that only READS and gave no data: the reason, and
 * for a call the chat app did not complete, what the person can do instead.
 * Reading again changes nothing, so there is no more to say than that.
 */
export const orAskInChat = (problem: { message: string; why: Why }): string =>
  problem.why === "no-answer" ? `${problem.message} You can ask for the same thing in the chat.` : problem.message;

/** The words of an answer, for a person to read. */
export function wordsOf(answer: ToolAnswer): string {
  return (answer.content ?? [])
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n")
    .trim();
}

export const UNREADABLE = "This screen could not read what the tool sent, so it shows the tool's own words instead.";
/** The chat app handed over the tool's words, but not its data (the "structuredContent" of the result). */
export const NO_DATA = "The chat app did not hand this screen the tool's data, only its words. Here they are.";

/** Turns a tool's answer into data for a screen, or into the reason there is none. */
export function read<T>(answer: ToolAnswer, shape: z.ZodType<T>): Answered<T> {
  const words = wordsOf(answer);
  // The tool refused or failed. Its words say why, and what to do next.
  if (answer.isError) return { kind: "problem", why: "refused", message: words || "The tool could not answer, and did not say why." };

  // Two different faults, told apart, so that a screenshot says which one it was.
  const said = answer.structuredContent === undefined || answer.structuredContent === null ? NO_DATA : UNREADABLE;
  const checked = shape.safeParse(answer.structuredContent);
  if (!checked.success) return { kind: "problem", why: "unreadable", message: words ? `${said}\n\n${words}` : said };
  return { kind: "data", data: checked.data };
}
