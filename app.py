"""BlkLabs Construction Oversight: a WSGI app that uses only the Python standard library.

Run on this computer:  python app.py
Run when hosted:       python serve.py
Other commands:        python app.py --help
"""
import argparse
import csv
import getpass
import hashlib
import hmac
import io
import json
import os
import re
import secrets
import sqlite3
import threading
import time
from contextlib import closing
from datetime import date
from decimal import Decimal, InvalidOperation
from http.cookies import CookieError, SimpleCookie
from pathlib import Path
from socketserver import ThreadingMixIn
from urllib.parse import urlsplit
from wsgiref.simple_server import WSGIServer, make_server

import blkbooks
from common import ApiError, insert, rows

ROOT = Path(__file__).resolve().parent
SESSION_SECONDS = 12 * 3600
RESET_SECONDS = 24 * 3600
BACKUPS_KEPT = 14
MAX_BODY = 1_000_000
MAX_IMPORT = 8_000_000  # only for people who are signed in
MAX_CENTS = 10 ** 14
CATEGORIES = ("labor", "material", "equipment", "subcontract", "other")
STATIC = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/import.js": ("import.js", "text/javascript; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
}


# ---------- input rules ----------

def money(value, label="Amount"):
    """'1,234.50' -> 123450. Never goes through floating point."""
    try:
        cents = Decimal(str(value).replace(",", "").strip()) * 100
        if not cents.is_finite() or cents != cents.to_integral_value():
            raise ValueError
    except (InvalidOperation, ValueError):
        raise ApiError(400, f"{label} must be a number with at most 2 decimals")
    if abs(cents) > MAX_CENTS:
        raise ApiError(400, f"{label} is too large")
    return int(cents)


def text(label, required=True, limit=200):
    def check(value):
        value = str(value or "").strip()
        if required and not value:
            raise ApiError(400, f"{label} is required")
        if len(value) > limit:
            raise ApiError(400, f"{label} is too long")
        return value
    return check


def amount(label, optional=False, negative=True):
    def check(value):
        if value is None or str(value).strip() == "":
            if optional:
                return None
            raise ApiError(400, f"{label} is required")
        cents = money(value, label)
        if cents < 0 and not negative:
            raise ApiError(400, f"{label} cannot be negative")
        return cents
    return check


def choice(label, *options):
    def check(value):
        if value not in options:
            raise ApiError(400, f"{label} is not valid")
        return value
    return check


def day(value):
    try:
        return date.fromisoformat(str(value)).isoformat()
    except ValueError:
        raise ApiError(400, "Enter a valid date")


def ref(label, required=True):
    def check(value):
        if value in (None, ""):
            if required:
                raise ApiError(400, f"{label} is required")
            return None
        try:
            return int(value)
        except (TypeError, ValueError):
            raise ApiError(400, f"{label} is not valid")
    return check


def percent(value):
    """'10' -> 1000 (hundredths of a percent)."""
    rate = amount("Retention", negative=False)(value)
    if rate > 10_000:
        raise ApiError(400, "Retention cannot be more than 100%")
    return rate


def currency(value):
    value = str(value or "").strip().upper()
    if not re.fullmatch(r"[A-Z]{3}", value):
        raise ApiError(400, "Currency must be a 3-letter code such as USD")
    return value


PROJECT_FIELDS = {
    "code": text("Project code", limit=30),
    "name": text("Project name"),
    "client": text("Client", required=False),
    "role": choice("Your role", "general_contractor", "subcontractor", "manager", "design"),
    "status": choice("Status", "active", "on_hold", "complete"),
    "currency": currency,
    "contract_value": amount("Contract value", negative=False),
}
RESOURCES = {
    "lines": {
        "code": text("Cost code", limit=30),
        "name": text("Description"),
        "category": choice("Category", *CATEGORIES),
        "budget": amount("Budget", negative=False),
        "remaining": amount("Still to commit", optional=True, negative=False),
    },
    "changes": {
        "number": text("Number", limit=30),
        "title": text("Title"),
        "date": day,
        "status": choice("Status", "pending", "approved", "rejected"),
        "line_id": ref("Cost code", required=False),
        "revenue": amount("Contract change"),
        "cost": amount("Budget change"),
    },
    "commitments": {
        "number": text("Number", limit=30),
        "vendor": text("Vendor"),
        "kind": choice("Type", "purchase_order", "subcontract"),
        "date": day,
        "status": choice("Status", "draft", "approved", "closed"),
        "line_id": ref("Cost code"),
        "amount": amount("Amount", negative=False),
    },
    "costs": {
        "date": day,
        "line_id": ref("Cost code"),
        "commitment_id": ref("Commitment", required=False),
        "vendor": text("Vendor", required=False),
        "reference": text("Reference", required=False, limit=80),
        "description": text("Description", required=False, limit=500),
        "amount": amount("Amount"),
    },
    "billings": {
        "number": text("Number", limit=30),
        "date": day,
        "description": text("Description", required=False, limit=500),
        "status": choice("Status", "draft", "submitted", "approved"),
        "work": amount("Work billed", negative=False),
        "retention_rate": percent,
        "released": amount("Retention released", negative=False),
        "deductions": lambda value: amount("Other deductions", negative=False)(value or 0),
        "received": amount("Received", negative=False),
    },
}


