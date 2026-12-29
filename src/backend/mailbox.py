"""Caixa Privada do private-subscriber.

Configure VAULT_ORIGIN com a origem HTTPS do leitor. VAULT_STATE aponta para
o SQLite persistente e VAULT_TRANSIENT para outro SQLite em armazenamento
temporário. Use diretórios privados existentes e os mesmos caminhos na CLI.
Inicie com uvicorn src.backend.mailbox:create_app --factory --host 127.0.0.1
--port 9000 --no-access-log --no-proxy-headers.
"""

import asyncio
import base64
import hashlib
import json
import re
import secrets
import sqlite3
import time
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager, closing, contextmanager, suppress
from pathlib import Path
from typing import Any, Self, cast
from urllib.parse import urlsplit

import httpx
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from starlette.concurrency import run_in_threadpool
from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    options_to_json,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers.exceptions import WebAuthnException
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialCreationOptions,
    PublicKeyCredentialDescriptor,
    PublicKeyCredentialRequestOptions,
    UserVerificationRequirement,
)

Json = dict[str, Any]
UV = UserVerificationRequirement.REQUIRED
TWO_MINUTES = 120


def clock() -> int:
    return int(time.time())


def require(ok: object) -> None:
    if not ok:
        raise ValueError(
            "[ERRO] Operação recusada. Confira a configuração, o dispositivo e o prazo."
        )


def origin(value: str) -> str:
    if not re.fullmatch(r"https://[a-zA-Z0-9.-]+(?::[0-9]{1,5})?/?", value):
        raise ValueError("Origem inválida. Use HTTPS sem caminho.")
    parsed = urlsplit(value)
    host, port = parsed.hostname, parsed.port
    if not host or port == 0:
        raise ValueError("Revise o endereço e a porta.")
    # O leitor compara a configuração com location.origin do navegador.
    return f"https://{host}" + (f":{port}" if port not in (None, 443) else "")


