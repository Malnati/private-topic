import { initializeTopics, manageTopics, publicationPolicy } from "./topics.js";
import { DurableObject } from "cloudflare:workers";
import {
  check,
  Refusal,
  id,
  token,
  digest,
  deviceId,
  envelope,
  begin,
  verify,
  validatePush,
  push,
} from "./protocol.js";

const now = () => Math.floor(Date.now() / 1000);
const ok = { ok: true };
const sessionSeconds = 900;
const liveTables = [
  "access_session",
  "app_access",
  "invite",
  "challenge",
  "copies",
  "receipt",
  "deletion",
];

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
      CREATE TABLE IF NOT EXISTS app_access (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, params TEXT NOT NULL, expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS access_session (
        device TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
        hash TEXT NOT NULL, expires INTEGER NOT NULL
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

  // One bearer per device. Only a digest is retained, and reading never
  // extends the absolute lifetime. Rotation invalidates unfinished actions.
  async issueSession(device, { deadline = Infinity, spki, enrollment } = {}) {
    const session = token();
    const expires = Math.min(now() + sessionSeconds, deadline);
    check(expires > now(), 401);
    const grant = { session, expiresIn: expires - now() };
    const reply = spki
      ? { envelope: await envelope(spki, JSON.stringify({ device, ...grant })) }
      : grant;
    // Seal before consuming the invite or storing the new encryption key.
    check(expires > now(), 401);
    if (enrollment) {
      check(enrollment.invite.expires > now());
      await this.register(spki, enrollment.proof);
      this.sql.exec("DELETE FROM invite");
    }
    await this.schedule(expires);
    this.sql.exec(
      "INSERT OR REPLACE INTO access_session(device,hash,expires) VALUES(?,?,?)",
      device,
      await digest(session),
      expires,
    );
    return reply;
  }

  async requireSession(device, session) {
    check(
      typeof session === "string" && /^[A-Za-z0-9_-]{43}$/.test(session),
      401,
    );
    const hash = await digest(session);
    const row = this.first(
      "SELECT expires FROM access_session WHERE device=? AND hash=? AND expires>?",
      device,
      hash,
      now(),
    );
    check(row, 401);
    return { hash, expires: row.expires };
  }

  unlockDevice(device) {
    const row = this.first(
      "SELECT * FROM devices WHERE id=? AND (pending IS NULL OR pending>?)",
      device,
      now(),
    );
    check(row, 410);
    return row;
  }

  async invitation(data) {
    check(typeof data.code === "string" && typeof data.spki === "string");
    const grant = this.first(
      "SELECT expires FROM invite WHERE hash=? AND expires>?",
      await digest(data.code),
      now(),
    );
    check(grant);
    check(this.first("SELECT count(*) AS n FROM devices").n < 12);
    return grant;
  }

  async register(spki, proof) {
    check(this.first("SELECT count(*) AS n FROM devices").n < 12);
    const pending = now() + 300;
    await this.schedule(pending);
    this.sql.exec(
      "INSERT INTO devices(id,spki,credential,verifier,counter,pending,proof) VALUES(?,?,?,?,?,?,?)",
      proof.device,
      spki,
      proof.credential,
      proof.key,
      proof.counter,
      pending,
      token(),
    );
  }

  // This isolated, bounded store holds only short challenges and enrollment
  // grants. A credential presented by an unlinked client is never an account.
  async appStart({ spki, identity }) {
    check(typeof spki === "string" && spki.length <= 1024);
    if (identity !== undefined) {
      check(
        typeof identity?.credential === "string" &&
          /^[A-Za-z0-9_-]{1,1400}$/.test(identity.credential),
      );
      check(
        typeof identity.key === "string" &&
          /^[A-Za-z0-9+/]{1,1400}={0,2}$/.test(identity.key),
      );
      check(Number.isSafeInteger(identity.counter) && identity.counter >= 0);
    }
    check(
      this.first("SELECT count(*) AS n FROM app_access WHERE expires>?", now())
        .n < 256,
      429,
    );
    const { challenge, reply } = await begin(
      this.env.READER_ORIGIN,
      spki,
      identity?.credential,
    );
    const expires = now() + 120;
    await this.schedule(expires);
    this.sql.exec(
      "INSERT INTO app_access VALUES(?, 'challenge', ?, ?)",
      reply.id,
      JSON.stringify({ challenge, spki, identity }),
      expires,
    );
    return reply;
  }

  async appFinish({ id, response }) {
    check(typeof id === "string");
    const row = this.first(
      "DELETE FROM app_access WHERE id=? AND kind='challenge' RETURNING params,expires",
      id,
    );
    check(row && row.expires > now());
    const { identity: saved, spki, challenge } = JSON.parse(row.params);
    const proof = await verify(
      this.env.READER_ORIGIN,
      { challenge, spki, action: saved ? "unlock" : "pair" },
      response,
      saved && {
        credential: saved.credential,
        verifier: saved.key,
        counter: saved.counter,
      },
    );
    check(row.expires > now());
    const { credential, key } = saved ?? proof;
    const identity = { credential, key, counter: proof.counter };
    const session = token();
    const expires = now() + sessionSeconds;
    await this.schedule(expires);
    this.sql.exec(
      "INSERT INTO app_access VALUES(?, 'enroll', ?, ?)",
      await digest(session),
      JSON.stringify(identity),
      expires,
    );
    return {
      device: await deviceId(credential, spki),
      identity,
      session,
      expiresIn: sessionSeconds,
    };
  }

  async enrollment(session, logout) {
    check(
      typeof session === "string" && /^[A-Za-z0-9_-]{43}$/.test(session),
      401,
    );
    const hash = await digest(session);
    if (logout) {
      this.sql.exec(
        "DELETE FROM app_access WHERE id=? AND kind='enroll'",
        hash,
      );
      return ok;
    }
    const row = this.first(
      "SELECT params,expires FROM app_access WHERE id=? AND kind='enroll' AND expires>?",
      hash,
      now(),
    );
    check(row, 401);
    return {
      ...JSON.parse(row.params),
      expires: row.expires,
      enrollOnly: true,
    };
  }

  // The gateway supplies the verified public credential via private RPC.
  // A successful exchange never replaces an existing device's passkey.
  async connect({ device, code, spki, identity }) {
    const { credential, key, counter, expires } = identity;
    check(credential && key && Number.isSafeInteger(counter) && counter >= 0);
    check(Number.isSafeInteger(expires) && expires > now(), 401);
    if (device !== undefined) {
      check(!identity.enrollOnly);
      check(typeof device === "string" && /^[a-f0-9]{32}$/.test(device));
      const row = this.unlockDevice(device);
      check(row.credential === credential && row.verifier === key, 409);
      this.sql.exec(
        "UPDATE devices SET counter=max(counter,?) WHERE id=?",
        counter,
        device,
      );
      return this.issueSession(device, { deadline: expires, spki: row.spki });
    }
    const invite = await this.invitation({ code, spki });
    check(
      !this.first(
        "SELECT id FROM devices WHERE credential=? OR spki=?",
        credential,
        spki,
      ),
      409,
    );
    const linked = await deviceId(credential, spki);
    return this.issueSession(linked, {
      deadline: expires,
      spki,
      enrollment: { invite, proof: { ...identity, device: linked } },
    });
  }

  async reader(action, data) {
    const { device, id } = data;
    if (
      action === "logout" ||
      (["status", "confirm", "ack", "delete"].includes(action) &&
        data.session !== undefined)
    )
      await this.requireSession(device, data.session);
    switch (action) {
      case "app-start":
        return this.appStart(data);
      case "app-finish":
        return this.appFinish(data);
      case "enrollment":
      case "app-logout":
        return this.enrollment(data.session, action === "app-logout");
      case "identity": {
        const { expires } = await this.requireSession(device, data.session);
        const { credential, verifier, counter } = this.device(device);
        return { credential, key: verifier, counter, expires };
      }
      case "connect":
        return this.connect(data);
      case "logout":
        this.sql.exec("DELETE FROM access_session WHERE device=?", device);
        return ok;
      case "status": {
        check(typeof device === "string" && /^[a-f0-9]{32}$/.test(device));
        const row = this.first(
          "SELECT spki,pending,proof FROM devices WHERE id=?",
          device,
        );
        if (!row || (row.pending && row.pending <= now()))
          return { missing: true };
        check(data.session !== undefined, 401);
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
      case "session":
      case "verify":
        return this.finish(
          id,
          data.response,
          data.session,
          action === "session",
        );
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
      const grant = await this.invitation(data);
      params.spki = key = data.spki;
      expires = Math.min(expires, grant.expires);
    } else {
      check(["unlock", "read", "subscribe", "unsubscribe"].includes(action));
      if (action !== "unlock" && data.session !== undefined)
        params.sessionHash = (
          await this.requireSession(data.device, data.session)
        ).hash;
      const row =
        action === "unlock"
          ? this.unlockDevice(data.device)
          : this.device(data.device);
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
    // Preserve the short, single-use operation handle so navigation can
    // cancel a read before a one-time delivery is consumed.
    const { challenge, reply } = params.sessionHash
      ? { reply: { id: token(), sessionBound: true } }
      : await begin(this.env.READER_ORIGIN, key, credential);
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

  async finish(handle, response, session, login) {
    // Consume even a failed attempt. Never roll this deletion back with the action.
    const row = this.first(
      "DELETE FROM challenge WHERE id=? RETURNING params,expires",
      handle,
    );
    check(row && row.expires > now());
    const params = JSON.parse(row.params);
    check(login === (params.action === "unlock"));
    const d =
      params.action === "pair"
        ? null
        : login
          ? this.unlockDevice(params.device)
          : this.device(params.device);
    if (params.sessionHash) {
      const active = await this.requireSession(params.device, session);
      check(active.hash === params.sessionHash, 401);
      check(row.expires > now());
      return this.completeAction(d, params);
    }
    const proof = await verify(this.env.READER_ORIGIN, params, response, d);
    check(row.expires > now());
    if (!d) {
      await this.register(params.spki, proof);
      return {
        device: proof.device,
        ...(await this.issueSession(proof.device)),
      };
    }
    this.sql.exec(
      "UPDATE devices SET counter=? WHERE id=?",
      proof.counter,
      d.id,
    );
    if (login) return this.issueSession(d.id);
    return this.completeAction(d, params);
  }

  completeAction(d, params) {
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