def clean(fields, body):
    return {name: check(body.get(name)) for name, check in fields.items()}


# ---------- cost rules ----------

def bill(billing):
    """Add the calculated amounts to one billing. Half a cent rounds up."""
    retention = (billing["work"] * billing["retention_rate"] + 5_000) // 10_000
    net = billing["work"] - retention - billing["deductions"] + billing["released"]
    return dict(billing, retention=retention, net=net, unpaid=net - billing["received"])


def summarize(project, lines, changes, commitments, costs, billings, receipts):
    """The one place where cost figures are calculated."""
    billed = {}
    for c in costs:
        if c["commitment_id"]:
            billed[c["commitment_id"]] = billed.get(c["commitment_id"], 0) + c["amount"]
    commitments = [dict(c, billed=billed.get(c["id"], 0)) for c in commitments]

    rows = []
    for line in lines:
        own = [c for c in commitments if c["line_id"] == line["id"] and c["status"] != "draft"]
        approved = sum(c["cost"] for c in changes
                       if c["line_id"] == line["id"] and c["status"] == "approved")
        revised = line["budget"] + approved
        actual = sum(c["amount"] for c in costs if c["line_id"] == line["id"])
        # A closed commitment has nothing left to bill.
        open_commitment = sum(max(c["amount"] - c["billed"], 0)
                              for c in own if c["status"] == "approved")
        known = actual + open_commitment
        remaining = line["remaining"]
        if remaining is None:
            remaining = max(revised - known, 0)
        forecast = known + remaining
        rows.append(dict(line, approved_changes=approved, revised_budget=revised,
                         committed=sum(c["amount"] for c in own), actual=actual,
                         open_commitment=open_commitment, to_commit=remaining,
                         forecast=forecast, variance=revised - forecast))

    names = ("budget", "approved_changes", "revised_budget", "committed", "actual",
             "open_commitment", "to_commit", "forecast", "variance")
    totals = {n: sum(r[n] for r in rows) for n in names}
    revenue = sum(c["revenue"] for c in changes if c["status"] == "approved")
    totals["revised_contract"] = project["contract_value"] + revenue
    totals["margin"] = totals["revised_contract"] - totals["forecast"]
    totals["pending_revenue"] = sum(c["revenue"] for c in changes if c["status"] == "pending")
    totals["pending_cost"] = sum(c["cost"] for c in changes if c["status"] == "pending")

    billings = [bill(b) for b in billings]
    sent = [b for b in billings if b["status"] != "draft"]
    totals["billed"] = sum(b["work"] for b in sent)
    totals["left_to_bill"] = totals["revised_contract"] - totals["billed"]
    totals["retention_held"] = sum(b["retention"] - b["released"] for b in sent)
    totals["received"] = sum(b["received"] for b in sent)
    totals["unpaid"] = sum(b["unpaid"] for b in sent)
    totals["other_received"] = sum(r["amount"] for r in receipts)
    totals["cash"] = totals["received"] + totals["other_received"] - totals["actual"]
    return {"project": project, "lines": rows, "changes": changes, "commitments": commitments,
            "costs": costs, "billings": billings, "receipts": receipts, "totals": totals}


# ---------- storage ----------

def hash_password(password, salt=None):
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=2 ** 14, r=8, p=1)
    return f"{salt.hex()}${digest.hex()}"


def password_matches(password, stored):
    salt = bytes.fromhex(stored.split("$")[0])
    return hmac.compare_digest(hash_password(password, salt), stored)


DUMMY_HASH = hash_password(secrets.token_hex(16))


def token_hash(token):
    return hashlib.sha256(str(token).encode()).hexdigest()


def new_password(value):
    password = str(value or "")
    if not 10 <= len(password) <= 200:
        raise ApiError(400, "Password must have 10 to 200 characters")
    return hash_password(password)


def new_user(body, access):
    email = text("Email")(body.get("email")).lower()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+", email):
        raise ApiError(400, "Enter a valid email")
    return {"email": email, "name": text("Name")(body.get("name")),
            "password_hash": new_password(body.get("password")), "access": access}