class Options(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="VAULT_", hide_input_in_errors=True, extra="forbid"
    )
    origin: str = ""
    state: Path = Path("/data/admin.db")
    transient: Path = Path("/run/notifications/inbox.db")
    push: str | None = None
    reader: SecretStr | None = None
    writer: SecretStr | None = None
    security: str = "security"
    recovery: str = "recovery"
    default: str = "application"
    grafana: str = "grafana"
    deploy: str = "deploy"
    member: str = "operator"
    rp_id: str | None = None
    storage: str = "private-subscriber-prod"
    retention: int = 86400

    @property
    def topics(self) -> list[str]:
        return [self.security, self.recovery, self.default, self.grafana, self.deploy]

    @model_validator(mode="after")
    def valid(self) -> Self:
        require(
            origin(self.origin) == self.origin
            and "." in (urlsplit(self.origin).hostname or "")
        )
        require(
            self.state.is_absolute()
            and self.transient.is_absolute()
            and self.state.resolve() != self.transient.resolve()
        )
        require(not self.rp_id or self.rp_id == urlsplit(self.origin).hostname)
        require(
            len(set(self.topics)) == 5
            and all(re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", t) for t in self.topics)
        )
        require(
            60 <= self.retention <= 604800
            and re.fullmatch("[a-zA-Z0-9_-]{1,64}", self.member)
        )
        require(self.storage.strip())
        if self.push or self.reader or self.writer:
            require(
                self.push
                and origin(self.push) == self.push
                and self.push != self.origin
            )
            require(
                self.reader
                and self.writer
                and self.reader != self.writer
                and self.reader.get_secret_value()
                and self.writer.get_secret_value()
            )
            require(
                self.security != self.recovery
                and all(
                    re.fullmatch(r"[\w-]{1,64}", v, re.ASCII)
                    for v in (self.security, self.recovery)
                )
            )
        return self


def b64(value: bytes) -> str:
    return base64.b64encode(value).decode("ascii")


def unb64(value: str) -> bytes:
    return base64.b64decode(value, validate=True)


def digest(value: str) -> str:
    return hashlib.sha256(value.encode("ascii")).hexdigest()


def fingerprint(credential: bytes, spki: str) -> str:
    return digest(b64(credential) + "." + spki)[:32]


def seal(spki: str, raw: bytes) -> str:
    key = serialization.load_der_public_key(unb64(spki))
    if (
        not isinstance(key, rsa.RSAPublicKey)
        or key.key_size not in (2048, 3072, 4096)
        or key.public_numbers().e != 65537
    ):
        raise ValueError(
            "[ERRO] Chave incompatível. Gere outra chave no leitor protegido."
        )
    return b64(
        key.encrypt(
            raw,
            padding.OAEP(
                mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None
            ),
        )
    )


def box(spki: str, raw: bytes) -> dict[str, str]:
    secret = AESGCM.generate_key(bit_length=256)
    iv = secrets.token_bytes(12)
    return {
        "iv": b64(iv),
        "wrapped": seal(spki, secret),
        "ciphertext": b64(AESGCM(secret).encrypt(iv, raw, None)),
    }


def event(db: sqlite3.Connection, action: str, device: str = "") -> None:
    db.execute("INSERT INTO events VALUES(?,?,?)", (clock(), action, device[:16]))


class Mailbox:
    def __init__(self, options: Options):
        self.options = options
        self.rp = urlsplit(options.origin).hostname or ""

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        with closing(sqlite3.connect(self.options.state)) as db:
            db.row_factory = sqlite3.Row
            db.execute("ATTACH DATABASE ? AS inbox", (str(self.options.transient),))
            db.executescript("""
   PRAGMA secure_delete=ON;
   PRAGMA inbox.secure_delete=ON;
   BEGIN IMMEDIATE;
   CREATE TABLE IF NOT EXISTS tenant(id INTEGER PRIMARY KEY, origin TEXT);
   CREATE TABLE IF NOT EXISTS tickets(hash TEXT PRIMARY KEY,backup INTEGER,expires INTEGER);
   CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,spki TEXT UNIQUE,credential BLOB UNIQUE,verifier BLOB,counter INTEGER,pending_until INTEGER,push TEXT);
   CREATE TABLE IF NOT EXISTS events(at INTEGER,action TEXT,device TEXT);
   CREATE TABLE IF NOT EXISTS removals(push TEXT PRIMARY KEY);
   CREATE TABLE IF NOT EXISTS inbox.pending(id TEXT PRIMARY KEY,expires INTEGER,params TEXT);
   CREATE TABLE IF NOT EXISTS inbox.messages(id TEXT PRIMARY KEY,member TEXT,topic TEXT,created INTEGER,expires INTEGER,once_only INTEGER,envelopes TEXT);
   CREATE TABLE IF NOT EXISTS inbox.receipts(id TEXT PRIMARY KEY,device TEXT,proof TEXT,expires INTEGER,redeemed INTEGER DEFAULT 0,opened INTEGER DEFAULT 0);
   CREATE TABLE IF NOT EXISTS inbox.deletions(proof TEXT PRIMARY KEY,device TEXT,message TEXT,expires INTEGER);
   CREATE TABLE IF NOT EXISTS generations(member TEXT PRIMARY KEY,version INTEGER DEFAULT 0);
   """)
            db.execute(
                "INSERT OR IGNORE INTO tenant VALUES(1,?)", (self.options.origin,)
            )
            require(
                db.execute("SELECT origin FROM tenant").fetchone()[0]
                == self.options.origin
            )
            if db.execute("PRAGMA user_version").fetchone()[0] == 0:
                db.execute("ALTER TABLE devices ADD member TEXT")
                db.execute("ALTER TABLE devices ADD proof TEXT")
                db.execute("ALTER TABLE tickets ADD member TEXT")
                db.execute("DELETE FROM tickets")
                db.execute("DELETE FROM inbox.pending")
                db.execute("DELETE FROM devices WHERE pending_until IS NOT NULL")
                db.execute("UPDATE devices SET member=?", (self.options.member,))
                db.execute("PRAGMA user_version=1")
            require(db.execute("PRAGMA user_version").fetchone()[0] == 1)
            now = clock()
            db.execute("DELETE FROM tickets WHERE expires<=?", (now,))
            db.execute("DELETE FROM devices WHERE pending_until<=?", (now,))
            db.execute("DELETE FROM inbox.pending WHERE expires<=?", (now,))
            db.execute("DELETE FROM inbox.messages WHERE expires<=?", (now,))
            db.execute("DELETE FROM inbox.receipts WHERE expires<=?", (now,))
            db.execute("DELETE FROM inbox.deletions WHERE expires<=?", (now,))
            db.execute("DELETE FROM events WHERE at<=?", (now - 30 * 86400,))
            yield db
            db.commit()

    def allowed(self, member: str) -> list[str]:
        require(member == self.options.member)
        return self.options.topics

    def issue(self, backup: bool = False, member: str | None = None) -> list[str]:
        member = member or self.options.member
        self.allowed(member)
        codes = [secrets.token_urlsafe(24) for _ in range(8 if backup else 1)]
        with self.transaction() as db:
            db.execute(
                "DELETE FROM tickets WHERE backup=? AND member=?", (backup, member)
            )
            db.executemany(
                "INSERT INTO tickets VALUES(?,?,?,?)",
                [
                    (
                        digest(code),
                        backup,
                        clock() + (365 * 86400 if backup else 60),
                        member,
                    )
                    for code in codes
                ],
            )
            event(db, "codes" if backup else "pair")
        return codes

    def devices(self) -> dict[str, bool]:
        with self.transaction() as db:
            return {
                r["id"]: r["pending_until"] is None
                for r in db.execute("SELECT id,pending_until FROM devices")
            }

    def audit(self) -> list[tuple[int, str, str]]:
        with self.transaction() as db:
            return [
                (r[0], r[1], r[2])
                for r in db.execute("SELECT * FROM events ORDER BY rowid DESC LIMIT 50")
            ]

    def manage(self, action: str, device: str) -> None:
        with self.transaction() as db:
            row = db.execute("SELECT * FROM devices WHERE id=?", (device,)).fetchone()
            require(row)
            member = row["member"]
            if action == "approve":
                self.allowed(member)
                require(row["pending_until"] and not row["proof"])
                db.execute(
                    "UPDATE devices SET pending_until=NULL WHERE id=?", (device,)
                )
            else:
                require(action == "revoke")
                self.invalidate(db, member, device)
            event(db, action, device)
        self.notify(self.options.security)

    def invalidate(
        self, db: sqlite3.Connection, member: str, device: str | None = None
    ) -> None:
        db.execute(
            "INSERT INTO generations VALUES(?,1) ON CONFLICT(member) DO UPDATE SET version=version+1",
            (member,),
        )
        db.execute("DELETE FROM tickets WHERE member=?", (member,))
        db.execute(
            "DELETE FROM inbox.pending WHERE json_extract(params,'$.member')=?",
            (member,),
        )
        for row in db.execute(
            "DELETE FROM devices WHERE member=? AND (id=? OR ? IS NULL OR pending_until IS NOT NULL) RETURNING id,push",
            (member, device, device),
        ).fetchall():
            if row["push"]:
                db.execute("INSERT OR IGNORE INTO removals VALUES(?)", (row["push"],))
            db.execute("DELETE FROM inbox.receipts WHERE device=?", (row["id"],))
            db.execute("DELETE FROM inbox.deletions WHERE device=?", (row["id"],))
            for item in db.execute(
                "SELECT * FROM inbox.messages WHERE member=?", (member,)
            ).fetchall():
                remove_copy(db, item, row["id"])

    def reset(self, member: str) -> None:
        with self.transaction() as db:
            self.invalidate(db, member)
            event(db, "reset")

    def store(
        self, member: str, topic: str, message: str, device: str | None = None
    ) -> str:
        raw = message.encode()
        require(0 < len(raw) <= 16384)
        with self.transaction() as db:
            require(topic in self.allowed(member))
            envelopes = {}
            mid = secrets.token_hex(16)
            once = topic in (self.options.security, self.options.recovery)
            ttl = (
                (TWO_MINUTES if device or topic == self.options.recovery else 300)
                if once
                else self.options.retention
            )
            if device:
                require(topic == self.options.security)
                receipt = secrets.token_urlsafe(32)
                raw = json.dumps({"message": message, "receipt": receipt}).encode()
                db.execute(
                    "DELETE FROM inbox.messages WHERE id IN (SELECT id FROM inbox.receipts WHERE device=?)",
                    (device,),
                )
                db.execute("DELETE FROM inbox.receipts WHERE device=?", (device,))
                db.execute(
                    "INSERT INTO inbox.receipts(id,device,proof,expires) VALUES(?,?,?,?)",
                    (mid, device, digest(receipt), clock() + ttl),
                )
            for row in db.execute(
                "SELECT * FROM devices WHERE pending_until IS NULL AND member=? AND (? IS NULL OR id=?)",
                (member, device, device),
            ):
                require(row["id"] == fingerprint(row["credential"], row["spki"]))
                envelopes[row["id"]] = box(row["spki"], raw)
            require(envelopes)
            db.execute(
                "INSERT INTO inbox.messages VALUES(?,?,?,?,?,?,?)",
                (
                    mid,
                    member,
                    topic,
                    clock(),
                    clock() + ttl,
                    once,
                    json.dumps(envelopes),
                ),
            )
            event(db, "stored")
            return mid

    def send(self, message: str, *, topic: str | None = None) -> bool:
        topic = topic or self.options.recovery
        self.store(self.options.member, topic, message)
        # Push carries a generic notice, never the private message.
        return self.notify(
            self.options.recovery
            if topic == self.options.recovery
            else self.options.security
        )

    def send_test(self, device: str) -> str:
        with self.transaction() as db:
            member = approved(db, device)["member"]
        return self.store(
            member,
            self.options.security,
            "Teste privado aberto. Confira a confirmação no terminal.",
            device,
        )

    def receipt(self, device: str, mid: str) -> bool:
        with self.transaction() as db:
            return bool(
                db.execute(
                    "SELECT 1 FROM inbox.receipts WHERE device=? AND id=? AND opened=1",
                    (device, mid),
                ).fetchone()
            )

    def metadata(self, device: str) -> Json:
        require(re.fullmatch("[0-9a-f]{32}", device))
        with self.transaction() as db:
            row = db.execute("SELECT * FROM devices WHERE id=?", (device,)).fetchone()
            if not row:
                return {"missing": True}
            topics = self.allowed(row["member"])
            state: Json = {"approved": False, "proof": row["proof"]}
            if not row["pending_until"]:
                items = [
                    {
                        "id": m["id"],
                        "topic": m["topic"],
                        "created": m["created"],
                        "once": bool(m["once_only"]),
                    }
                    for m in db.execute(
                        "SELECT * FROM inbox.messages WHERE member=? ORDER BY rowid DESC",
                        (row["member"],),
                    )
                    if m["topic"] in topics and device in json.loads(m["envelopes"])
                ]
                state = {"approved": True, "topics": topics, "items": items}
            return {"envelope": box(row["spki"], json.dumps(state).encode())}

    def confirm(self, action: str, data: Json) -> Json:
        device = data["device"]
        with self.transaction() as db:
            if action == "confirm":
                require(
                    db.execute(
                        "UPDATE devices SET proof=NULL WHERE id=? AND proof=? AND pending_until IS NOT NULL",
                        (device, data["proof"]),
                    ).rowcount
                )
            else:
                topics = self.allowed(approved(db, device)["member"])
                mid = data["id"]
                if action == "ack":
                    require(
                        db.execute(
                            "UPDATE inbox.receipts SET opened=1 WHERE device=? AND id=? AND proof=? AND redeemed=1 AND opened=0",
                            (device, mid, digest(data["receipt"])),
                        ).rowcount
                    )
                else:
                    require(
                        db.execute(
                            "DELETE FROM inbox.deletions WHERE device=? AND message=? AND proof=?",
                            (device, mid, digest(data["token"])),
                        ).rowcount
                    )
                    item = db.execute(
                        "SELECT * FROM inbox.messages WHERE id=? AND once_only=0",
                        (mid,),
                    ).fetchone()
                    require(
                        item
                        and item["topic"] in topics
                        and remove_copy(db, item, device)
                    )
            event(db, action, device)
        return {"ok": True}

    def push(self, method: str, path: str, payload: Json | None = None) -> Json:
        opts = self.options
        require(opts.push)
        auth = None
        if opts.reader and opts.writer:
            auth = (
                ("writer", opts.writer.get_secret_value())
                if path == "/"
                else ("reader", opts.reader.get_secret_value())
            )
        response = httpx.request(
            method,
            str(opts.push) + path,
            json=payload,
            headers={"Cache": "no", "Firebase": "no"},
            auth=auth,
            follow_redirects=False,
            trust_env=False,
            timeout=4,
        )
        require(response.is_success)
        data = response.json()
        require(isinstance(data, dict))
        return dict(data)

    def notify(self, topic: str) -> bool:
        try:
            self.push(
                "POST",
                "/",
                {
                    "topic": topic,
                    "message": "[LOG] Atividade administrativa. Abra o leitor protegido e confirme sua identidade.",
                },
            )
            return True
        except (ValueError, httpx.HTTPError):
            return False

    def clean(self) -> None:
        with self.transaction() as db:
            row = db.execute("SELECT push FROM removals LIMIT 1").fetchone()
            if row:
                self.remove(json.loads(row[0]))
                db.execute("DELETE FROM removals WHERE push=?", (row[0],))

    def remove(self, sub: Json) -> None:
        require(
            self.push(
                "DELETE",
                "/v1/webpush",
                {"endpoint": sub["endpoint"], "auth": sub["auth"]},
            ).get("success")
            is True
        )

    def begin(self, action: str, data: Json) -> Json:
        require(action in ("pair", "read", "subscribe", "unsubscribe"))
        options: PublicKeyCredentialCreationOptions | PublicKeyCredentialRequestOptions
        params: Json = {"action": action}
        expires = clock() + 60
        with self.transaction() as db:
            require(
                db.execute("SELECT COUNT(*) FROM inbox.pending").fetchone()[0] < 128
            )
            if action == "pair":
                grant = db.execute(
                    "DELETE FROM tickets WHERE hash=? RETURNING expires,member",
                    (digest(data["code"]),),
                ).fetchone()
                require(
                    grant
                    and db.execute(
                        "SELECT COUNT(*) FROM devices WHERE member=?",
                        (grant["member"],),
                    ).fetchone()[0]
                    < 12
                )
                member = params["member"] = grant["member"]
                self.allowed(member)
                db.execute(
                    "INSERT OR IGNORE INTO generations(member) VALUES(?)", (member,)
                )
                params["generation"] = db.execute(
                    "SELECT version FROM generations WHERE member=?", (member,)
                ).fetchone()[0]
                expires = min(expires, grant[0])
                spki = params["spki"] = data["spki"]
                options = generate_registration_options(
                    rp_name=self.rp,
                    rp_id=self.rp,
                    user_name="Admin " + secrets.token_hex(4),
                    authenticator_selection=AuthenticatorSelectionCriteria(
                        user_verification=UV
                    ),
                )
            else:
                device = params["device"] = data["device"]
                row = approved(db, device)
                params["member"] = row["member"]
                self.allowed(row["member"])
                require(
                    "app" not in data
                    and db.execute(
                        "SELECT COUNT(*) FROM inbox.pending WHERE json_extract(params,'$.device')=?",
                        (device,),
                    ).fetchone()[0]
                    < 6
                )
                if action == "read" and "id" in data:
                    require(re.fullmatch("[a-f0-9]{32}", data["id"]))
                    params["message"] = data["id"]
                spki = row["spki"]
                if action == "subscribe":
                    require(self.options.push)
                    params["subscription"] = validated_subscription(
                        data["subscription"]
                    )
                options = generate_authentication_options(
                    rp_id=self.rp,
                    user_verification=UV,
                    allow_credentials=[
                        PublicKeyCredentialDescriptor(id=row["credential"])
                    ],
                )
            public = json.loads(options_to_json(options))
            public.pop("challenge")
            handle = secrets.token_urlsafe(32)
            params["challenge"] = b64(options.challenge)
            challenge = seal(spki, options.challenge)
            db.execute(
                "INSERT INTO inbox.pending VALUES(?,?,?)",
                (handle, expires, json.dumps(params)),
            )
            return {"id": handle, "options": public, "sealed": challenge}

    def finish(self, handle: str, response: Json) -> Json:
        # Commit consumption separately. Failed signatures cannot replay a challenge.
        with self.transaction() as db:
            row = db.execute(
                "DELETE FROM inbox.pending WHERE id=? RETURNING params,expires",
                (handle,),
            ).fetchone()
            require(row)
        params = json.loads(row[0])
        try:
            with self.transaction() as db:
                require(clock() < row[1])
                result = self.verify(db, params, response)
        except Exception:
            with self.transaction() as db:
                event(db, "denied", params.get("device", ""))
                count = db.execute(
                    "SELECT COUNT(*) FROM events WHERE at>? AND action='denied'",
                    (clock() - 60,),
                ).fetchone()[0]
            if count == 3:
                self.notify(self.options.security)
            raise
        if params["action"] == "pair":
            self.notify(self.options.security)
        return result

    def verify(self, db: sqlite3.Connection, params: Json, response: Json) -> Json:
        if "response" in response:
            client = json.loads(
                base64.urlsafe_b64decode(response["response"]["clientDataJSON"] + "===")
            )
            require(not client.get("crossOrigin") and "topOrigin" not in client)
        self.allowed(params["member"])
        args: Json = {
            "credential": response,
            "expected_challenge": unb64(params["challenge"]),
            "expected_origin": self.options.origin,
            "expected_rp_id": self.rp,
            "require_user_verification": True,
        }
        action = params["action"]
        if action == "pair":
            require(
                params["generation"]
                == db.execute(
                    "SELECT version FROM generations WHERE member=?",
                    (params["member"],),
                ).fetchone()[0]
            )
            registration = verify_registration_response(**args)
            device = fingerprint(registration.credential_id, params["spki"])
            db.execute(
                "INSERT INTO devices VALUES(?,?,?,?,?,?,NULL,?,?)",
                (
                    device,
                    params["spki"],
                    registration.credential_id,
                    registration.credential_public_key,
                    registration.sign_count,
                    clock() + 300,
                    params["member"],
                    secrets.token_urlsafe(32),
                ),
            )
            event(db, "pending", device)
            return {"device": device}
        device = params["device"]
        row = approved(db, device)
        proof = verify_authentication_response(
            **args,
            credential_public_key=row["verifier"],
            credential_current_sign_count=row["counter"],
        )
        require(proof.credential_id == row["credential"])
        db.execute(
            "UPDATE devices SET counter=? WHERE id=?", (proof.new_sign_count, device)
        )
        event(db, action, device)
        if action == "read":
            topics = self.allowed(row["member"])
            mid = params.get("message")
            for item in db.execute(
                "SELECT * FROM inbox.messages WHERE member=? AND (? IS NULL OR id=?) ORDER BY rowid",
                (row["member"], mid, mid),
            ):
                envelope = json.loads(item["envelopes"]).get(device)
                if not envelope or item["topic"] not in topics:
                    continue
                mid = item["id"]
                deletion = None
                if item["once_only"]:
                    db.execute("DELETE FROM inbox.messages WHERE id=?", (mid,))
                else:
                    deletion = secrets.token_urlsafe(32)
                    db.execute(
                        "INSERT INTO inbox.deletions VALUES(?,?,?,?)",
                        (
                            digest(deletion),
                            device,
                            mid,
                            min(item["expires"], clock() + 45),
                        ),
                    )
                test = db.execute(
                    "UPDATE inbox.receipts SET redeemed=1 WHERE device=? AND id=?",
                    (device, mid),
                ).rowcount
                return {
                    "envelope": envelope,
                    "expires": item["expires"],
                    "deletion": deletion,
                    "test": bool(test),
                }
            require(mid is None)
            return {"envelope": None}
        sub = params.get("subscription")
        old = json.loads(row["push"]) if row["push"] else None
        if sub:
            for other in db.execute(
                "SELECT push FROM devices WHERE id<>? AND push IS NOT NULL UNION ALL SELECT push FROM removals",
                (device,),
            ):
                require(json.loads(other[0])["endpoint"] != sub["endpoint"])
            require(
                self.push(
                    "POST",
                    "/v1/webpush",
                    {**sub, "topics": [self.options.security, self.options.recovery]},
                ).get("success")
                is True
            )
        if old and (not sub or old["endpoint"] != sub["endpoint"]):
            self.remove(old)
        db.execute(
            "UPDATE devices SET push=? WHERE id=?",
            (json.dumps(sub) if sub else None, device),
        )
        return {"ok": True}

    def dispatch(self, action: str, data: Json) -> Json:
        if action == "status":
            return self.metadata(data["device"])
        if action in ("confirm", "ack", "delete"):
            return self.confirm(action, data)
        if action == "config":
            if not self.options.push:
                return {"key": None}
            return {"key": self.push("GET", "/v1/config")["web_push_public_key"]}
        if action == "verify":
            return self.finish(data["id"], data["response"])
        return self.begin(action, data)


def remove_copy(db: sqlite3.Connection, item: sqlite3.Row, device: str) -> bool:
    boxes = json.loads(item["envelopes"])
    if not boxes.pop(device, None):
        return False
    if boxes:
        db.execute(
            "UPDATE inbox.messages SET envelopes=? WHERE id=?",
            (json.dumps(boxes), item["id"]),
        )
    else:
        db.execute("DELETE FROM inbox.messages WHERE id=?", (item["id"],))
    return True


def approved(db: sqlite3.Connection, device: str) -> sqlite3.Row:
    row = db.execute(
        "SELECT * FROM devices WHERE id=? AND pending_until IS NULL", (device,)
    ).fetchone()
    if row is None:
        raise ValueError("[ERRO] Dispositivo indisponível. Confira a aprovação.")
    return cast(sqlite3.Row, row)


def validated_subscription(value: Json) -> Json:
    require(set(value) == {"auth", "endpoint", "p256dh"})
    url = urlsplit(value["endpoint"])
    require(
        url.scheme == "https"
        and url.netloc
        in {
            "web.push.apple.com",
            "fcm.googleapis.com",
            "updates.push.services.mozilla.com",
        }
        and len(value["endpoint"]) <= 2048
        and not url.fragment
    )
    require(
        re.fullmatch("[a-zA-Z0-9_-]{22}", value["auth"])
        and re.fullmatch("[a-zA-Z0-9_-]{87}", value["p256dh"])
    )
    return value


def create_app() -> FastAPI:
    service = Mailbox(Options())

    async def sweep() -> None:
        while True:
            await asyncio.sleep(15)
            with suppress(httpx.HTTPError, ValueError, sqlite3.Error):
                await asyncio.to_thread(service.clean)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        service.devices()
        task = asyncio.create_task(sweep())
        try:
            yield
        finally:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/reader.json")
    async def reader_config() -> JSONResponse:
        return JSONResponse(
            {
                "origin": service.options.origin,
                "rpId": service.rp,
                "storage": service.options.storage,
            },
            headers={"Cache-Control": "no-store"},
        )

    @app.post("/vault/{action}")
    async def handle(action: str, request: Request) -> JSONResponse:
        headers = {
            "Cache-Control": "private, no-store",
            "Referrer-Policy": "no-referrer",
        }
        try:
            require(
                request.headers.get("origin") == service.options.origin
                and not request.query_params
            )
            require(
                request.headers.get("content-type") == "application/json"
                and 0 < int(request.headers.get("content-length", "0")) <= 16384
            )
            body = await request.json()
            require(isinstance(body, dict))
            return JSONResponse(
                await run_in_threadpool(service.dispatch, action, body), headers=headers
            )
        except (
            KeyError,
            ValueError,
            TypeError,
            AttributeError,
            OverflowError,
            WebAuthnException,
            sqlite3.Error,
            httpx.HTTPError,
        ):
            return JSONResponse(
                {
                    "error": "[ERRO] Acesso recusado. Confira o dispositivo e solicite outro convite se necessário."
                },
                status_code=403,
                headers=headers,
            )

    return app
