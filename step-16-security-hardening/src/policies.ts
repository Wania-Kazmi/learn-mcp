// A company's policies and catalogue, searched by meaning.
//
// HOW A SEARCH WORKS. The question has been turned into an embedding (see
// embed.ts). The database compares it with the embedding of every passage of
// ONE company and returns the nearest. "<=>" is pgvector's sign for cosine
// distance: 0 when two embeddings point the same way, 1 when they have
// nothing in common. Similarity is 1 minus that, so higher is closer.
//
// EVERY QUERY HERE NAMES THE COMPANY FIRST, AS $1, like every other query in
// this project, and runs inside forTenant, under row-level security. The
// company, the text and the embedding are one row of one table. There is no
// second store of embeddings, so there is no other place to guard.
//
// The search queries themselves are in search-sql.ts. The queries that store
// a document, and the ones that find out why a search found nothing, are here.

import type { Database } from "./db";
import { ServerFault } from "./failures";
import { MOST_PASSAGES, MOST_PRODUCTS, POLICY_SEARCH_SQL, PRODUCT_NAME_SQL, PRODUCT_SEARCH_SQL, wordsOf } from "./search-sql";

/** How many policy documents a company may keep. */
export const MOST_DOCUMENTS = 30;

/** Which models the company's passages were embedded with, and how many passages each. */
export const POLICY_MODELS_SQL = `
  select embedding_model as model, count(*)::int as passages
  from policy_passages
  where org_id = $1
  group by embedding_model
  order by embedding_model`;

/** How many documents the company has, not counting the one about to be loaded again. */
export const COUNT_DOCUMENTS_SQL = `
  select count(*)::int as documents
  from policy_documents
  where org_id = $1 and document_id <> $2`;

/** One document of the company, by its id: its title, and how many rules it holds (step 16, for its confirmation). */
export const DOCUMENT_SQL = `
  select d.title,
         (select count(*)::int from policy_passages p where p.org_id = d.org_id and p.document_id = d.document_id) as passages,
         to_char(d.added_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as added_at
  from policy_documents d
  where d.org_id = $1 and d.document_id = $2`;

/** Removes a document. Its passages go with it (see "on delete cascade" in migration 0013). */
export const DELETE_DOCUMENT_SQL = `
  delete from policy_documents
  where org_id = $1 and document_id = $2
  returning document_id`;

export const INSERT_DOCUMENT_SQL = `
  insert into policy_documents (org_id, document_id, title, added_by)
  values ($1, $2, $3, $4)
  returning document_id`;

/**
 * Adds the passages of a document, each with its embedding. $3 is the list
 * of passages, written as JSON. "embedded_of" is worked out here, by the
 * database, from the very text that is stored.
 */
export const INSERT_PASSAGES_SQL = `
  insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model, embedded_of)
  select $1, $2, r.line, r.content, r.embedding::vector, $4, md5(r.content)
  from jsonb_to_recordset($3::jsonb) as r(line int, content text, embedding text)
  returning line`;

/** Which models the company's product descriptions were embedded with. An empty model means "not embedded yet". */
export const PRODUCT_MODELS_SQL = `
  select coalesce(description_embedding_model, '') as model, count(*)::int as products
  from products
  where org_id = $1
  group by 1
  order by 1`;

/** Every query in this file, by name (see ORDER_QUERIES in orders.ts). */
export const POLICY_QUERIES = {
  POLICY_SEARCH_SQL,
  POLICY_MODELS_SQL,
  COUNT_DOCUMENTS_SQL,
  DOCUMENT_SQL,
  DELETE_DOCUMENT_SQL,
  INSERT_DOCUMENT_SQL,
  INSERT_PASSAGES_SQL,
  PRODUCT_SEARCH_SQL,
  PRODUCT_NAME_SQL,
  PRODUCT_MODELS_SQL,
};

/** A passage that a search found, with where it stands and how close it is. */
export type FoundPassage = {
  document: string;
  title: string;
  line: number;
  content: string;
  similarity: number;
};

/** A product that a search found by the meaning of its description. */
export type FoundProduct = {
  name: string;
  category: string;
  list_price: number;
  description: string;
  similarity: number;
};

/** A product that a search found by the words in its name. */
export type NamedProduct = Omit<FoundProduct, "similarity">;

/**
 * A similarity as it is shown: two decimals are plenty, and keep a reply
 * short. The threshold is compared with the number as the database gave it,
 * before this rounding, so 0.546 does not pass a line drawn at 0.55.
 */
