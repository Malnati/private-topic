import { check } from "./protocol.js";

export const validName = (name) =>
  typeof name === "string" &&
  /^[a-z][a-z0-9_-]{0,63}$/.test(name) &&
  name !== "admin" &&
  name !== "vault";

export function initializeTopics(sql) {
  sql.exec(`
 CREATE TABLE IF NOT EXISTS topics (
   name TEXT PRIMARY KEY NOT NULL,
   ttlSeconds INTEGER NOT NULL CHECK(ttlSeconds BETWEEN 1 AND 86400),
   once INTEGER NOT NULL CHECK(once IN (0,1)),
   enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
 );
 CREATE TABLE IF NOT EXISTS topic_publishers (
   topic TEXT NOT NULL REFERENCES topics(name) ON DELETE CASCADE,
   publisherId TEXT NOT NULL,
   PRIMARY KEY(topic,publisherId)
 );
 INSERT INTO topics VALUES ('private',86400,0,1) ON CONFLICT(name) DO NOTHING;
 `);
  // Only copies written before per-message policies need name-based decoding.
  if (
    !sql
      .exec("PRAGMA table_info(copies)")
      .toArray()
      .some((column) => column.name === "once")
  ) {
    sql.exec(`ALTER TABLE copies ADD COLUMN once INTEGER NOT NULL DEFAULT 0;
    UPDATE copies SET once=1 WHERE topic IN ('security','recovery');`);
  }
}

function list(sql) {
  const topics = new Map();
  const rows = sql
    .exec(
      `SELECT t.*,p.publisherId FROM topics t LEFT JOIN topic_publishers p
    ON p.topic=t.name ORDER BY t.name,p.publisherId`,
    )
    .toArray();
  for (const { name, ttlSeconds, once, enabled, publisherId } of rows) {
    if (!topics.has(name))
      topics.set(name, {
        name,
        ttlSeconds,
        once: !!once,
        enabled: !!enabled,
        publisherIds: [],
      });
    if (publisherId !== null) topics.get(name).publisherIds.push(publisherId);
  }
  return { topics: [...topics.values()] };
}

const fields = ["name", "ttlSeconds", "once", "enabled", "publisherIds"];
// Called inside one synchronous storage transaction. The Worker checks the
// provisioned identity registry before forwarding a grant request.
export function manageTopics(sql, action, data) {
  const keys = Object.keys(data);
  if (action === "topics/list") {
    check(keys.length === 0, 400);
    return list(sql);
  }
  const { name, publisherIds } = data;
  check(validName(name) && keys.every((k) => fields.includes(k)), 400);
  const create = action === "topics/create";
  if (create) check(keys.length === fields.length, 400);
  if (action === "topics/update") check(keys.length > 1, 400);
  if (action === "topics/disable") check(keys.length === 1, 400);
  if ("ttlSeconds" in data)
    check(
      Number.isInteger(data.ttlSeconds) &&
        data.ttlSeconds > 0 &&
        data.ttlSeconds <= 86400,
      400,
    );
  for (const key of ["once", "enabled"])
    if (key in data) check(typeof data[key] === "boolean", 400);
  if ("publisherIds" in data)
    check(
      Array.isArray(publisherIds) &&
        new Set(publisherIds).size === publisherIds.length,
      400,
    );
  const [old] = sql.exec("SELECT * FROM topics WHERE name=?", name).toArray();
  if (create) check(!old, 409);
  else check(old, 404);
  const { ttlSeconds, once, enabled } = { ...old, ...data };
  if (create)
    sql.exec(
      "INSERT INTO topics (name,ttlSeconds,once,enabled) VALUES (?,?,?,?)",
      name,
      ttlSeconds,
      +once,
      +enabled,
    );
  else
    sql.exec(
      "UPDATE topics SET ttlSeconds=?,once=?,enabled=? WHERE name=?",
      ttlSeconds,
      +once,
      action === "topics/disable" ? 0 : +enabled,
      name,
    );
  if (publisherIds) {
    sql.exec("DELETE FROM topic_publishers WHERE topic=?", name);
    for (const id of publisherIds)
      sql.exec(
        "INSERT INTO topic_publishers(topic,publisherId) VALUES(?,?)",
        name,
        id,
      );
  }
  return { ok: true };
}

export function publicationPolicy(sql, name, publisher) {
  const [row] = sql
    .exec(
      `SELECT t.ttlSeconds,t.once,t.enabled,p.publisherId FROM topics t
    LEFT JOIN topic_publishers p ON p.topic=t.name AND p.publisherId=? WHERE t.name=?`,
      publisher,
      name,
    )
    .toArray();
  check(row, 404);
  check(row.enabled && row.publisherId !== null);
  return row;
}
