// What an embedding must look like, whoever made it.
//
// This file uses nothing from the Worker, so the server and the scripts on
// your own computer check embeddings in exactly the same way.

/** How many numbers an embedding has. It is the model's choice, and the database column is made for it: vector(1024). */
export const DIMENSIONS = 1024;

/** The model that makes the embeddings on Cloudflare (Workers AI). */
export const REAL_MODEL = "@cf/baai/bge-m3";

/**
 * The lowest similarity a search accepts with this model. Below it, a
 * passage or a product is not returned at all.
 *
 * The numbers belong to the model: bge-m3 gives two sentences that have
 * nothing to do with each other a similarity of about 0.4. Both were chosen
 * from measurements with the real model (see NOTES.md, "Choosing the
 * threshold", and "npm run eval:retrieval -- --real").
 *
 *   policies  The rule that answers a question scored 0.63 or more, and the
 *             best rule for an off-topic question 0.47 or less. The line is
 *             drawn between the two, so a rule below it is never shown.
 *   products  A one-sentence description is a thin thing to compare with.
 *             The right product scored as low as 0.54, and a wrong one as
 *             high as 0.56, so no line separates them. This one keeps every
 *             right product, and the tool tells the model to read the
 *             descriptions and judge.
 */
export const REAL_THRESHOLDS = { policies: 0.55, products: 0.5 } as const;

/** The most texts sent to the model in one call. */
export const MOST_TEXTS_IN_ONE_CALL = 50;

/**
 * Checks what a model returned, and fails loudly unless it is one embedding
 * for each text, each of exactly 1,024 real numbers.
 *
 * Cloudflare's page for the model does not say how many numbers it returns.
 * If that ever changed, or a call came back cut short, this is where it
 * shows: before a single number is stored or compared.
 */
export function checkedEmbeddings(returned: unknown, texts: number): number[][] {
  if (!Array.isArray(returned) || returned.length !== texts) {
    throw new Error(`The model returned ${Array.isArray(returned) ? returned.length : "no"} embeddings for ${texts} texts.`);
  }
  for (const one of returned) {
    if (!Array.isArray(one) || one.length !== DIMENSIONS) {
      throw new Error(`The model returned an embedding of ${Array.isArray(one) ? one.length : "no"} numbers, not ${DIMENSIONS}.`);
    }
    if (!one.every((number) => typeof number === "number" && Number.isFinite(number))) {
      throw new Error("The model returned an embedding that holds something other than numbers.");
    }
  }
  return returned as number[][];
}

/**
 * An embedding as pgvector reads it: "[0.12,-0.03,...]". It travels to the
 * database as a parameter, like every other value, and the query casts it
 * with ::vector.
 */
export function asVector(embedding: number[]): string {
  return `[${embedding.join(",")}]`;
}
