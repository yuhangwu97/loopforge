"""Local workspace identity. Raw access keys are never stored in the run database."""

from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import sqlite3
import stat
import time
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, Field

from loopforge.db import DB_PATH
from loopforge.paths import state_dir

router = APIRouter(prefix="/api/v1/auth")
SESSION_TTL = 12 * 3600


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def owner_key() -> str:
    file = state_dir() / "owner.key"
    if not file.exists():
        with os.fdopen(os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as stream:
            stream.write("lf_" + secrets.token_urlsafe(32) + "\n")
    info = file.lstat()
    if not stat.S_ISREG(info.st_mode) or (os.name == "posix" and info.st_mode & 0o077):
        raise RuntimeError("Owner key must be a private regular file (0600).")
    key = file.read_text().strip()
    if not re.fullmatch(r"lf_[\w-]{43}", key):
        raise RuntimeError("Invalid owner.key in the private LoopForge directory.")
    return key


@contextmanager
def store():
    # A different run database has its own grants, tickets and browser sessions.
    workspace = digest(str(Path(DB_PATH).resolve()))[:24]
    path = state_dir() / f"access-{workspace}.sqlite"
    if path.is_symlink():
        raise RuntimeError("Invalid access database.")
    with closing(sqlite3.connect(path)) as conn, conn:
        if os.name == "posix" and path.stat().st_mode & 0o077:
            path.chmod(0o600)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        yield conn


def init_access():
    owner = digest(owner_key())
    with store() as conn:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS members (
                id TEXT PRIMARY KEY, name TEXT COLLATE NOCASE UNIQUE NOT NULL,
                role TEXT NOT NULL, key_hash TEXT UNIQUE NOT NULL, created INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                hash TEXT PRIMARY KEY, member TEXT REFERENCES members(id) ON DELETE CASCADE,
                expires INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS tickets (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
        """)
        # Replacing the local owner key invalidates existing owner sessions.
        conn.execute("DELETE FROM members WHERE id='owner' AND key_hash<>?", (owner,))
        conn.execute(
            "INSERT OR IGNORE INTO members VALUES ('owner','Local owner','owner',?,?)",
            (owner, int(time.time())),
        )
        conn.execute("DELETE FROM sessions WHERE expires<=?", (time.time(),))
        conn.execute("DELETE FROM tickets WHERE expires<=?", (time.time(),))


def issue_ticket() -> str:
    """Local CLI only. A ticket can be exchanged once and never authenticates API calls."""
    init_access()
    ticket = "once_" + secrets.token_urlsafe(32)
    with store() as conn:
        conn.execute("INSERT INTO tickets VALUES (?,?)", (digest(ticket), time.time() + 60))
    return ticket


def cookie_name(request: Request) -> str:
    return f"lf_session_{request.url.port or 80}"


def identity(request: Request):
    auth = request.headers.get("authorization")
    with store() as conn:
        if auth is not None:
            if not auth.startswith("Bearer "):
                return None
            person = conn.execute(
                "SELECT id,name,role FROM members WHERE key_hash=?", (digest(auth[7:]),)
            ).fetchone()
        else:
            session = request.cookies.get(cookie_name(request), "")
            person = conn.execute(
                "SELECT id,name,role FROM sessions JOIN members ON member=id "
                "WHERE hash=? AND expires>?", (digest(session), time.time())
            ).fetchone()
    return dict(person) if person else None


def allowed(request: Request, role: str) -> bool:
    path = request.url.path
    if role == "owner" or path == "/api/v1/auth/logout":
        return True
    if path.startswith("/api/v1/auth/"):
        return path == "/api/v1/auth/me" and request.method == "GET"
    if request.method == "GET":
        return not path.endswith("/events")
    if request.method == "POST":
        if path in ("/api/v1/workflows/validate", "/api/v1/workflows/import"):
            return True
        return role == "operator" and path == "/api/v1/workflows/run"
    return False


async def workspace_access(request: Request, call_next):
    """Check origin and credentials before dispatch, including newly added endpoints."""
    path = request.url.path
    host = request.headers.get("host", "")
    local = re.fullmatch(r"(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?", host)
    origin = request.headers.get("origin")
    expected = f"{request.url.scheme}://{host}"
    public_origin = os.getenv("LOOPFORGE_PUBLIC_ORIGIN", "")
    if not local and not (expected.startswith("https://") and expected == public_origin):
        return JSONResponse({"detail": "Unrecognized server address."}, status_code=403)
    if origin and origin != expected:
        return JSONResponse({"detail": "Use the same origin as the dashboard."}, status_code=403)
    if request.method == "GET" and path in ("/docs", "/openapi.json", "/redoc"):
        return RedirectResponse("/api/v1" + path)
    public = (request.method == "GET" and (
        path in ("/", "/health") or path.startswith("/assets/")
    )) or (request.method == "POST" and path == "/api/v1/auth/login")
    if not public:
        member = identity(request)
        if not member:
            return JSONResponse({"detail": "Sign in to LoopForge."}, status_code=401)
        if not allowed(request, member["role"]):
            return JSONResponse({"detail": "This action requires the workspace owner."}, status_code=403)
        request.state.member = member
    if request.method not in ("GET", "HEAD") and not origin and not request.headers.get("authorization"):
        return JSONResponse({"detail": "Use a same-origin page or a bearer key."}, status_code=403)
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Frame-Options"] = "DENY"
    if not path.startswith("/assets/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@router.post("/login")
async def login(request: Request, response: Response):
    # Avoid validation responses echoing a credential or storing it in a URL.
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > 1024:
            raise HTTPException(413, "Invalid sign-in request.")
        data.extend(chunk)
    try:
        body = json.loads(data)
    except (ValueError, RecursionError):
        body = None
    key = body.get("key") if isinstance(body, dict) else None
    if not isinstance(key, str) or not key.isascii():
        raise HTTPException(401, "Invalid access key.")
    with store() as conn:
        hashed = digest(key.strip())
        if key.startswith("once_"):
            found = conn.execute(
                "DELETE FROM tickets WHERE hash=? AND expires>?", (hashed, time.time())
            ).rowcount
            member = conn.execute("SELECT id,name,role FROM members WHERE id='owner'").fetchone() if found else None
        else:
            member = conn.execute(
                "SELECT id,name,role FROM members WHERE key_hash=?", (hashed,)
            ).fetchone()
        if not member:
            raise HTTPException(401, "Invalid key or expired sign-in link.")
        previous = request.cookies.get(cookie_name(request), "")
        conn.execute("DELETE FROM sessions WHERE hash=? OR expires<=?", (digest(previous), time.time()))
        token = secrets.token_urlsafe(32)
        conn.execute("INSERT INTO sessions VALUES (?,?,?)", (
            digest(token), member["id"], time.time() + SESSION_TTL
        ))
    response.set_cookie(
        cookie_name(request), token, max_age=SESSION_TTL, httponly=True,
        secure=request.url.scheme == "https", samesite="strict", path="/api/v1",
    )
    return dict(member)


@router.get("/me")
def me(request: Request):
    return request.state.member


@router.post("/logout")
def logout(request: Request, response: Response):
    with store() as conn:
        token = request.cookies.get(cookie_name(request), "")
        conn.execute("DELETE FROM sessions WHERE hash=?", (digest(token),))
    response.delete_cookie(cookie_name(request), path="/api/v1")
    return {"signed_out": True}


class Member(BaseModel):
    name: str = Field(min_length=1, max_length=48)
    role: Literal["viewer", "operator"]


@router.get("/members")
def members():
    with store() as conn:
        return [dict(row) for row in conn.execute(
            "SELECT id,name,role,created FROM members ORDER BY created"
        )]


@router.post("/members", status_code=201)
def grant(member: Member):
    name = member.name.strip()
    if not name or not name.isprintable():
        raise HTTPException(422, "Enter a member name.")
    key = "lf_" + secrets.token_urlsafe(32)
    uid = secrets.token_hex(8)
    with store() as conn:
        try:
            conn.execute("INSERT INTO members VALUES (?,?,?,?,?)", (
                uid, name, member.role, digest(key), int(time.time())
            ))
        except sqlite3.IntegrityError:
            raise HTTPException(409, "This name is already in use.") from None
    return {"id": uid, "key": key}


@router.delete("/members/{uid}")
def revoke(uid: str):
    with store() as conn:
        if not conn.execute("DELETE FROM members WHERE id=? AND role!='owner'", (uid,)).rowcount:
            raise HTTPException(404, "No revocable member with this ID.")
    return {"revoked": True}
