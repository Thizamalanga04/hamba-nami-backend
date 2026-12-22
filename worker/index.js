/* Hamba nami on Cloudflare (free plan): the thin part that only Cloudflare can run. Files in web/ are served as they
   are, without running this script; it only runs when no file matches the address. Then router.js answers
   (/config.js and everything under /api/: published routes, rider accounts, peer review, trip backups, feedback, the
   owner's tools), and the records live in one Durable Object, RouteStore (built-in storage, nothing to set up).
   What it can be asked is the table of operations in community.js. The owner key is the OWNER_KEY secret; until it
   is set, publishing and the owner's tools are switched off. */
import { DurableObject } from 'cloudflare:workers';
import { runOperation, tidyUp } from './community.js';
import { createRouter } from './router.js';

/** The one Durable Object (instance 'lines'): published routes, accounts, votes, trips and feedback. */
export class RouteStore extends DurableObject {
  /**
   * One operation of community.js OPERATIONS, over this object's storage.
   * @param {string} operation
   * @param {object} input
   */
  run(operation, input) {
    return runOperation(this.ctx.storage, operation, input, Date.now());
  }

  /** Cloudflare calls this when the alarm rings: tidy away records whose time is up. */
  alarm() {
    return tidyUp(this.ctx.storage, Date.now());
  }
}

const handle = createRouter();

export default {
  /**
   * @param {Request} req
   * @param {{ ASSETS: { fetch: (request: Request) => Promise<Response> }, STORE: any, OWNER_KEY?: string }} env
   */
  fetch(req, env) {
    return handle(req, {
      store: () => env.STORE.get(env.STORE.idFromName('lines')),
      assets: env.ASSETS,
      ownerKey: env.OWNER_KEY,
    });
  },
};
