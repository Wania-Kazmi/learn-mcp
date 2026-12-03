// Embeddings: the check every embedding must pass, the stand-in the tests
// use, and what happens when the real model fails or answers wrongly.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { EmbeddingFailed, embedder, realEmbedder } from "../src/embed";
import { DIMENSIONS, MOST_TEXTS_IN_ONE_CALL, REAL_MODEL, REAL_THRESHOLDS, asVector, checkedEmbeddings } from "../src/embedding-check";
import { TEST_MODEL, TEST_THRESHOLDS, embedForTests } from "../src/test-embedder";

/** A list of that many numbers. */
const numbers = (length: number, value = 0.5): number[] => new Array<number>(length).fill(value);
/** How alike two embeddings of length 1 are: 1 for the same direction, 0 for nothing in common. */
const similarity = (a: number[], b: number[]): number => a.reduce((sum, number, index) => sum + number * (b[index] ?? 0), 0);
const embed = (text: string): number[] => embedForTests([text])[0] ?? [];

describe("the check every embedding must pass", () => {
  it("accepts one embedding of 1,024 numbers for each text", () => {
    expect(DIMENSIONS).toBe(1024);
    const two = [numbers(1024), numbers(1024, -0.25)];
    expect(checkedEmbeddings(two, 2)).toBe(two);
    expect(checkedEmbeddings([], 0)).toEqual([]);
  });

  it("fails loudly on an embedding of any other length", () => {
    for (const length of [0, 1, 384, 768, 1023, 1025, 1536, 4096]) {
      expect(() => checkedEmbeddings([numbers(length)], 1), String(length)).toThrow(`The model returned an embedding of ${length} numbers, not 1024.`);
    }
    // One wrong among many right is enough.
    expect(() => checkedEmbeddings([numbers(1024), numbers(1024), numbers(1023)], 3)).toThrow("1023 numbers, not 1024");
  });

  it("fails loudly when the model returned more or fewer embeddings than texts", () => {
    expect(() => checkedEmbeddings([numbers(1024)], 2)).toThrow("The model returned 1 embeddings for 2 texts.");
    expect(() => checkedEmbeddings([numbers(1024), numbers(1024)], 1)).toThrow("The model returned 2 embeddings for 1 texts.");
    expect(() => checkedEmbeddings([], 1)).toThrow("The model returned 0 embeddings for 1 texts.");
  });

  it("fails loudly on anything that is not a list of lists of real numbers", () => {
    for (const returned of [undefined, null, "embeddings", 1024, { data: [] }]) {
      expect(() => checkedEmbeddings(returned, 1), JSON.stringify(returned)).toThrow("The model returned no embeddings for 1 texts.");
    }
    expect(() => checkedEmbeddings([null], 1)).toThrow("an embedding of no numbers, not 1024");
    expect(() => checkedEmbeddings(["x".repeat(1024)], 1)).toThrow("an embedding of no numbers, not 1024");
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, "0.5", null, undefined]) {
      const embedding: unknown[] = numbers(1024);
      embedding[512] = bad;
      expect(() => checkedEmbeddings([embedding], 1), String(bad)).toThrow("The model returned an embedding that holds something other than numbers.");
    }
  });

  it("writes an embedding the way pgvector reads it", () => {
    expect(asVector([0.5, -0.25, 0, 1])).toBe("[0.5,-0.25,0,1]");
  });
});

describe("the stand-in embedder of the tests", () => {
  it("is what the tests run with, under its own name and its own line", () => {
    expect(env.EMBEDDINGS).toBe("test");
    const using = embedder();
    expect(using.model).toBe(TEST_MODEL);
    expect(using.model).toBe("test-lexicon-v1");
    expect(using.thresholds).toEqual(TEST_THRESHOLDS);
    // A line for the policies and another for the products, as the real model has.
    expect(TEST_THRESHOLDS).toEqual({ policies: 0.3, products: 0.25 });
  });

  it("gives 1,024 numbers of length 1, and the same numbers every time", async () => {
    const texts = ["A salesperson may give a discount of up to 15%.", "Goods that arrive damaged are replaced.", ""];
    const once = await embedder().embed(texts);
    expect(once).toEqual(await embedder().embed(texts));
    expect(once).toEqual(embedForTests(texts));
    for (const embedding of once) {
      expect(embedding).toHaveLength(1024);
      expect(similarity(embedding, embedding)).toBeCloseTo(1, 10);
    }
  });

  it("puts texts about the same thing close together, and others far apart", () => {
    const question = embed("Can a shop send the goods back?");
    expect(similarity(question, embed("Goods may be returned within 14 days."))).toBeGreaterThan(0.3);
    expect(similarity(question, embed("Invoices are due within 30 days."))).toBeLessThan(0.3);
    // Words that are not on its short list only match themselves.
    expect(similarity(embed("zebra"), embed("zebra"))).toBeCloseTo(1, 10);
    expect(similarity(embed("zebra"), embed("giraffe"))).toBe(0);
  });

  it("does not tell one amount from another, as a real model hardly does", () => {
    expect(embed("A discount of up to 15% is allowed.")).toEqual(embed("A discount of up to 25% is allowed."));
  });
});

