-- Migration 0013: a company's policies, and search by meaning.
--
-- A customer's questions are often about their documents, not their tables:
-- "can I give 15% off?", "can opened goods come back?". This migration lets
-- the server find the rule that answers such a question by its MEANING, not
-- by its exact words.
--
-- HOW. A model turns a text into a list of 1,024 numbers, called an
-- embedding. Texts that mean similar things get similar numbers. Each rule
-- of a policy is stored once, as a "passage", beside its embedding. A
-- question is turned into numbers by the same model, and the database
-- returns the passages whose numbers are nearest. pgvector is the Postgres
-- add-on that stores such lists and measures how near they are.
--
-- THE COMPANY SITS ON THE SAME ROW AS THE NUMBERS. A passage's company, its
-- text and its embedding are one row of one table. A search is then one
-- query that names the company first, under the same row-level security as
-- every other table. There is no second store for the numbers, so there is
-- no second place where one company's documents could reach another.

-- pgvector. On Neon the owner of a database may enable it. It is enabled in
-- each database, so this runs on the shared database and on an enterprise
-- company's own.
create extension if not exists vector;

-- A policy document of one company: its discount rules, its returns rules.
create table policy_documents (
  org_id      text        not null check (org_id <> ''),
  -- A short name the company gives the document, such as "discounts". With
  -- the company it is the document's key, so loading "discounts" again
  -- replaces the earlier version.
  document_id text        not null check (document_id ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  -- The name a person reads in a citation, such as "Discount policy".
  title       text        not null check (char_length(title) between 1 and 120),
  -- Who loaded it: the id of an admin, or "operator" for the loading script.
  added_by    text        not null check (added_by <> ''),
  added_at    timestamptz not null default now(),

  primary key (org_id, document_id)
);

-- One rule of one document, with the numbers that stand for its meaning.
create table policy_passages (
  org_id          text         not null check (org_id <> ''),
  document_id     text         not null,
  -- The line of the document the rule starts on, counted from 1. An answer
  -- cites "document, line", so a person can check it in seconds.
  line            integer      not null check (line between 1 and 100000),
  -- The rule itself, as it stands in the document.
  content         text         not null check (char_length(content) between 1 and 1000),
  -- The embedding. The length in brackets must be the model's: 1,024 for
  -- bge-m3. The database refuses a list of any other length.
  embedding       vector(1024) not null,
  -- Which model made the embedding. Numbers from two models cannot be
  -- compared, so a search only reads the rows of the model it asks with.
  embedding_model text         not null check (embedding_model <> ''),
  -- What the embedding was made from: the md5 of the content at that time.
  -- The check below refuses a change to the text that does not change this
  -- note with it. That catches an edit made by mistake. It cannot know
  -- whether the embedding itself was made again: the real guard against a
  -- rule with the wrong numbers is that the server's database user has no
  -- UPDATE on this table at all (see the grants below).
  embedded_of     text         not null,

  primary key (org_id, document_id, line),
  -- The company is part of the key that points at the document, so a passage
  -- can only belong to a document of its own company.
  foreign key (org_id, document_id) references policy_documents (org_id, document_id) on delete cascade,
  constraint policy_passages_embedding_is_of_this_text check (embedded_of = md5(content))
);

comment on table policy_documents is 'A policy document of one company, such as its discount rules. Its rules are in policy_passages.';
comment on table policy_passages is 'One rule of a policy document, with the embedding that search by meaning compares. Each answer cites the document and the line.';
comment on column policy_documents.org_id is 'The company that owns this row.';
comment on column policy_passages.org_id is 'The company that owns this row.';
comment on column policy_passages.line is 'The line of the document the rule starts on, counted from 1.';
comment on column policy_passages.embedding is 'The 1,024 numbers a model made from the content. Search by meaning compares them.';

-- The same lock as every table with company data: on, forced, and one policy
-- that reads the company set for this transaction and nothing else.
alter table policy_documents enable row level security;
alter table policy_documents force row level security;
create policy policy_documents_own_company on policy_documents for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table policy_passages enable row level security;
alter table policy_passages force row level security;
create policy policy_passages_own_company on policy_passages for all to stockroom_server
  using      (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- The server reads them, and an admin's tool call loads a document. Loading
-- one again replaces it, in one transaction: the old document is deleted,
-- which takes its passages with it ("on delete cascade" above), and the new
-- one is added. So the server may delete a DOCUMENT, and never a single
-- passage. There is NO UPDATE at all: a rule is never edited in place, which
-- would leave it with the embedding of its old text.
grant select, insert, delete on policy_documents to stockroom_server;
grant select, insert on policy_passages to stockroom_server;

-- TRUNCATE ignores row-level security, so the owner gives up its own right
-- to it here too (see migration 0007).
revoke truncate on policy_documents, policy_passages from current_user;

-- Products get a description, so that a product can be found by what it is
-- for ("something to wash clothes with"), and an embedding of it.
alter table products
  add column description                 text check (description is null or char_length(description) between 1 and 300),
  add column description_embedding       vector(1024),
  add column description_embedding_model text,
  add column description_embedded_of     text,
  -- The three go together: a description either has been embedded, by a
  -- named model, from its present text, or it has not been embedded at all.
  --
  -- Each "is not null" is written out on purpose. A check passes when its
  -- answer is "unknown", and a comparison with an empty value is unknown. So
  -- without them an embedding with no model beside it would slip through.
  add constraint products_description_embedding_is_whole check (
    (description_embedding is null and description_embedding_model is null and description_embedded_of is null)
    or (
      description is not null
      and description_embedding is not null
      and description_embedding_model is not null and description_embedding_model <> ''
      and description_embedded_of is not null and description_embedded_of = md5(description)
    )
  );

comment on column products.description is 'One sentence about what the product is and what it is for.';
comment on column products.description_embedding is 'The embedding of the description, for finding a product by meaning. Empty until the catalogue is embedded.';

-- The server may read these columns already: it reads the whole products
-- table (migration 0007), and it still may not write any of it.

-- A description for each product of the sample company. The embeddings are
-- not here: they depend on the model, and "npm run embed" makes them.
update products as p
set description = d.description
from (values
  ('Banaspati Ghee 2.5kg',   'Vegetable ghee in a 2.5 kg tin, for frying, parathas and sweets.'),
  ('Basmati Rice 5kg',       'Long-grain basmati rice in a 5 kg bag, for biryani, pulao and everyday meals.'),
  ('Biryani Masala x12',     'A box of twelve packets of mixed spices for cooking biryani.'),
  ('Black Tea 950g',         'Loose black tea leaves in a 950 g pack, for making strong milk tea.'),
  ('Cooking Oil 5L',         'Refined cooking oil in a 5 litre can, for frying and everyday cooking.'),
  ('Daal Chana 1kg',         'Split chickpea lentils in a 1 kg pack, a staple for daal and curries.'),
  ('Dish Soap 1L',           'Liquid soap in a 1 litre bottle, for washing dishes and kitchen utensils by hand.'),
  ('Green Tea 100 Bags',     'A box of 100 green tea bags, a light hot drink taken without milk.'),
  ('Laundry Detergent 3kg',  'Washing powder in a 3 kg bag, for cleaning clothes by hand or in a machine.'),
  ('Mango Juice 1L x12',     'A carton of twelve 1 litre packs of mango juice, a sweet cold drink for guests and children.'),
  ('Matchboxes x10',         'A pack of ten boxes of safety matches, for lighting stoves and candles.'),
  ('Red Chilli Powder 400g', 'Ground red chilli in a 400 g pack, to make food hot and spicy.'),
  ('Sugar 5kg',              'White sugar in a 5 kg bag, for sweetening tea, desserts and baking.'),
  ('Turmeric Powder 400g',   'Ground turmeric in a 400 g pack, a yellow spice for curries and rice.'),
  ('Wheat Flour 10kg',       'Whole wheat flour in a 10 kg bag, for making roti, naan and paratha.')
) as d (name, description)
where p.org_id = 'demo' and p.name = d.name;
