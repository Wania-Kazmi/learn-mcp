// The screen's line to the chat app.
//
// A screen runs in a frame inside Claude or ChatGPT. It cannot reach this
// server, or anything else on the internet, by itself: the frame forbids it.
// Everything goes through the chat app (the "host"), by messages:
//
//   host to screen   the result of the tool call that opened the screen
//   screen to host   "call this tool for me", "tell the model this",
//                    "open this link in the person's browser" (step 20)
//
// When a screen asks for a tool call, the host makes it the way it makes
// every call: to /mcp, with the signed-in user's own token. The server
// checks that token and the user's company again, as for any other call. A
// screen has no token and no say in whose data it gets.
//
// All of it is the standard MCP Apps API (@modelcontextprotocol/ext-apps).
// Nothing here is for Claude only or for ChatGPT only.

import { type McpUiHostContext, useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { useCallback, useEffect, useState } from "react";
import type { z } from "zod";
import type { ScreenName } from "../src/widget-contract";
import { type Answered, type Arrived, read } from "./answers";

export type Host<T> = {
  /** What the tool that opened this screen sent: nothing yet, the data, or the reason there is none. */
  arrived: Arrived<T>;
  /** Why the screen could not connect to the chat app, if it could not. */
  connectionProblem: string | null;
  /** What this chat app lets a screen do. */
  can: { callTools: boolean; tellModel: boolean; sendMessage: boolean; openLinks: boolean };
  /**
   * Asks the chat app to call a tool of this server, and reads the answer
   * against a shape. "patient" is for a call that changes something: it waits
   * much longer for the answer, because giving up on such a call leaves
   * nobody knowing whether the change was made.
   */
  call<R>(tool: string, input: Record<string, unknown>, shape: z.ZodType<R>, how?: { patient?: boolean }): Promise<Answered<R>>;
  /** Tells the model, quietly, what the person did on the screen. Does nothing where the chat app has no way for it. */
  tellModel(words: string): Promise<void>;
  /** Sends a message into the chat as the person. Returns false when the chat app did not take it. */
  say(words: string): Promise<boolean>;
  /**
   * Asks the chat app to open a link in the person's own browser, outside the chat (step 20). The frame cannot open one
   * itself. Returns false when the chat app did not. The chat app shows the person where it leads before it opens it.
   */
  openLink(url: string): Promise<boolean>;
  /** The space the chat app asks the screen to keep clear, in pixels. */
  insets: { top: number; right: number; bottom: number; left: number };
};

const NO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

/**
 * How long a screen waits for a call that changes something. A call is given
 * up after one minute unless told otherwise, and a chat app may spend longer
 * than that asking the person whether the call is allowed.
 */
export const PATIENT_MS = 5 * 60_000;

/** What a screen says when the chat app did not complete a call. What that means for the screen, it adds itself. */
export const notCompleted = (tool: string, failure: unknown): string =>
  `The chat app did not complete the call to ${tool}${failure instanceof Error && failure.message ? ` (${failure.message})` : ""}.`;

/** Connects a screen to the chat app, and hands it what the tool sent. */
export function useHost<T>(screen: ScreenName, shape: z.ZodType<T>): Host<T> {
  const [arrived, setArrived] = useState<Arrived<T>>({ kind: "waiting" });
  const [context, setContext] = useState<McpUiHostContext | undefined>(undefined);

  const { app, isConnected, error } = useApp({
    appInfo: { name: `Stockroom ${screen}`, version: "0.1.0" },
    capabilities: {},
    // The frame grows and shrinks with what is drawn in it.
    autoResize: true,
    // The handlers are set before the connection is made, so the tool's
    // result cannot arrive before somebody is listening for it.
    onAppCreated: (created) => {
      created.ontoolresult = (result) => setArrived(read(result, shape));
      created.ontoolcancelled = () => setArrived({ kind: "problem", why: "no-answer", message: "The request was stopped before it finished." });
      created.onhostcontextchanged = (changed) => setContext((before) => ({ ...before, ...changed }));
      // The chat app says when it is about to remove the screen. There is nothing to save.
      created.onteardown = async () => ({});
    },
  });

  useEffect(() => {
    if (app && isConnected) setContext(app.getHostContext());
  }, [app, isConnected]);

  // The chat app's own colours, fonts and light or dark theme, so the screen
  // looks like part of the chat. styles.css has fallbacks for each of them.
  useHostStyles(app, app?.getHostContext());

  const allowed = isConnected ? app?.getHostCapabilities() : undefined;
  const can = {
    callTools: Boolean(allowed?.serverTools),
    tellModel: Boolean(allowed?.updateModelContext),
    sendMessage: Boolean(allowed?.message),
    openLinks: Boolean(allowed?.openLinks),
  };

  const call = useCallback(
    async <R,>(tool: string, input: Record<string, unknown>, answerShape: z.ZodType<R>, how: { patient?: boolean } = {}): Promise<Answered<R>> => {
      if (!app) return { kind: "problem", why: "not-sent", message: "The screen is not connected to the chat app yet. Try again in a moment." };
      try {
        return read(await app.callServerTool({ name: tool, arguments: input }, how.patient ? { timeout: PATIENT_MS } : undefined), answerShape);
      } catch (failure) {
        // The chat app refused the call, the person did not allow it, the
        // connection dropped, or the answer took too long. From here there is
        // no telling which, nor whether the server got the call.
        return { kind: "problem", why: "no-answer", message: notCompleted(tool, failure) };
      }
    },
    [app],
  );

  const tellModel = useCallback(
    async (words: string): Promise<void> => {
      if (!app || !app.getHostCapabilities()?.updateModelContext) return;
      // Telling the model is a courtesy. If it fails, the screen carries on.
      await app.updateModelContext({ content: [{ type: "text", text: words }] }).catch(() => undefined);
    },
    [app],
  );

  const say = useCallback(
    async (words: string): Promise<boolean> => {
      if (!app) return false;
      try {
        const sent = await app.sendMessage({ role: "user", content: [{ type: "text", text: words }] });
        return !sent.isError;
      } catch {
        return false;
      }
    },
    [app],
  );

  const openLink = useCallback(
    async (url: string): Promise<boolean> => {
      if (!app) return false;
      try {
        return !(await app.openLink({ url })).isError;
      } catch {
        return false;
      }
    },
    [app],
  );

  return {
    arrived,
    connectionProblem: error ? `This screen could not connect to the chat app (${error.message}). The answer in the chat still holds the same information.` : null,
    can,
    call,
    tellModel,
    say,
    openLink,
    insets: context?.safeAreaInsets ?? NO_INSETS,
  };
}