class App:
    def __init__(self, db_path):
        self.db_path = str(db_path)
        self.failures = {}
        db = self.connect()
        db.execute("PRAGMA journal_mode=WAL")
        self.upgrade(db)
        db.close()

    @staticmethod
    def upgrade(db):
        """Add anything a database from an earlier version lacks. Safe to repeat."""
        db.executescript((ROOT / "schema.sql").read_text(encoding="utf-8"))
        if "deductions" not in [r["name"] for r in db.execute("PRAGMA table_info(billings)")]:
            db.execute("ALTER TABLE billings ADD COLUMN "
                       "deductions INTEGER NOT NULL DEFAULT 0 CHECK (deductions >= 0)")

    def connect(self):
        db = sqlite3.connect(self.db_path, timeout=10, isolation_level=None)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        return db

    # ---------- backups ----------

    def backup(self, label=None):
        """Make a complete, checked copy, safe while the app is in use."""
        folder = Path(self.db_path).parent / "backups"
        folder.mkdir(exist_ok=True)
        target = folder / f"cost-control-{label or date.today().isoformat()}.db"
        copies = 1
        while label and target.exists():  # a named backup never replaces an earlier one
            copies += 1
            target = folder / f"cost-control-{label}-{copies}.db"
        partial = target.with_suffix(".partial")
        partial.unlink(missing_ok=True)
        with closing(self.connect()) as db, closing(sqlite3.connect(partial)) as copy:
            db.backup(copy)
            copy.execute("PRAGMA journal_mode=DELETE")
            check_database(copy)
        partial.replace(target)
        daily = sorted(folder.glob("cost-control-????-??-??.db"))
        for old in daily[:-BACKUPS_KEPT]:
            old.unlink()
        return target

    def restore(self, source):
        """Replace all data with a backup. The current data is saved first."""
        if not Path(source).is_file():
            raise ValueError("That backup file does not exist")
        with closing(sqlite3.connect(source)) as copy:
            check_database(copy)
            saved = self.backup(time.strftime("before-restore-%Y%m%d-%H%M%S"))
            with closing(self.connect()) as db:
                copy.backup(db)
        with closing(self.connect()) as db:  # add tables newer than the backup, end old sign-ins
            self.upgrade(db)
            db.execute("DELETE FROM sessions")
            db.execute("DELETE FROM password_resets")
        return saved

    def start_daily_backups(self):
        def run():
            while True:
                try:
                    today = Path(self.db_path).parent / "backups" / f"cost-control-{date.today()}.db"
                    if not today.exists():
                        print("Backup made:", self.backup().name, flush=True)
                except Exception as e:  # keep trying every hour
                    print("BACKUP FAILED:", e, flush=True)
                time.sleep(3600)
        threading.Thread(target=run, daemon=True).start()

    # ---------- HTTP ----------

    def __call__(self, env, start_response):
        headers = [("X-Content-Type-Options", "nosniff"), ("Referrer-Policy", "same-origin"),
                   ("Cache-Control", "no-store"),
                   ("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'")]
        if os.environ.get("BLK_HTTPS") == "1":
            headers.append(("Strict-Transport-Security", "max-age=31536000"))
        path, method = env.get("PATH_INFO", "/"), env["REQUEST_METHOD"]
        if method == "GET" and path in STATIC:
            name, kind = STATIC[path]
            start_response("200 OK", headers + [("Content-Type", kind)])
            return [(ROOT / "static" / name).read_bytes()]

        db, status, kind = self.connect(), 200, "application/json"
        try:
            large = path.startswith("/api/blk-books/") and self.current_user(db, env)
            body = self.read_body(env, MAX_IMPORT if large else MAX_BODY) if method != "GET" else {}
            db.execute("BEGIN" if method == "GET" else "BEGIN IMMEDIATE")
            result = self.route(db, env, method, path, body, headers)
            db.execute("COMMIT")
            if isinstance(result, str):
                kind, payload = "text/csv; charset=utf-8", result.encode("utf-8-sig")
            else:
                payload = json.dumps(result).encode()
        except ApiError as e:
            status, payload = e.status, json.dumps({"error": e.message}).encode()
        except sqlite3.IntegrityError as e:
            message = ("That number, code or email is already used" if "UNIQUE" in str(e)
                       else "This record is linked to others, so that change is not allowed")
            status, payload = 409, json.dumps({"error": message}).encode()
        finally:
            if db.in_transaction:
                db.execute("ROLLBACK")
            db.close()
        start_response(f"{status} {'OK' if status == 200 else 'Error'}",
                       headers + [("Content-Type", kind)])
        return [payload]

    def read_body(self, env, limit):
        # JSON-only plus an origin check blocks cross-site form posts.
        if not env.get("CONTENT_TYPE", "").startswith("application/json"):
            raise ApiError(415, "Send JSON")
        origin = env.get("HTTP_ORIGIN")
        if origin and urlsplit(origin).netloc != env.get("HTTP_HOST"):
            raise ApiError(403, "Request came from another site")
        try:
            size = int(env.get("CONTENT_LENGTH") or 0)
        except ValueError:
            raise ApiError(400, "Bad request")
        if size > limit:
            raise ApiError(413, "That is too much data at once")
        try:
            body = json.loads(env["wsgi.input"].read(size) or b"{}")
        except ValueError:
            raise ApiError(400, "Bad request")
        if not isinstance(body, dict):
            raise ApiError(400, "Bad request")
        return body

    # ---------- sign-in ----------

    def token(self, env):
        try:
            cookie = SimpleCookie(env.get("HTTP_COOKIE", "")).get("session")
        except CookieError:
            cookie = None
        return token_hash(cookie.value) if cookie else ""

    def current_user(self, db, env):
        row = db.execute(
            """SELECT u.id, u.name, u.email, u.access, u.company_id, c.name AS company
               FROM sessions s JOIN users u ON u.id = s.user_id
               JOIN companies c ON c.id = u.company_id
               WHERE s.token_hash = ? AND s.expires_at > ?""",
            (self.token(env), int(time.time()))).fetchone()
        return dict(row) if row else None

    def start_session(self, db, user_id, headers):
        token = secrets.token_urlsafe(32)
        db.execute("DELETE FROM sessions WHERE expires_at < ?", (int(time.time()),))
        insert(db, "sessions", {"token_hash": token_hash(token), "user_id": user_id,
                                "expires_at": int(time.time()) + SESSION_SECONDS})
        self.set_cookie(headers, token, SESSION_SECONDS)

    @staticmethod
    def set_cookie(headers, value, age):
        secure = "; Secure" if os.environ.get("BLK_HTTPS") == "1" else ""
        headers.append(("Set-Cookie", f"session={value}; Path=/; HttpOnly; "
                                      f"SameSite=Strict; Max-Age={age}{secure}"))

    def login(self, db, body, headers):
        email = str(body.get("email") or "").strip().lower()
        user = db.execute("SELECT id, password_hash FROM users WHERE email = ?", (email,)).fetchone()
        self.check_password(email, body.get("password"), user["password_hash"] if user else None,
                            "Email or password is incorrect")
        self.start_session(db, user["id"], headers)

    def check_password(self, email, password, stored, message):
        now = time.time()
        recent = [t for t in self.failures.get(email, []) if now - t < 300]
        if len(recent) >= 5:
            raise ApiError(429, "Too many attempts. Try again in 5 minutes")
        matches = password_matches(str(password or "")[:200], stored or DUMMY_HASH)
        if not matches or not stored:
            if len(self.failures) > 10_000:
                self.failures.clear()
            self.failures[email] = recent + [now]
            raise ApiError(401, message)
        self.failures.pop(email, None)

    def change_password(self, db, user, body, headers):
        stored = db.execute("SELECT password_hash FROM users WHERE id = ?", (user["id"],)).fetchone()
        self.check_password(user["email"], body.get("current"), stored["password_hash"],
                            "Your current password is incorrect")
        self.set_password(db, user["id"], user["email"], body.get("password"))
        self.start_session(db, user["id"], headers)

    def set_password(self, db, user_id, email, password):
        """Also signs the person out everywhere and cancels unused reset links."""
        db.execute("UPDATE users SET password_hash = ? WHERE id = ?",
                   (new_password(password), user_id))
        db.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
        db.execute("DELETE FROM password_resets WHERE user_id = ?", (user_id,))
        self.failures.pop(email, None)

    @staticmethod
    def reset_token(db, user_id):
        token = secrets.token_urlsafe(32)
        db.execute("DELETE FROM password_resets WHERE user_id = ?", (user_id,))
        insert(db, "password_resets", {"token_hash": token_hash(token), "user_id": user_id,
                                       "expires_at": int(time.time()) + RESET_SECONDS})
        return token

    def use_reset(self, db, body):
        found = db.execute("""SELECT u.id, u.email FROM password_resets r JOIN users u ON u.id = r.user_id
                              WHERE r.token_hash = ? AND r.expires_at > ?""",
                           (token_hash(body.get("token")), int(time.time()))).fetchone()
        if not found:
            raise ApiError(400, "This link has expired or was already used. Ask your admin for a new one")
        self.set_password(db, found["id"], found["email"], body.get("password"))

    # ---------- routes ----------

    def route(self, db, env, method, path, body, headers):
        if path == "/healthz" and method == "GET":
            db.execute("SELECT COUNT(*) FROM companies").fetchone()
            return {"ok": True}
        parts = path.strip("/").split("/")
        if parts[0] != "api":
            raise ApiError(404, "Not found")
        parts = parts[1:]
        user = self.current_user(db, env)
        setup_code = os.environ.get("BLK_SETUP_CODE", "")

        if parts == ["me"] and method == "GET":
            empty = not db.execute("SELECT 1 FROM users").fetchone()
            return {"user": user, "setup": empty, "setup_code": bool(setup_code)}
        if parts == ["setup"] and method == "POST":
            if db.execute("SELECT 1 FROM users").fetchone():
                raise ApiError(403, "Setup is already done")
            given = str(body.get("setup_code") or "").strip()
            if setup_code and not hmac.compare_digest(given.encode(), setup_code.encode()):
                raise ApiError(403, "The setup code is incorrect")
            company = insert(db, "companies", {"name": text("Company")(body.get("company"))})
            self.start_session(db, insert(db, "users", dict(new_user(body, "admin"),
                                                            company_id=company)), headers)
            return {"ok": True}
        if parts == ["login"] and method == "POST":
            self.login(db, body, headers)
            return {"ok": True}
        if parts == ["reset"] and method == "POST":
            self.use_reset(db, body)
            return {"ok": True}
        if not user:
            raise ApiError(401, "Sign in first")
        if parts == ["password"] and method == "POST":
            self.change_password(db, user, body, headers)
            return {"ok": True}
        if parts == ["logout"] and method == "POST":
            db.execute("DELETE FROM sessions WHERE token_hash = ?", (self.token(env),))
            self.set_cookie(headers, "", 0)
            return {"ok": True}
        if parts[0] == "users":
            return self.users(db, user, method, parts[1:], body)
        if method != "GET" and user["access"] == "viewer":
            raise ApiError(403, "Your access is view only")
        if parts == ["sample"] and method == "POST":
            return {"id": add_sample(db, user)}
        if parts == ["blk-books", "preview"] and method == "POST":
            return blkbooks.preview(db, user["company_id"], body.get("backup"))
        if parts == ["blk-books", "import"] and method == "POST":
            return self.import_blk_books(db, user, body)
        if parts[0] != "projects":
            raise ApiError(404, "Not found")
        return self.projects(db, user, method, parts[1:], body, headers)

    def import_blk_books(self, db, user, body):
        done = blkbooks.run(db, user, body.get("backup"), body.get("projects"),
                            body.get("choices") or {}, self.log)
        for project in done:  # the cash here must equal the balance in Blk Books, or nothing is saved
            loaded = self.load(db, self.find(db, "projects", project["id"], "company_id", user["company_id"]))
            if loaded["totals"]["cash"] != project["balance"]:
                raise ApiError(500, f"{project['name']} does not match Blk Books. Nothing was imported")
        return {"projects": done}

    def users(self, db, user, method, parts, body):
        if user["access"] != "admin":
            raise ApiError(403, "Only an admin can manage the team")
        if parts:
            return self.person(db, user, method, parts, body)
        if method == "GET":
            return rows(db, "SELECT id, name, email, access FROM users WHERE company_id = ? "
                            "ORDER BY name", user["company_id"])
        if method != "POST":
            raise ApiError(405, "Not allowed")
        access = choice("Access", "admin", "manager", "viewer")(body.get("access"))
        new = insert(db, "users", dict(new_user(body, access), company_id=user["company_id"]))
        self.log(db, user, None, "created", "users", new, None, {"access": access})
        return {"id": new}

    def person(self, db, user, method, parts, body):
        person = self.find(db, "users", parts[0], "company_id", user["company_id"])
        if parts[1:] == ["reset"] and method == "POST":
            self.log(db, user, None, "created reset link", "users", person["id"], None, None)
            return {"token": self.reset_token(db, person["id"])}
        if parts[1:] or method not in ("PUT", "DELETE"):
            raise ApiError(404, "Not found")
        # Admins cannot change themselves, so a company always keeps at least one admin.
        if person["id"] == user["id"]:
            raise ApiError(400, "Ask another admin to change your own access")
        if method == "PUT":
            access = choice("Access", "admin", "manager", "viewer")(body.get("access"))
            self.save(db, user, None, "users", person, {"access": access})
        else:
            db.execute("DELETE FROM users WHERE id = ?", (person["id"],))
            self.log(db, user, None, "deleted", "users", person["id"],
                     {"name": person["name"], "email": person["email"]}, None)
        return {"id": person["id"]}

    def projects(self, db, user, method, parts, body, headers):
        company = user["company_id"]
        if not parts:
            if method == "GET":
                return [{"project": p, "totals": self.load(db, p)["totals"]} for p in rows(
                    db, "SELECT * FROM projects WHERE company_id = ? ORDER BY code", company)]
            if method != "POST":
                raise ApiError(405, "Not allowed")
            values = dict(clean(PROJECT_FIELDS, body), company_id=company)
            new = insert(db, "projects", values)
            self.log(db, user, new, "created", "projects", new, None, values)
            return {"id": new}

        project = self.find(db, "projects", parts[0], "company_id", company)
        pid = project["id"]
        if len(parts) == 1:
            if method == "GET":
                return self.load(db, project)
            if method == "PUT":
                values = clean(PROJECT_FIELDS, body)
                blkbooks.guard(db, pid, "projects", project, values)
                self.save(db, user, pid, "projects", project, values)
                return {"id": pid}
        elif parts[1:] == ["history"] and method == "GET":
            return rows(db, "SELECT at, user_name, action, entity, before, after FROM audit "
                            "WHERE project_id = ? ORDER BY id DESC LIMIT 200", pid)
        elif parts[1:] == ["export.csv"] and method == "GET":
            name = re.sub(r"[^A-Za-z0-9_-]", "_", project["code"])
            headers.append(("Content-Disposition",
                            f'attachment; filename="{name}-cost-report.csv"'))
            return export_csv(self.load(db, project))
        elif parts[1:] == ["import"] and method == "POST":
            return {"added": self.import_lines(db, user, project, str(body.get("text") or ""))}
        elif parts[1] in RESOURCES and len(parts) in (2, 3):
            return self.resource(db, user, method, project, parts[1], parts[2:], body)
        raise ApiError(404, "Not found")

    def resource(self, db, user, method, project, table, rest, body):
        pid = project["id"]
        if not rest:
            if method != "POST":
                raise ApiError(405, "Not allowed")
            blkbooks.guard(db, pid, table)
            values = clean(RESOURCES[table], body)
            self.check_links(db, pid, table, values)
            values.update(project_id=pid, company_id=project["company_id"])
            new = insert(db, table, values)
            self.check_retention(db, pid, table)
            self.log(db, user, pid, "created", table, new, None, values)
            return {"id": new}
        old = self.find(db, table, rest[0], "project_id", pid)
        if method == "PUT":
            values = clean(RESOURCES[table], body)
            blkbooks.guard(db, pid, table, old, values)
            self.check_links(db, pid, table, values, old)
            self.save(db, user, pid, table, old, values)
        elif method == "DELETE":
            blkbooks.guard(db, pid, table, old)
            db.execute(f"DELETE FROM {table} WHERE id = ?", (old["id"],))
            self.log(db, user, pid, "deleted", table, old["id"], old, None)
        else:
            raise ApiError(405, "Not allowed")
        self.check_retention(db, pid, table)
        return {"id": old["id"]}

    @staticmethod
    def check_retention(db, pid, table):
        """Runs after every billing change; an error undoes the change."""
        if table != "billings":
            return
        held = sum(b["retention"] - b["released"] for b in map(bill, rows(
            db, "SELECT * FROM billings WHERE project_id = ? AND status <> 'draft'", pid)))
        if held < 0:
            raise ApiError(400, "That would release more retention than the client is holding")

    def check_links(self, db, pid, table, values, old=None):
        if values.get("line_id"):
            self.find(db, "lines", values["line_id"], "project_id", pid)
        if table == "billings" and bill(values)["net"] < 0:
            raise ApiError(400, "Deductions are more than the amount billed")
        if table == "billings" and values["received"]:
            if values["status"] == "draft":
                raise ApiError(400, "Submit the billing before recording money received")
            if values["received"] > bill(values)["net"]:
                raise ApiError(400, "Received is more than the amount due on this billing")
        if table == "changes" and values["cost"] and not values["line_id"]:
            raise ApiError(400, "Choose the cost code this budget change belongs to")
        if table == "costs" and values["commitment_id"]:
            commitment = self.find(db, "commitments", values["commitment_id"], "project_id", pid)
            if commitment["line_id"] != values["line_id"]:
                raise ApiError(400, "The commitment uses a different cost code")
            if commitment["status"] == "draft":
                raise ApiError(400, "Approve the commitment before recording costs against it")
        if table == "commitments" and old and values["status"] == "draft":
            if db.execute("SELECT 1 FROM costs WHERE commitment_id = ?", (old["id"],)).fetchone():
                raise ApiError(409, "Costs are recorded against this, so it cannot go back to draft")

    def import_lines(self, db, user, project, raw):
        """Rows pasted from Excel: code, description, category, budget. All or nothing."""
        delimiter = "\t" if "\t" in raw else ","
        added = 0
        for n, row in enumerate(csv.reader(io.StringIO(raw), delimiter=delimiter), 1):
            row = [cell.strip() for cell in row]
            if not any(row) or (added == 0 and row[0].lower() in ("code", "cost code")):
                continue
            if len(row) != 4:
                raise ApiError(400, f"Row {n}: expected 4 columns, found {len(row)}. Nothing was imported")
            try:
                values = clean(RESOURCES["lines"], {
                    "code": row[0], "name": row[1], "category": row[2].lower(), "budget": row[3]})
                values.update(project_id=project["id"], company_id=project["company_id"])
                new = insert(db, "lines", values)
            except ApiError as e:
                raise ApiError(400, f"Row {n}: {e.message}. Nothing was imported")
            except sqlite3.IntegrityError:
                raise ApiError(409, f"Row {n}: code {row[0]} is already used. Nothing was imported")
            self.log(db, user, project["id"], "imported", "lines", new, None, values)
            added += 1
        if not added:
            raise ApiError(400, "No rows found")
        return added

    # ---------- helpers ----------

    @staticmethod
    def find(db, table, item_id, owner_column, owner):
        try:
            item_id = int(item_id)
        except (TypeError, ValueError):
            raise ApiError(404, "Not found")
        row = db.execute(f"SELECT * FROM {table} WHERE id = ? AND {owner_column} = ?",
                         (item_id, owner)).fetchone()
        if not row:
            raise ApiError(404, "Not found")
        return dict(row)

    @staticmethod
    def load(db, project):
        def get(table, order):
            return rows(db, f"SELECT * FROM {table} WHERE project_id = ? ORDER BY {order}",
                        project["id"])
        data = summarize(project, get("lines", "code"), get("changes", "number"),
                         get("commitments", "number"), get("costs", "date DESC, id DESC"),
                         get("billings", "date, id"), get("receipts", "date DESC, id DESC"))
        data["blk_books"] = blkbooks.link_info(db, project["id"])
        return data

    def save(self, db, user, pid, table, old, values):
        sets = ",".join(f"{name} = ?" for name in values)
        db.execute(f"UPDATE {table} SET {sets} WHERE id = ?", [*values.values(), old["id"]])
        changed = {k: v for k, v in values.items() if old[k] != v}
        if changed:
            self.log(db, user, pid, "changed", table, old["id"],
                     {k: old[k] for k in changed}, changed)

    @staticmethod
    def log(db, user, pid, action, entity, entity_id, before, after):
        insert(db, "audit", {
            "company_id": user["company_id"], "project_id": pid, "user_name": user["name"],
            "action": action, "entity": entity, "entity_id": entity_id,
            "before": json.dumps(before) if before else None,
            "after": json.dumps(after) if after else None})


