// The two queries that search by meaning.
//
// They stand in a file of their own, with nothing imported, so that the
// script that measures retrieval on your own computer (scripts/
// retrieval-eval.ts) runs the very same SQL as the server. A measurement of
// some other query would say nothing about this one.
//
// HOW TO READ THEM. "<=>" is pgvector's sign for cosine distance: 0 when two
// embeddings point the same way, 1 when they have nothing in common.
// Similarity is 1 minus that, so higher is closer. $1 is the company, as in
// every query of this project. $2 is the question's embedding, $3 the name of
// the model that made it, and $4 how many rows to return.
//
// SEARCH BY WORDS stands beside them for one case that meaning is poor at:
// a pack size or a code, such as "950g" or "x10". Those are not words with a
// meaning, they are marks to match exactly (see PRODUCT_NAME_SQL).
//
// THE "ORDER BY" IS WRITTEN WITH THE DISTANCE, NEAREST FIRST, ON PURPOSE.
// "order by similarity desc" would return the same rows and read more
// easily. But a vector index can only help a query that orders by the
// distance sign itself, and only when it also has a "limit".

/**
 * The rows a search returns, of the nearest ones the database found: those
 * at or above the threshold. Below it a row is not "less sure". It is not
 * returned at all. The tools and the measuring script both use this one
 * function, so what is measured is what the tools do.
 */
export function closeEnough<Row extends { similarity: number }>(nearest: Row[], threshold: number): Row[] {
  return nearest.filter((row) => row.similarity >= threshold);
}

/** How many passages a search returns at most. */
export const MOST_PASSAGES = 3;
/** How many products a search returns at most. */
export const MOST_PRODUCTS = 5;

/** The passages of one company nearest to a question. */
export const POLICY_SEARCH_SQL = `
  select p.document_id                                as document,
         d.title                                      as title,
         p.line                                       as line,
         p.content                                    as content,
         (1 - (p.embedding <=> $2::vector))::float8   as similarity
  from policy_passages p
  join policy_documents d on d.org_id = p.org_id and d.document_id = p.document_id
  where p.org_id = $1 and p.embedding_model = $3
  order by p.embedding <=> $2::vector
  limit $4`;

/** The products of one company whose descriptions are nearest to a question. */
export const PRODUCT_SEARCH_SQL = `
  select p.name                                                  as name,
         c.name                                                  as category,
         p.list_price::float8                                    as list_price,
         p.description                                           as description,
         (1 - (p.description_embedding <=> $2::vector))::float8  as similarity
  from products p
  join categories c on c.org_id = p.org_id and c.category_id = p.category_id
  where p.org_id = $1 and p.description_embedding_model = $3
  order by p.description_embedding <=> $2::vector
  limit $4`;

/**
 * The words of what a user typed, as the search by name wants them: in small
 * letters, without the punctuation around them, written as a JSON list.
 * "Do you have 950g tea?" gives ["do","you","have","950g","tea"].
 */
export function wordsOf(text: string): string {
  const words = text
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/^[.,;:!?()"']+|[.,;:!?()"']+$/g, ""))
    .filter((word) => word !== "");
  return JSON.stringify(words);
}

/**
 * The products of one company whose NAME holds every one of some words, in
 * any order, capitals aside. $2 is the list of words (see wordsOf), and $3
 * how many rows to return. "950g tea" finds Black Tea 950g.
 *
 * position(a in b) finds one text inside another. Unlike LIKE it has no
 * wildcards, so a "%" or a "_" in what the user typed is only itself.
 */
export const PRODUCT_NAME_SQL = `
  select p.name                       as name,
         c.name                       as category,
         p.list_price::float8         as list_price,
         coalesce(p.description, '')  as description
  from products p
  join categories c on c.org_id = p.org_id and c.category_id = p.category_id
  where p.org_id = $1
    and jsonb_array_length($2::jsonb) > 0
    and not exists (
      select 1 from jsonb_array_elements_text($2::jsonb) as word
      where position(word in lower(p.name)) = 0
    )
  order by p.name
  limit $3`;
