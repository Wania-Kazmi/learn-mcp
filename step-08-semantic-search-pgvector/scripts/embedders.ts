// The two things that can make embeddings for a script on your own computer.
//
//   the real model   bge-m3 on Workers AI, the model the deployed server
//                    asks with. It is reached through wrangler, with the
//                    sign-in that "npx wrangler login" stored. No API token
//                    is written to any file.
//   the stand-in     the one the tests use (src/test-embedder.ts). No
//                    network, no account, the same numbers every time.

import { MOST_TEXTS_IN_ONE_CALL, REAL_MODEL, REAL_THRESHOLDS, checkedEmbeddings } from "../src/embedding-check.ts";
import { TEST_MODEL, TEST_THRESHOLDS, embedForTests } from "../src/test-embedder.ts";
import type { EmbedsTexts } from "./search-data.ts";

/** The model could not be reached, or did not answer with embeddings. */
export class ModelDidNotAnswer extends Error {
  constructor() {
    super("The embeddings model did not answer.");
    this.name = "ModelDidNotAnswer";
  }
}

export type ScriptEmbedder = EmbedsTexts & {
  /** The lowest similarity a search accepts with this model. */
  thresholds: { policies: number; products: number };
  /** Ends the connection to Cloudflare, so the script can finish. */
  close(): Promise<void>;
};

/** The stand-in the tests use. */
export function testEmbedder(): ScriptEmbedder {
  return {
    model: TEST_MODEL,
    thresholds: TEST_THRESHOLDS,
    embed: async (texts) => checkedEmbeddings(embedForTests(texts), texts.length),
    close: async () => {},
  };
}

/** What the script needs of Workers AI. */
type WorkersAi = { run(model: string, input: { text: string[] }): Promise<{ data?: unknown }> };

/** The real model, through wrangler. */
export async function realEmbedder(): Promise<ScriptEmbedder> {
  // wrangler is only loaded when the real model is asked for, so the
  // stand-in needs nothing from Cloudflare at all.
  const { getPlatformProxy } = await import("wrangler");
  const proxy = await getPlatformProxy<{ AI: WorkersAi }>({
    // A config with the AI binding and nothing else (see the file). Like
    // every path in these scripts, it is read from the step's own folder.
    configPath: "scripts/embeddings.wrangler.jsonc",
    persist: false,
  });

  return {
    model: REAL_MODEL,
    thresholds: REAL_THRESHOLDS,
    async embed(texts) {
      const embeddings: number[][] = [];
      for (let start = 0; start < texts.length; start += MOST_TEXTS_IN_ONE_CALL) {
        const batch = texts.slice(start, start + MOST_TEXTS_IN_ONE_CALL);
        let answer: { data?: unknown };
        try {
          answer = await proxy.env.AI.run(REAL_MODEL, { text: batch });
        } catch {
          // The model's own error is not passed on: it can quote the text that was sent.
          throw new ModelDidNotAnswer();
        }
        // The same check as on the server: one embedding for each text, of 1,024 numbers.
        embeddings.push(...checkedEmbeddings(answer?.data, batch.length));
      }
      return embeddings;
    },
    close: () => proxy.dispose(),
  };
}