def check_database(db):
    try:
        result = db.execute("PRAGMA integrity_check").fetchone()[0]
        db.execute("SELECT 1 FROM companies, users, projects LIMIT 1").fetchone()
    except sqlite3.DatabaseError as e:
        raise ValueError(f"Not a usable BlkLabs database: {e}")
    if result != "ok":
        raise ValueError(f"The database is damaged: {result}")


def export_csv(data):
    def safe(value):  # stop spreadsheet programs running text as a formula
        return "'" + value if value[:1] in ("=", "+", "-", "@", "\t", "\r") else value

    columns = [("Budget", "budget"), ("Approved changes", "approved_changes"),
               ("Revised budget", "revised_budget"), ("Committed", "committed"),
               ("Actual cost", "actual"), ("Open commitments", "open_commitment"),
               ("Still to commit", "to_commit"), ("Forecast", "forecast"),
               ("Variance", "variance")]
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(["Code", "Description", "Category"] + [title for title, _ in columns])
    for line in data["lines"]:
        writer.writerow([safe(line["code"]), safe(line["name"]), line["category"]]
                        + [f"{Decimal(line[key]) / 100:.2f}" for _, key in columns])
    writer.writerow(["TOTAL", "", ""]
                    + [f"{Decimal(data['totals'][key]) / 100:.2f}" for _, key in columns])
    return out.getvalue()