describe("the real model", () => {
  /** A model that answers as Workers AI does, with whatever embeddings it is told to. */
  const answering = (make: (texts: string[]) => unknown) => {
    const calls: string[][] = [];
    const using = realEmbedder(async (texts) => {
      calls.push(texts);
      return { shape: [texts.length, 1024], data: make(texts), pooling: "cls" };
    });
    return { using, calls };
  };

  it("is bge-m3, with the thresholds that were measured for it", () => {
    const { using } = answering(() => []);
    expect(using.model).toBe(REAL_MODEL);
    expect(using.model).toBe("@cf/baai/bge-m3");
    expect(using.thresholds).toEqual(REAL_THRESHOLDS);
    expect(REAL_THRESHOLDS).toEqual({ policies: 0.55, products: 0.5 });
  });

  it("returns one embedding for each text, in the same order", async () => {
    const { using, calls } = answering((texts) => texts.map((text) => numbers(1024, text.length)));
    const made = await using.embed(["a", "bbb", "cc"]);
    expect(made.map((embedding) => embedding[0])).toEqual([1, 3, 2]);
    expect(calls).toEqual([["a", "bbb", "cc"]]);
  });

  it("sends a long list in several calls, and keeps the order", async () => {
    const { using, calls } = answering((texts) => texts.map((text) => numbers(1024, Number(text))));
    const texts = Array.from({ length: MOST_TEXTS_IN_ONE_CALL * 2 + 7 }, (_, index) => String(index));
    const made = await using.embed(texts);

    expect(calls.map((call) => call.length)).toEqual([50, 50, 7]);
    expect(made.map((embedding) => embedding[0])).toEqual(texts.map(Number));
  });

  it("fails loudly unless every embedding has 1,024 numbers", async () => {
    for (const length of [768, 1023, 1025]) {
      const { using } = answering((texts) => texts.map(() => numbers(length)));
      await expect(using.embed(["a rule"]), String(length)).rejects.toThrow(EmbeddingFailed);
      await expect(using.embed(["a rule"]), String(length)).rejects.toThrow(`${length} numbers, not 1024`);
    }
    // One short embedding in the second call fails the whole list: nothing is half-made.
    let call = 0;
    const { using } = answering((texts) => texts.map(() => numbers(++call > 50 ? 1000 : 1024)));
    await expect(using.embed(Array.from({ length: 60 }, () => "a rule"))).rejects.toThrow("1000 numbers, not 1024");
  });

  it("fails when the model answers with fewer embeddings than texts, or with something else", async () => {
    await expect(answering(() => [numbers(1024)]).using.embed(["one", "two"])).rejects.toThrow("The model returned 1 embeddings for 2 texts.");
    for (const answer of [undefined, null, "busy", { error: "rate limited" }, { data: null }, { data: "none" }]) {
      const using = realEmbedder(async () => answer);
      await expect(using.embed(["a rule"]), JSON.stringify(answer)).rejects.toThrow(EmbeddingFailed);
    }
  });

  it("does not pass on the model's own error, which could quote the text that was sent", async () => {
    const using = realEmbedder(async (texts) => {
      throw new Error(`3040: capacity exceeded while embedding "${texts[0]}"`);
    });
    const failure = await using.embed(["our secret discount rule"]).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(EmbeddingFailed);
    expect((failure as Error).message).toBe("The embeddings model did not answer.");
    expect((failure as Error).message).not.toContain("secret");
  });
});
