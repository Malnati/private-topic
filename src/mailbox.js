import { initializeTopics, manageTopics, publicationPolicy } from "./topics.js";
import { DurableObject } from "cloudflare:workers";
import {
  check,
  Refusal,
  id,
  token,
  digest,
  envelope,
  begin,
  verify,
  validatePush,
  push,
} from "./protocol.js";

const now = () => Math.floor(Date.now() / 1000);
const ok = { ok: true };
const liveTables = ["invite", "challenge", "copies", "receipt", "deletion"];

export class Mailbox extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY, spki TEXT UNIQUE, credential TEXT UNIQUE,
        verifier TEXT, counter INTEGER, pending INTEGER, proof TEXT,
        endpoint TEXT UNIQUE, subscription TEXT
      );
      CREATE TABLE IF NOT EXISTS invite (hash TEXT PRIMARY KEY, expires INTEGER);
      CREATE TABLE IF NOT EXISTS challenge (
        id TEXT PRIMARY KEY, device TEXT, params TEXT, expires INTEGER
      );
      CREATE TABLE IF NOT EXISTS copies (
        id TEXT, device TEXT REFERENCES devices(id) ON DELETE CASCADE,
        topic TEXT, created INTEGER, expires INTEGER, envelope TEXT, once INTEGER NOT NULL,
        PRIMARY KEY(id,device)
      );
      CREATE INDEX IF NOT EXISTS by_device ON copies(device,created);
      CREATE INDEX IF NOT EXISTS by_expiry ON copies(expires);
      CREATE TABLE IF NOT EXISTS receipt (
        id TEXT PRIMARY KEY, device TEXT UNIQUE REFERENCES devices(id) ON DELETE CASCADE,
        proof TEXT, expires INTEGER, opened INTEGER DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS deletion (
        hash TEXT PRIMARY KEY, id TEXT, device TEXT, expires INTEGER,
        FOREIGN KEY(id,device) REFERENCES copies(id,device) ON DELETE CASCADE
      );
    `);
    ctx.storage.transactionSync(() => initializeTopics(this.sql));
  }

  rows(query, ...values) {
    return this.sql.exec(query, ...values).toArray();
  }
  first(query, ...values) {
    return this.rows(query, ...values)[0];
  }
  device(device) {
    const row = this.first(
      "SELECT * FROM devices WHERE id=? AND pending IS NULL",
      device,
    );
    check(row);
    return row;
  }

  // No scheduled polling. Only wake up when the next temporary row expires.
  async schedule(expires) {
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || expires * 1000 < alarm)
      await this.ctx.storage.setAlarm(expires * 1000);
  }

  async alarm() {
    const t = now();
    this.sql.exec("DELETE FROM devices WHERE pending<=?", t);
    let next =
      this.first("SELECT min(pending) AS n FROM devices").n ?? Infinity;
    for (const table of liveTables) {
      this.sql.exec("DELETE FROM " + table + " WHERE expires<=?", t);
      const { n } = this.first("SELECT min(expires) AS n FROM " + table);
      if (n) next = Math.min(next, n);
    }
    if (Number.isFinite(next)) await this.schedule(next);
  }

  async run(scope, action, data, publisher) {
    // Serialize verification and consumption, including across Web Crypto awaits.
    // Network calls to push providers run outside the critical section.
    const result = await this.ctx.blockConcurrencyWhile(async () => {
      try {
        if (scope === "admin" && action.startsWith("topics/")) {
          const body = this.ctx.storage.transactionSync(() =>
            manageTopics(this.sql, action, data),
          );
          return { body, status: action === "topics/create" ? 201 : 200 };
        }
        if (
          scope === "admin" &&
          ["approve", "revoke", "test", "receipt"].includes(action)
        ) {
          check(typeof data.device === "string", 400);
          if (action === "receipt") check(typeof data.id === "string", 400);
        }
        if (scope === "publish" || (scope === "admin" && action === "test")) {
          const test = scope === "admin";
          const delivery = await this.store(
            test ? "private" : action,
            data,
            test,
            publisher,
          );
          return { ...delivery, status: 201 };
        }
        const body =
          scope === "admin"
            ? await this.admin(action, data)
            : await this.reader(action, data);
        return { body, status: 200 };
      } catch (error) {
        const status =
          error instanceof Refusal
            ? error.status
            : scope === "vault"
              ? 403
              : 500;
        return {
          body: {
            error:
              status === 409 && scope === "publish"
                ? "Nenhum aparelho ativo. Aprove um aparelho antes de publicar."
                : "Operação recusada.",
          },
          status,
        };
      }
    });
    if (result.targets?.length && this.env.VAPID_KEYS) {
      this.ctx.waitUntil(
        Promise.allSettled(
          result.targets.map((row) => this.notify(row, result.body.expires)),
        ),
      );
    }
    return { body: result.body, status: result.status };
  }

  async notify(row, expires) {
    const ttl = Math.min(60, expires - now());
    if (ttl <= 0) return;
    const vapid = {
      ...JSON.parse(this.env.VAPID_KEYS),
      subject: this.env.VAPID_SUBJECT,
    };
    const status = await push(JSON.parse(row.subscription), vapid, ttl);
    if (status === 404 || status === 410) {
      this.sql.exec(
        "UPDATE devices SET subscription=NULL, endpoint=NULL WHERE id=? AND subscription=?",
        row.id,
        row.subscription,
      );
    }
  }

  async admin(action, { device, id }) {
    switch (action) {
      case "pair": {
        const code = token(24);
        const hash = await digest(code);
        const expires = now() + 60;
        await this.schedule(expires);
        this.sql.exec("DELETE FROM invite");
        this.sql.exec("INSERT INTO invite VALUES (?,?)", hash, expires);
        return { code, expires };
      }
      case "list":
        return {
          devices: this.rows(
            "SELECT id, pending, proof IS NULL AS confirmed FROM devices WHERE pending IS NULL OR pending>?",
            now(),
          ),
        };
      case "approve":
        check(
          this.first(
            "UPDATE devices SET pending=NULL WHERE id=? AND pending>? AND proof IS NULL RETURNING id",
            device,
            now(),
          ),
        );
        return ok;
      case "revoke":
        this.ctx.storage.transactionSync(() => {
          check(
            this.first("DELETE FROM devices WHERE id=? RETURNING id", device),
          );
          this.sql.exec(
            "DELETE FROM invite; DELETE FROM challenge; DELETE FROM devices WHERE pending IS NOT NULL",
          );
        });
        return ok;
      case "receipt":
        return {
          opened: !!this.first(
            "SELECT id FROM receipt WHERE device=? AND id=? AND expires>? AND opened=1",
            device,
            id,
            now(),
          ),
        };
      default:
        throw new Refusal(404);
    }
  }

  async store(topic, data, test, publisher) {
    const policy = test
      ? { ttlSeconds: 120, once: 1 }
      : publicationPolicy(this.sql, topic, publisher);
    const devices = test
      ? [this.device(data.device)]
      : this.rows(
          "SELECT id,spki,subscription FROM devices WHERE pending IS NULL",
        );
    check(devices.length, 409);
    const mid = id();
    const secret = test ? token() : null;
    const text = test
      ? JSON.stringify({
          message: "Teste privado aberto. Confira a confirmação no terminal.",
          receipt: secret,
        })
      : data.text;
    const proof = test ? await digest(secret) : null;
    const copies = await Promise.all(
      devices.map((d) => envelope(d.spki, text)),
    );
    const created = now();
    const expires = created + policy.ttlSeconds;
    await this.schedule(expires);
    this.ctx.storage.transactionSync(() => {
      if (test) {
        this.sql.exec(
          "DELETE FROM copies WHERE id IN (SELECT id FROM receipt WHERE device=?)",
          data.device,
        );
        this.sql.exec(
          "INSERT OR REPLACE INTO receipt(id,device,proof,expires) VALUES(?,?,?,?)",
          mid,
          data.device,
          proof,
          expires,
        );
      }
      devices.forEach((d, i) =>
        this.sql.exec(
          "INSERT INTO copies(id,device,topic,created,expires,envelope,once) VALUES(?,?,?,?,?,?,?)",
          mid,
          d.id,
          topic,
          created,
          expires,
          JSON.stringify(copies[i]),
          policy.once,
        ),
      );
    });
    return {
      body: { id: mid, expires },
      targets: devices.filter((d) => d.subscription),
    };
  }

  async reader(action, data) {
    const { device, id } = data;
    switch (action) {
      case "status": {
        check(typeof device === "string" && /^[a-f0-9]{32}$/.test(device));
        const row = this.first(
          "SELECT spki,pending,proof FROM devices WHERE id=?",
          device,
        );
        if (!row || (row.pending && row.pending <= now()))
          return { missing: true };
        const state = { approved: !row.pending };
        if (row.pending) state.proof = row.proof;
        else {
          const active = this.rows(
            "SELECT name FROM topics WHERE enabled=1 ORDER BY name",
          ).map((row) => row.name);
          const items = this.rows(
            "SELECT id,topic,created,expires,once FROM copies WHERE device=? AND expires>? ORDER BY created DESC,rowid DESC",
            device,
            now(),
          ).map((item) => ({ ...item, once: !!item.once }));
          // Keep valid copies from disabled and legacy topics reachable.
          state.topics = [
            ...new Set([...active, ...items.map((item) => item.topic)]),
          ];
          state.items = items;
        }
        return { envelope: await envelope(row.spki, JSON.stringify(state)) };
      }
      case "confirm":
        check(
          this.first(
            "UPDATE devices SET proof=NULL WHERE id=? AND proof=? AND pending>? RETURNING id",
            device,
            data.proof,
            now(),
          ),
        );
        return ok;
      case "ack":
        check(
          this.first(
            "UPDATE receipt SET opened=1 WHERE device=? AND id=? AND proof=? AND opened=0 AND expires>? RETURNING id",
            device,
            id,
            await digest(data.receipt),
            now(),
          ),
        );
        return ok;
      case "delete":
        check(
          this.first(
            `DELETE FROM copies WHERE id=? AND device=? AND expires>?
          AND EXISTS (SELECT 1 FROM deletion WHERE hash=? AND device=? AND id=? AND expires>?) RETURNING id`,
            id,
            device,
            now(),
            await digest(data.token),
            device,
            id,
            now(),
          ),
        );
        return ok;
      case "verify":
        return this.finish(id, data.response);
      default:
        return this.start(action, data);
    }
  }

  async start(action, data) {
    const pairing = action === "pair";
    let expires = now() + 60;
    let key, credential;
    const params = { action };
    if (pairing) {
      check(typeof data.code === "string" && typeof data.spki === "string");
      const grant = this.first(
        "SELECT expires FROM invite WHERE hash=? AND expires>?",
        await digest(data.code),
        now(),
      );
      check(grant);
      check(this.first("SELECT count(*) AS n FROM devices").n < 12);
      params.spki = key = data.spki;
      expires = Math.min(expires, grant.expires);
    } else {
      check(["read", "subscribe", "unsubscribe"].includes(action));
      const row = this.device(data.device);
      params.device = row.id;
      key = row.spki;
      credential = row.credential;
      check(
        this.first(
          "SELECT count(*) AS n FROM challenge WHERE device=? AND expires>?",
          row.id,
          now(),
        ).n < 6,
      );
      if (action === "read" && data.id !== undefined) {
        check(typeof data.id === "string" && /^[a-f0-9]{32}$/.test(data.id));
        params.message = data.id;
      }
      if (action === "subscribe") {
        check(this.env.VAPID_KEYS);
        params.subscription = await validatePush(data.subscription);
      }
    }
    const { challenge, reply } = await begin(
      this.env.READER_ORIGIN,
      key,
      credential,
    );
    await this.schedule(expires);
    if (pairing) this.sql.exec("DELETE FROM invite");
    this.sql.exec(
      "INSERT INTO challenge VALUES(?,?,?,?)",
      reply.id,
      params.device ?? null,
      JSON.stringify({ ...params, challenge }),
      expires,
    );
    return reply;
  }

  async finish(handle, response) {
    // Consume even a failed attempt. Never roll this deletion back with the action.
    const row = this.first(
      "DELETE FROM challenge WHERE id=? RETURNING params,expires",
      handle,
    );
    check(row && row.expires > now());
    const params = JSON.parse(row.params);
    const d = params.action === "pair" ? null : this.device(params.device);
    const proof = await verify(this.env.READER_ORIGIN, params, response, d);
    check(row.expires > now());
    if (!d) {
      check(this.first("SELECT count(*) AS n FROM devices").n < 12);
      const pending = now() + 300;
      await this.schedule(pending);
      this.sql.exec(
        "INSERT INTO devices(id,spki,credential,verifier,counter,pending,proof) VALUES(?,?,?,?,?,?,?)",
        proof.device,
        params.spki,
        proof.credential,
        proof.key,
        proof.counter,
        pending,
        token(),
      );
      return { device: proof.device };
    }
    this.sql.exec(
      "UPDATE devices SET counter=? WHERE id=?",
      proof.counter,
      d.id,
    );
    if (params.action === "read") return this.read(d.id, params.message);
    const sub = params.subscription;
    this.sql.exec(
      "UPDATE devices SET endpoint=?,subscription=? WHERE id=?",
      sub?.endpoint ?? null,
      sub ? JSON.stringify(sub) : null,
      d.id,
    );
    return ok;
  }

  async read(device, mid = null) {
    const copy = this.first(
      `SELECT * FROM copies WHERE device=? AND expires>? AND (? IS NULL OR id=?)
      ORDER BY created,rowid LIMIT 1`,
      device,
      now(),
      mid,
      mid,
    );
    if (!copy && !mid) return { envelope: null };
    check(copy);
    const test = !!this.first(
      "SELECT id FROM receipt WHERE id=? AND device=?",
      copy.id,
      device,
    );
    let deletion = null;
    if (copy.once) {
      this.sql.exec("DELETE FROM copies WHERE id=?", copy.id);
    } else {
      deletion = token();
      const expires = Math.min(copy.expires, now() + 45);
      await this.schedule(expires);
      this.sql.exec(
        "INSERT INTO deletion VALUES(?,?,?,?)",
        await digest(deletion),
        copy.id,
        device,
        expires,
      );
    }
    return {
      envelope: JSON.parse(copy.envelope),
      expires: copy.expires,
      deletion,
      test,
    };
  }
}