def add_sample(db, user):
    """An invented project, so the screens can be explored before real data goes in."""
    company = user["company_id"]
    if db.execute("SELECT 1 FROM projects WHERE company_id = ? AND code = 'SAMPLE'",
                  (company,)).fetchone():
        raise ApiError(409, "The sample project is already here")
    pid = insert(db, "projects", {
        "company_id": company, "code": "SAMPLE", "name": "Sample warehouse (invented data)",
        "client": "Example client", "role": "general_contractor", "status": "active",
        "currency": "PHP", "contract_value": 120_000_000})
    own = {"company_id": company, "project_id": pid}
    line = {}
    for code, name, category, budget in [
            ("01-100", "Site supervision", "labor", 9_000_000),
            ("03-300", "Concrete", "material", 24_000_000),
            ("05-100", "Structural steel", "subcontract", 38_000_000),
            ("07-400", "Roofing and cladding", "subcontract", 18_000_000),
            ("26-000", "Electrical", "subcontract", 14_000_000)]:
        line[code] = insert(db, "lines", dict(own, code=code, name=name, category=category,
                                              budget=budget))
    for number, title, status, code, revenue, cost in [
            ("CO-01", "Thicker slab at loading bay", "approved", "03-300", 3_600_000, 3_000_000),
            ("CO-02", "Extra lighting circuits", "pending", "26-000", 1_500_000, 1_200_000)]:
        insert(db, "changes", dict(own, number=number, title=title, status=status,
                                   date="2026-11-10", line_id=line[code], revenue=revenue, cost=cost))
    commitment = {}
    for number, vendor, kind, status, code, value in [
            ("SC-01", "Example Steel", "subcontract", "approved", "05-100", 39_500_000),
            ("PO-01", "Example Ready-mix", "purchase_order", "approved", "03-300", 21_000_000),
            ("SC-02", "Example Roofing", "subcontract", "draft", "07-400", 17_200_000)]:
        commitment[number] = insert(db, "commitments", dict(
            own, number=number, vendor=vendor, kind=kind, status=status, date="2026-10-15",
            line_id=line[code], amount=value))
    for when, code, number, vendor, reference, value in [
            ("2026-11-20", "05-100", "SC-01", "Example Steel", "INV-114", 15_800_000),
            ("2026-11-28", "03-300", "PO-01", "Example Ready-mix", "INV-872", 12_600_000),
            ("2026-11-30", "01-100", None, "Payroll", "NOV", 2_150_000)]:
        insert(db, "costs", dict(own, date=when, line_id=line[code], vendor=vendor,
                                 commitment_id=commitment.get(number), reference=reference,
                                 amount=value))
    for number, when, status, work, received in [
            ("BILL-01", "2026-11-05", "approved", 22_000_000, 19_800_000),
            ("BILL-02", "2026-12-05", "submitted", 14_500_000, 0)]:
        insert(db, "billings", dict(own, number=number, date=when, status=status, work=work,
                                    description="Progress billing", retention_rate=1_000,
                                    released=0, received=received))
    App.log(db, user, pid, "created", "projects", pid, None, {"code": "SAMPLE"})
    return pid