export const shown = (similarity: number): number => Math.round(similarity * 100) / 100;

/** The company's passages nearest to a question, nearest first. */
export async function nearestPassages(db: Database, orgId: string, question: string, model: string): Promise<FoundPassage[]> {
  const { rows } = await db(POLICY_SEARCH_SQL, [orgId, question, model, MOST_PASSAGES]);
  return rows.map((row) => ({
    document: String(row.document),
    title: String(row.title),
    line: Number(row.line),
    content: String(row.content),
    similarity: Number(row.similarity),
  }));
}

/** The company's products nearest to a question, nearest first. */
export async function nearestProducts(db: Database, orgId: string, question: string, model: string): Promise<FoundProduct[]> {
  const { rows } = await db(PRODUCT_SEARCH_SQL, [orgId, question, model, MOST_PRODUCTS]);
  return rows.map((row) => ({
    name: String(row.name),
    category: String(row.category),
    list_price: Number(row.list_price),
    description: String(row.description),
    similarity: Number(row.similarity),
  }));
}

/** The company's products whose name holds every word of some text, in the order of their names. */
export async function productsNamed(db: Database, orgId: string, text: string): Promise<NamedProduct[]> {
  const { rows } = await db(PRODUCT_NAME_SQL, [orgId, wordsOf(text), MOST_PRODUCTS]);
  return rows.map((row) => ({
    name: String(row.name),
    category: String(row.category),
    list_price: Number(row.list_price),
    description: String(row.description),
  }));
}

/** What has been embedded for a company, by model. */
export type Embedded = { model: string; count: number }[];

/** The models the company's passages were embedded with. Empty when it has no passages. */
export async function modelsOfPassages(db: Database, orgId: string): Promise<Embedded> {
  const { rows } = await db(POLICY_MODELS_SQL, [orgId]);
  return rows.map((row) => ({ model: String(row.model), count: Number(row.passages) }));
}

/** The models the company's products were embedded with. A model of "" counts the products not embedded yet. */
export async function modelsOfProducts(db: Database, orgId: string): Promise<Embedded> {
  const { rows } = await db(PRODUCT_MODELS_SQL, [orgId]);
  return rows.map((row) => ({ model: String(row.model), count: Number(row.products) }));
}

/** A document ready to be stored: its rules, each with its embedding already made. */
export type DocumentToStore = {
  id: string;
  title: string;
  model: string;
  /** Each embedding as pgvector reads it (see asVector in embedding-check.ts). */
  passages: { line: number; content: string; embedding: string }[];
};

export type StoreOutcome = { replaced: boolean; passages: number } | { problem: string };

/**
 * Stores a document with its passages, in place of the earlier version of
 * the same document if there is one.
 *
 * It must run inside a write transaction (see forTenant). The old version
 * goes and the new one arrives together, or neither does: there is never a
 * moment when a search finds half a document, or two versions of one rule.
 */
/** The company's document with this id, or null when it has none. */
export async function documentOf(db: Database, orgId: string, documentId: string): Promise<{ title: string; passages: number; addedAt: string } | null> {
  const row = (await db(DOCUMENT_SQL, [orgId, documentId])).rows[0];
  return row ? { title: String(row.title), passages: Number(row.passages), addedAt: String(row.added_at) } : null;
}

export async function storeDocument(db: Database, orgId: string, userId: string, document: DocumentToStore): Promise<StoreOutcome> {
  const others = Number((await db(COUNT_DOCUMENTS_SQL, [orgId, document.id])).rows[0]?.documents);
  if (others >= MOST_DOCUMENTS) {
    return {
      problem: `Your company already has ${MOST_DOCUMENTS} policy documents, which is the most allowed. Load this text under the name of a document it replaces.`,
    };
  }

  const replaced = (await db(DELETE_DOCUMENT_SQL, [orgId, document.id])).rows.length > 0;
  await db(INSERT_DOCUMENT_SQL, [orgId, document.id, document.title, userId]);
  const stored = (await db(INSERT_PASSAGES_SQL, [orgId, document.id, JSON.stringify(document.passages), document.model])).rows.length;

  // Every rule must have been stored. If one was not, stop: throwing here
  // undoes the whole transaction, the earlier version included.
  if (stored !== document.passages.length) throw new ServerFault("A passage of the document could not be stored.");
  return { replaced, passages: stored };
}
