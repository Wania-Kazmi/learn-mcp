// Turning text into embeddings.
//
// An embedding is a list of 1,024 numbers that a model makes from a text.
// Texts that mean similar things get similar numbers, and search by meaning
// compares those numbers (see policies.ts).
//
// THE QUESTION AND THE PASSAGES MUST COME FROM THE SAME MODEL. Each model has
// its own way of placing meaning in numbers. Numbers from one model, compared
// with numbers from another, compare nothing. So every stored embedding
// carries the name of the model that made it, and a search only reads the
// rows of the model it asks with.
//
// On Cloudflare the model is bge-m3, reached through the AI binding. The
// tests use a stand-in that needs no network (see test-embedder.ts).

import { env } from "cloudflare:workers";
import { inSpan } from "./spans";
import { MOST_TEXTS_IN_ONE_CALL, REAL_MODEL, REAL_THRESHOLDS, checkedEmbeddings } from "./embedding-check";
import { ServerFault } from "./failures";
import { TEST_MODEL, TEST_THRESHOLDS, embedForTests } from "./test-embedder";

/** The model could not be reached, or what it returned is not embeddings. */
export class EmbeddingFailed extends ServerFault {
  constructor(message: string) {
    super(message);
    this.name = "EmbeddingFailed";
  }
}

/**
 * The search cannot work until the operator has done something: the data was
 * embedded by another model, or not at all. The message is written for the
 * model to read. It is thrown, not returned, so that the log line says
 * "failed" and the operator sees it.
 */
export class SearchNotReady extends ServerFault {
  constructor(message: string) {
    super(message);
    this.name = "SearchNotReady";
  }
}

/** The message for a search that failed: its own, when it has one for the model. */
export function searchFailure(error: unknown): string | null {
  if (error instanceof SearchNotReady) return error.message;
  if (error instanceof EmbeddingFailed) return NO_EMBEDDINGS;
  return null;
}

/** What the model is told when the embeddings could not be made. It says what was and was not done. */
export const NO_EMBEDDINGS =
  "The search by meaning is not available right now: the model that reads the text did not answer. Nothing was changed. Try again in a moment. If it keeps failing, tell the user that the search is not available, and do not answer from memory.";

/** Something that turns texts into embeddings, with the name it stores beside them and where it draws the line. */
export type Embedder = {
  model: string;
  /** The lowest similarity a search accepts with this model. Below it, nothing is returned. */
  thresholds: { policies: number; products: number };
  /** Returns one embedding for each text, in the same order. */
  embed(texts: string[]): Promise<number[][]>;
};

/** The embedder for this request: the real model, or the stand-in when EMBEDDINGS says "test". */
export function embedder(): Embedder {
  if (env.EMBEDDINGS === "test") {
    return { model: TEST_MODEL, thresholds: TEST_THRESHOLDS, embed: async (texts) => checked(embedForTests(texts), texts.length) };
  }
  // A span for each call to the model (step 17): Cloudflare's traces do not show Workers AI by itself. The texts are never put on it.
  return realEmbedder((texts) => inSpan("workers ai embed", { "gen_ai.request.model": REAL_MODEL, "stockroom.texts": texts.length }, () => env.AI.run(REAL_MODEL, { text: texts })));
}

/** Asks the model for the embeddings of some texts, and returns its answer as it came. */
type AskTheModel = (texts: string[]) => Promise<unknown>;

/**
 * The real model. How it is reached is handed in, so a test can put a model
 * in its place that fails, or that returns the wrong number of numbers.
 */
export function realEmbedder(ask: AskTheModel): Embedder {
  return {
    model: REAL_MODEL,
    thresholds: REAL_THRESHOLDS,
    async embed(texts) {
      const embeddings: number[][] = [];
      // The model takes a list of texts in one call. A long list goes in several.
      for (let start = 0; start < texts.length; start += MOST_TEXTS_IN_ONE_CALL) {
        const batch = texts.slice(start, start + MOST_TEXTS_IN_ONE_CALL);
        let answer: unknown;
        try {
          answer = await ask(batch);
        } catch {
          // The model's own error may quote the text that was sent. It is not passed on.
          throw new EmbeddingFailed("The embeddings model did not answer.");
        }
        const data = typeof answer === "object" && answer !== null ? (answer as { data?: unknown }).data : undefined;
        embeddings.push(...checked(data, batch.length));
      }
      return embeddings;
    },
  };
}

/** The check from embedding-check.ts, reported as a failure of the embeddings. */
function checked(returned: unknown, texts: number): number[][] {
  try {
    return checkedEmbeddings(returned, texts);
  } catch (error) {
    throw new EmbeddingFailed(error instanceof Error ? error.message : "The model returned something that is not embeddings.");
  }
}