class Server(ThreadingMixIn, WSGIServer):
    daemon_threads = True


def main():
    parser = argparse.ArgumentParser(description="BlkLabs Construction Oversight")
    parser.add_argument("--port", type=int, default=8790)
    parser.add_argument("--db", default=os.environ.get("BLK_DB") or str(ROOT / "data" / "cost-control.db"))
    parser.add_argument("--add-company", metavar="NAME", help="add a separate client company")
    parser.add_argument("--reset-link", metavar="EMAIL", help="make a one-time password link")
    parser.add_argument("--backup", action="store_true", help="make a backup now")
    parser.add_argument("--restore", metavar="FILE", help="replace all data with a backup")
    args = parser.parse_args()
    Path(args.db).parent.mkdir(parents=True, exist_ok=True)
    app = App(args.db)

    if args.add_company:
        body = {"name": input("Admin name: "), "email": input("Admin email: "),
                "password": getpass.getpass("Password (10+ characters): ")}
        db = app.connect()
        try:
            user = new_user(body, "admin")
            db.execute("BEGIN IMMEDIATE")
            company = insert(db, "companies", {"name": text("Company")(args.add_company)})
            insert(db, "users", dict(user, company_id=company))
            db.execute("COMMIT")
            print("Company added.")
        except (ApiError, sqlite3.IntegrityError) as e:
            raise SystemExit(f"Not added: {e}")
        finally:
            db.close()
        return

    if args.reset_link:
        with closing(app.connect()) as db:
            person = db.execute("SELECT id FROM users WHERE email = ?",
                                (args.reset_link.strip().lower(),)).fetchone()
            if not person:
                raise SystemExit("No one uses that email")
            address = os.environ.get("RENDER_EXTERNAL_URL") or f"http://localhost:{args.port}"
            print(f"Works once, for 24 hours: {address}/#/reset/{app.reset_token(db, person['id'])}")
        return
    if args.backup:
        print("Backup made:", app.backup(time.strftime("manual-%Y%m%d-%H%M%S")))
        return
    if args.restore:
        if input("This replaces ALL current data. Type RESTORE to continue: ") != "RESTORE":
            raise SystemExit("Nothing was changed")
        try:
            saved = app.restore(args.restore)
        except (ValueError, sqlite3.Error) as e:
            raise SystemExit(f"Not restored: {e}")
        print(f"Restored. The data from before is in {saved}")
        return

    # Local only on purpose. serve.py is the hosted version.
    app.start_daily_backups()
    with make_server("127.0.0.1", args.port, app, server_class=Server) as server:
        print(f"BlkLabs Construction Oversight: http://localhost:{args.port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
