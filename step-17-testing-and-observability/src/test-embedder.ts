// A stand-in for the embeddings model, for the tests.
//
// IT IS NOT A MODEL. It knows nothing about meaning. It reads the words of a
// text, swaps some of them for a word they stand for, from the short list
// below, and counts what is left. "Send it back" and "returned" land on the
// same word, "return", so the two texts get similar numbers. A word that is
// not on the list only matches itself.
//
// WHY IT EXISTS. The real model runs on Cloudflare's network. A test must
// run with no network and no account, and must give the same numbers every
// time. This does both. It proves the wiring: that a question is embedded,
// that the database compares it with one company's passages only, that the
// threshold is applied, that a citation comes back. It proves nothing about
// how good the real model is. That is measured with the real model, by
// "npm run eval:retrieval -- --real".
//
// It uses nothing from the Worker, so the scripts on your own computer can
// use it too.

/** The name stored beside every embedding this stand-in makes. A search only reads rows of its own model. */
export const TEST_MODEL = "test-lexicon-v1";

/**
 * The lowest similarity a search accepts with this stand-in. Its numbers run
 * lower than a real model's, so its lines are lower too. The two differ, as
 * the real model's do, so that a test notices a tool that reads the wrong one.
 */
export const TEST_THRESHOLDS = { policies: 0.3, products: 0.25 } as const;

/** As many numbers as the real model gives, so the same column holds either. */
const DIMENSIONS = 1024;

/** Words that carry no subject. They are left out. */
const LEFT_OUT = new Set(
  `a an the is are was were be been it its this that these those there here of to on in for and or but nor so as at by from with
   do does did done can could may might must shall should will would i we you they he she my our your their them me us
   what which who whom whose when where why how if then than too very also just still now not no yes any every each all some
   have has had having get gets got go goes going want wants wanted need needs up down out over under more most less least
   many much few one two three four five six seven eight nine ten per about into onto upon between during after`.split(/\s+/),
);

/**
 * The short list: a word, and the word it stands for. Only what the sample
 * policies, the sample products and the question set need is here.
 */
const STANDS_FOR: Record<string, string> = {
  // discounts
  discounts: "discount", price: "discount", cheaper: "discount", reduction: "discount", off: "discount",
  // asking nobody
  asking: "unasked", anyone: "unasked", alone: "unasked", myself: "unasked", own: "unasked",
  boss: "manager", approval: "manager", approves: "manager", approve: "manager", director: "manager",
  // returns
  return: "return", returns: "return", returned: "return", back: "return", send: "return", sent: "return",
  refund: "refund", refunded: "refund", money: "refund", cash: "refund",
  // the state of the goods
  broken: "damaged", faulty: "damaged", damage: "damaged", arrived: "delivery", delivered: "delivery",
  carton: "goods", items: "goods", item: "goods", stock: "goods",
  // paying
  pays: "pay", paid: "pay", paying: "pay", payment: "pay", payments: "pay", covers: "pay",
  shipping: "transport", freight: "transport",
  invoices: "invoice", bill: "invoice",
  long: "days", day: "days", weeks: "days", week: "days", month: "days", months: "days",
  overdue: "late", unpaid: "late",
  advance: "advance", before: "advance", upfront: "advance",
  // customers
  customers: "customer", buyer: "customer", buyers: "customer", shop: "customer", shops: "customer",
  first: "new", time: "new",
  orders: "order", ordering: "order",
  // products, by what they are for
  wash: "washing", washes: "washing", cleaning: "washing", clean: "washing", laundry: "washing",
  clothes: "clothes", clothing: "clothes",
  fry: "frying", fried: "frying", cook: "cooking", cooks: "cooking",
  drinks: "drink", beverage: "drink", juice: "drink", tea: "drink",
  bake: "baking", bread: "roti", flatbread: "roti", naan: "roti", paratha: "roti",
  spicy: "spice", spices: "spice", chilli: "spice", masala: "spice",
  sweet: "sugar", sweeten: "sugar", sweetening: "sugar",
  fire: "lighting", stove: "lighting", stoves: "lighting", candle: "lighting", candles: "lighting", matches: "lighting",
};

/** The words of a text that carry its subject, each swapped for what it stands for. */
function subjectWords(text: string): string[] {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  // Numbers are dropped on purpose. An embedding does not tell 15% from 25%
  // either: see the note on amounts in search_sales_policy.
  return words.filter((word) => !LEFT_OUT.has(word)).map((word) => STANDS_FOR[word] ?? word);
}

/**
 * Each word is spread over this many places in the list of numbers. With one
 * place for each word, two different words would now and then land on the
 * same place by chance and look like a match. Spread over four places, with
 * a plus or a minus on each, such a chance meeting hardly counts.
 */
const PLACES_FOR_A_WORD = 4;

/** The places of a word in the list of numbers, each with its sign. The same word always gets the same ones. */
function placesOf(word: string): { place: number; sign: 1 | -1 }[] {
  const places: { place: number; sign: 1 | -1 }[] = [];
  for (let turn = 0; turn < PLACES_FOR_A_WORD; turn++) {
    // FNV-1a, a small well-known way to turn text into a number, started differently for each place.
    let hash = (0x811c9dc5 ^ turn) >>> 0;
    hash = Math.imul(hash, 0x01000193);
    for (let i = 0; i < word.length; i++) {
      hash ^= word.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    // A last stir, so that words that differ in one letter end up far apart.
    hash ^= hash >>> 16;
    hash = Math.imul(hash, 0x85ebca6b);
    hash ^= hash >>> 13;
    hash = Math.imul(hash, 0xc2b2ae35);
    hash ^= hash >>> 16;
    const number = hash >>> 0;
    places.push({ place: number % DIMENSIONS, sign: (number >>> 20) % 2 === 0 ? 1 : -1 });
  }
  return places;
}

/** The stand-in embedding of one text: 1,024 numbers, of length 1 like the real model's. */
function embedOne(text: string): number[] {
  const numbers = new Array<number>(DIMENSIONS).fill(0);
  // Each subject word counts once, however often it is said.
  for (const word of new Set(subjectWords(text))) {
    for (const { place, sign } of placesOf(word)) numbers[place] = (numbers[place] ?? 0) + sign;
  }

  const length = Math.sqrt(numbers.reduce((sum, n) => sum + n * n, 0));
  // A text with no subject word at all still needs a direction, or cosine
  // distance would divide by zero. It gets one of its own, far from all else.
  if (length === 0) {
    numbers[0] = 1;
    return numbers;
  }
  return numbers.map((n) => n / length);
}

/** The stand-in embeddings of several texts, in the same order. */
export function embedForTests(texts: string[]): number[][] {
  return texts.map(embedOne);
}
