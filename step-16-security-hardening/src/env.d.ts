// A setting the Worker reads that is not in wrangler.jsonc.

declare global {
  namespace Cloudflare {
    interface Env {
      /**
       * "test" selects the stand-in embedder that needs no network (see
       * test-embedder.ts). Only the tests set it. On Cloudflare it is not
       * set, and the Worker uses the real model.
       */
      EMBEDDINGS?: string;
    }
  }
}

export {};
