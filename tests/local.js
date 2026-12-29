import { mock } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { registerHooks } from "node:module";
import { admin, publishers, origin } from "./runtime.js";

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== "cloudflare:workers") return next(specifier, context);
    return {
      shortCircuit: true,
      url:
        "data:text/javascript," +
        encodeURIComponent(`
    export class WorkerEntrypoint {}
    export class DurableObject {constructor(ctx,env){this.ctx=ctx;this.env=env}}
  `),
    };
  },
});
export const {
  default: worker,
  Reader,
  Mailbox,
} = await import("../src/worker.js");
hooks.deregister();

export function environment(registry = publishers) {
  return {
    ADMIN_TOKEN: admin,
    READER_ORIGIN: origin,
    PUBLISHERS: JSON.stringify(registry),
  };
}
export function local(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const storage = {
    sql: {
      exec(query, ...args) {
        if (!args.length && query.trim().replace(/;$/, "").includes(";"))
          return db.exec(query);
        const rows = db.prepare(query).all(...args);
        return { toArray: () => rows.map((row) => ({ ...row })) };
      },
    },
    transactionSync(run) {
      db.exec("BEGIN");
      try {
        const value = run();
        db.exec("COMMIT");
        return value;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    getAlarm: mock.fn(async () => null),
    setAlarm: mock.fn(async () => {}),
  };
  const ctx = {
    storage,
    blockConcurrencyWhile: (fn) => fn(),
    waitUntil: mock.fn(),
  };
  return {
    db,
    ctx,
    open: (env = {}) => new Mailbox(ctx, { ...environment(), ...env }),
  };
}
