// What a company needs before it can be searched by meaning: its sales
// policies, split into passages, and an embedding for every passage and
// every product description.
//
// "npm run embed" loads this into Neon with the real model. The tests and
// the retrieval measurement load it into a Postgres of their own. All three
// use this one file, so they split, embed and store in exactly the same way.

import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { asVector } from "../src/embedding-check.ts";
import { type Passage, splitIntoPassages } from "../src/policy-text.ts";
import type { MigrationDatabase } from "./migrations.ts";

/** The sample policies: one folder of documents for each set (see policies/). */
export const POLICY_SETS = ["standard", "strict"] as const;
export type PolicySet = (typeof POLICY_SETS)[number];

/** Something that turns texts into embeddings, and the name it stores beside them. */
export type EmbedsTexts = {
  model: string;
  /** Returns one embedding for each text, in the same order. */
  embed(texts: string[]): Promise<number[][]>;
};

/** One policy document, split into its rules. */
export type PolicyFile = { id: string; title: string; passages: Passage[] };

/** Reads one set of sample policies, each file split into one passage for each rule. */
export function readPolicySet(set: PolicySet): PolicyFile[] {
  const folder = join("policies", set);
  return readdirSync(folder)
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => {
      const text = readFileSync(join(folder, name), "utf8");
      const split = splitIntoPassages(text);
      if ("problem" in split) throw new Error(`${join(folder, name)}: ${split.problem}`);
      const id = name.replace(/\.md$/, "");
      // The title is the document's first heading, such as "# Discount policy".
      const title = /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? id;
      return { id, title, passages: split.passages };
    });
}

/** What was loaded for a company. */
export type Prepared = {
  documents: number;
  passages: number;
  /** Products whose description got an embedding in this run. */
  productsEmbedded: number;
  /** Products that have no description, so they cannot be found by meaning. */
  productsWithoutDescription: number;
};

const INSERT_PASSAGES = `
  insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model, embedded_of)
  select $1, $2, r.line, r.content, r.embedding::vector, $4, md5(r.content)
  from jsonb_to_recordset($3::jsonb) as r(line int, content text, embedding text)`;

/**
 * "embedded_of" is the md5 of the text the embedding was really made from,
 * worked out by this script from what it sent to the model. The row is only
 * updated while its description is still that text. So a description that
 * somebody changed in the moment between reading it and storing its
 * embedding keeps no embedding, and gets one on the next run.
 */
const EMBED_PRODUCTS = `
  update products p
  set description_embedding = r.embedding::vector,
      description_embedding_model = $3,
      description_embedded_of = r.embedded_of
  from jsonb_to_recordset($2::jsonb) as r(product_id int, embedding text, embedded_of text)
  where p.org_id = $1 and p.product_id = r.product_id and md5(p.description) = r.embedded_of
  returning p.product_id`;

/**
 * Loads one set of policies for a company, and gives every product
 * description of the company an embedding from the same model.
 *
 * It runs as the owner of the database. Loading a document again replaces
 * it, so running this twice changes nothing more. Everything is stored in
 * one transaction: a search never finds half a document.
 */
export async function prepareCompany(db: MigrationDatabase, orgId: string, set: PolicySet, embedder: EmbedsTexts): Promise<Prepared> {
  const documents = readPolicySet(set);
  const rules = documents.flatMap((document) => document.passages);

  // The products whose description has no embedding from this model yet.
  const waiting = (
    await db.query(
      `select product_id, description from products
       where org_id = $1 and description is not null and description_embedding_model is distinct from $2
       order by product_id`,
      [orgId, embedder.model],
    )
  ).rows as { product_id: number; description: string }[];
  const without = (await db.query("select count(*)::int as n from products where org_id = $1 and description is null", [orgId])).rows as { n: number }[];

  // The embeddings are made first, with no transaction open.
  const embeddings = await embedder.embed([...rules.map((rule) => rule.content), ...waiting.map((product) => product.description)]);
  let next = 0;
  const nextEmbedding = (): string => {
    const embedding = embeddings[next++];
    if (!embedding) throw new Error("The model returned fewer embeddings than texts.");
    return asVector(embedding);
  };

  let productsEmbedded = 0;
  await db.exec("begin");
  try {
    for (const document of documents) {
      // Deleting the document takes its passages with it (see migration 0013).
      await db.query("delete from policy_documents where org_id = $1 and document_id = $2", [orgId, document.id]);
      await db.query("insert into policy_documents (org_id, document_id, title, added_by) values ($1, $2, $3, 'operator')", [orgId, document.id, document.title]);
      const passages = document.passages.map((passage) => ({ ...passage, embedding: nextEmbedding() }));
      await db.query(INSERT_PASSAGES, [orgId, document.id, JSON.stringify(passages), embedder.model]);
    }
    if (waiting.length > 0) {
      const made = waiting.map((product) => ({ product_id: product.product_id, embedding: nextEmbedding(), embedded_of: createHash("md5").update(product.description).digest("hex") }));
      productsEmbedded = (await db.query(EMBED_PRODUCTS, [orgId, JSON.stringify(made), embedder.model])).rows.length;
    }
    await db.exec("commit");
  } catch (error) {
    await db.exec("rollback");
    throw error;
  }

  return { documents: documents.length, passages: rules.length, productsEmbedded, productsWithoutDescription: Number(without[0]?.n ?? 0) };
}
