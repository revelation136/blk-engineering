import io
import json
import os
import secrets
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest import mock

import app as cc

PASSWORD = secrets.token_urlsafe(16)


class Client:
    def __init__(self, app):
        self.app, self.cookie = app, ""

    def call(self, method, path, body=None, **extra):
        raw = json.dumps(body or {}).encode()
        env = {"REQUEST_METHOD": method, "PATH_INFO": path, "HTTP_COOKIE": self.cookie,
               "CONTENT_TYPE": "application/json", "CONTENT_LENGTH": str(len(raw)),
               "HTTP_HOST": "localhost", "wsgi.input": io.BytesIO(raw), **extra}
        seen = {}

        def start(status, headers):
            seen["status"] = int(status.split()[0])
            for name, value in headers:
                if name == "Set-Cookie":
                    self.cookie = value.split(";")[0]
        data = b"".join(self.app(env, start))
        try:
            data = json.loads(data)
        except ValueError:
            data = data.decode("utf-8-sig")
        return seen["status"], data


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(self.tmp.cleanup)
        self.app = cc.App(Path(self.tmp.name) / "test.db")
        self.c = Client(self.app)
        self.ok("POST", "/api/setup", {"company": "A", "name": "Ann", "email": "a@a.test",
                                       "password": PASSWORD})
        self.pid = self.ok("POST", "/api/projects", self.project())["id"]
        self.p = f"/api/projects/{self.pid}"

    def project(self, **kw):
        return {"code": "P1", "name": "One", "role": "general_contractor", "status": "active",
                "currency": "USD", "contract_value": "1,000.00", **kw}

    def ok(self, method, path, body=None, client=None):
        status, data = (client or self.c).call(method, path, body)
        self.assertEqual(status, 200, data)
        return data

    def fails(self, status, method, path, body=None, client=None):
        got, data = (client or self.c).call(method, path, body)
        self.assertEqual(got, status, data)
        return data

    def line(self, code="A", budget="500", **kw):
        return self.ok("POST", self.p + "/lines", {"code": code, "name": code, "category": "labor",
                                                   "budget": budget, **kw})["id"]

    def commitment(self, line, amount, **kw):
        body = {"number": "PO1", "vendor": "V", "kind": "purchase_order", "date": "2026-01-01",
                "status": "approved", "line_id": line, "amount": amount, **kw}
        return self.ok("POST", self.p + "/commitments", body)["id"], body

    def cost(self, line, amount, **kw):
        return self.ok("POST", self.p + "/costs",
                       {"date": "2026-01-02", "line_id": line, "amount": amount, **kw})["id"]

    def second_company(self):
        db = self.app.connect()
        company = cc.insert(db, "companies", {"name": "B"})
        cc.insert(db, "users", dict(cc.new_user(
            {"email": "b@b.test", "name": "Bo", "password": PASSWORD}, "admin"), company_id=company))
        db.close()
        other = Client(self.app)
        self.ok("POST", "/api/login", {"email": "b@b.test", "password": PASSWORD}, other)
        return other


class CostRules(Base):
    def test_money_is_exact(self):
        self.assertEqual(cc.money("1,234.10"), 123410)
        self.assertEqual(cc.money("-0.29"), -29)
        for bad in ("1.005", "abc", "", "NaN", "Infinity", "1e99"):
            with self.assertRaises(cc.ApiError):
                cc.money(bad)

    def test_forecast(self):
        line = self.line(budget="500")
        commitment, _ = self.commitment(line, "300")
        self.commitment(line, "999", number="PO2", status="draft")
        self.cost(line, "100", commitment_id=commitment)
        self.cost(line, "50")
        self.ok("POST", self.p + "/changes", {
            "number": "1", "title": "x", "date": "2026-01-01", "status": "approved",
            "line_id": line, "revenue": "120", "cost": "80"})
        self.ok("POST", self.p + "/changes", {
            "number": "2", "title": "y", "date": "2026-01-01", "status": "pending",
            "line_id": line, "revenue": "10", "cost": "7"})
        data = self.ok("GET", self.p)
        row, total = data["lines"][0], data["totals"]
        self.assertEqual(row["revised_budget"], 58000)
        self.assertEqual(row["committed"], 30000)
        self.assertEqual(row["actual"], 15000)
        self.assertEqual(row["open_commitment"], 20000)
        self.assertEqual(row["to_commit"], 23000)
        self.assertEqual(row["forecast"], 58000)
        self.assertEqual(total["revised_contract"], 112000)
        self.assertEqual(total["margin"], 54000)
        self.assertEqual((total["pending_revenue"], total["pending_cost"]), (1000, 700))

    def test_overrun_overbilling_and_closing(self):
        line = self.line(budget="100")
        commitment, body = self.commitment(line, "150")
        self.assertEqual(self.ok("GET", self.p)["lines"][0]["variance"], -5000)
        self.cost(line, "170", commitment_id=commitment)
        self.assertEqual(self.ok("GET", self.p)["lines"][0]["forecast"], 17000)
        self.ok("PUT", f"{self.p}/commitments/{commitment}", dict(body, amount="400", status="closed"))
        self.assertEqual(self.ok("GET", self.p)["lines"][0]["open_commitment"], 0)

    def test_manual_remaining_including_zero(self):
        line = self.line(budget="100", remaining="0")
        self.cost(line, "40")
        row = self.ok("GET", self.p)["lines"][0]
        self.assertEqual((row["forecast"], row["variance"]), (4000, 6000))


class Billing(Base):
    def billing(self, **kw):
        return {"number": "1", "date": "2026-01-31", "status": "approved", "work": "400",
                "retention_rate": "10", "released": "0", "received": "0", **kw}

    def test_totals(self):
        url = self.p + "/billings"
        self.cost(self.line(), "100")
        self.ok("POST", url, self.billing(received="300"))
        self.ok("POST", url, self.billing(number="2", work="100.05", released="15", status="submitted"))
        self.ok("POST", url, self.billing(number="3", work="999", status="draft"))
        data = self.ok("GET", self.p)
        second, t = data["billings"][1], data["totals"]
        self.assertEqual((second["retention"], second["net"]), (1001, 10504))
        self.assertEqual((t["billed"], t["left_to_bill"]), (50005, 49995))
        self.assertEqual(t["retention_held"], 4000 + 1001 - 1500)
        self.assertEqual(t["unpaid"], 6000 + 10504)
        self.assertEqual(t["cash"], 20000)

    def test_rules(self):
        url = self.p + "/billings"
        self.fails(400, "POST", url, self.billing(released="40.01"))
        self.assertEqual(self.ok("GET", self.p)["billings"], [])
        self.fails(400, "POST", url, self.billing(retention_rate="101"))
        self.fails(400, "POST", url, self.billing(received="360.01"))
        self.fails(400, "POST", url, self.billing(status="draft", received="1"))
        first = self.ok("POST", url, self.billing())["id"]
        self.ok("POST", url, self.billing(number="2", work="0", released="40", received="40"))
        # The release depends on the first billing, so it can no longer be removed or reduced.
        self.fails(400, "DELETE", f"{url}/{first}")
        self.fails(400, "PUT", f"{url}/{first}", self.billing(retention_rate="5"))
        self.assertEqual(self.ok("GET", self.p)["totals"]["retention_held"], 0)

    def test_separate_companies(self):
        item = self.ok("POST", self.p + "/billings", self.billing())["id"]
        other = self.second_company()
        self.fails(404, "POST", self.p + "/billings", self.billing(number="2"), other)
        self.fails(404, "DELETE", f"{self.p}/billings/{item}", client=other)

    def test_older_database_upgrades(self):
        self.line()
        db = self.app.connect()
        db.execute("DROP TABLE billings")
        db.close()
        self.c.app = cc.App(self.app.db_path)
        self.ok("POST", self.p + "/billings", self.billing())
        self.assertEqual(len(self.ok("GET", self.p)["lines"]), 1)


class Accounts(Base):
    def person(self, access="viewer"):
        return self.ok("POST", "/api/users", {"email": "v@a.test", "name": "Vi",
                                              "password": PASSWORD, "access": access})["id"]

    def sign_in(self, password=PASSWORD, status=200):
        client = Client(self.app)
        self.fails(status, "POST", "/api/login", {"email": "v@a.test", "password": password}, client)
        return client

    def test_reset_link(self):
        vi = self.person()
        old_session = self.sign_in()
        first = self.ok("POST", f"/api/users/{vi}/reset")["token"]
        token = self.ok("POST", f"/api/users/{vi}/reset")["token"]
        new, stranger = secrets.token_urlsafe(16), Client(self.app)
        self.fails(400, "POST", "/api/reset", {"token": first, "password": new}, stranger)
        self.fails(400, "POST", "/api/reset", {"token": token, "password": "short"}, stranger)
        self.ok("POST", "/api/reset", {"token": token, "password": new}, stranger)
        self.fails(400, "POST", "/api/reset", {"token": token, "password": new}, stranger)
        self.fails(401, "GET", self.p, client=old_session)
        self.sign_in(status=401)
        self.sign_in(new)

    def test_reset_link_expires(self):
        token = self.ok("POST", f"/api/users/{self.person()}/reset")["token"]
        with closing(self.app.connect()) as db:
            db.execute("UPDATE password_resets SET expires_at = 1")
        self.fails(400, "POST", "/api/reset", {"token": token, "password": PASSWORD})

    def test_change_own_password(self):
        self.person()
        client, other = self.sign_in(), self.sign_in()
        new = secrets.token_urlsafe(16)
        self.fails(401, "POST", "/api/password", {"current": "wrong", "password": new}, client)
        self.ok("POST", "/api/password", {"current": PASSWORD, "password": new}, client)
        self.ok("GET", self.p, client=client)
        self.fails(401, "GET", self.p, client=other)

    def test_team_control(self):
        vi = self.person()
        client = self.sign_in()
        self.fails(403, "DELETE", f"/api/users/{vi}", client=client)
        self.fails(403, "POST", f"/api/users/{vi}/reset", client=client)
        me = self.ok("GET", "/api/me")["user"]["id"]
        self.fails(400, "DELETE", f"/api/users/{me}")
        self.fails(400, "PUT", f"/api/users/{me}", {"access": "viewer"})
        other = self.second_company()
        for method, path in [("DELETE", ""), ("PUT", ""), ("POST", "/reset")]:
            self.fails(404, method, f"/api/users/{vi}{path}", {"access": "admin"}, other)
        self.ok("PUT", f"/api/users/{vi}", {"access": "manager"})
        self.ok("PUT", self.p, self.project(), client)
        self.ok("DELETE", f"/api/users/{vi}")
        self.fails(401, "GET", self.p, client=client)


class Hosting(Base):
    def test_setup_code(self):
        client = Client(cc.App(Path(self.tmp.name) / "fresh.db"))
        body = {"company": "A", "name": "Ann", "email": "a@a.test", "password": PASSWORD}
        with mock.patch.dict(os.environ, {"BLK_SETUP_CODE": "right"}):
            self.assertTrue(self.ok("GET", "/api/me", client=client)["setup_code"])
            self.fails(403, "POST", "/api/setup", body, client)
            self.fails(403, "POST", "/api/setup", dict(body, setup_code="wrong"), client)
            self.ok("POST", "/api/setup", dict(body, setup_code="right"), client)

    def test_backup_and_restore(self):
        self.line("KEEP")
        saved = self.app.backup("test")
        self.line("LATER")
        before = self.app.restore(saved)
        self.fails(401, "GET", self.p)
        self.ok("POST", "/api/login", {"email": "a@a.test", "password": PASSWORD})
        self.assertEqual([x["code"] for x in self.ok("GET", self.p)["lines"]], ["KEEP"])
        self.app.restore(before)
        self.ok("POST", "/api/login", {"email": "a@a.test", "password": PASSWORD})
        self.assertEqual(len(self.ok("GET", self.p)["lines"]), 2)

    def test_named_backup_never_overwrites(self):
        first = self.app.backup("same")
        original = first.read_bytes()
        self.line("NEW")
        second = self.app.backup("same")
        self.assertNotEqual(first, second)
        self.assertEqual(first.read_bytes(), original)

    def test_bad_backup_changes_nothing(self):
        bad = Path(self.tmp.name) / "bad.db"
        bad.write_bytes(b"not a database" * 100)
        for source in (bad, Path(self.tmp.name) / "missing.db"):
            with self.assertRaises(ValueError):
                self.app.restore(source)
        self.ok("GET", self.p)

    def test_old_backups_are_removed(self):
        folder = Path(self.tmp.name) / "backups"
        for n in range(1, 21):
            self.app.backup(f"2026-01-{n:02}")
        self.app.backup("manual-1")
        self.assertEqual(len(list(folder.glob("cost-control-2026-*.db"))), cc.BACKUPS_KEPT)
        self.assertTrue((folder / "cost-control-manual-1.db").exists())

    def test_health(self):
        self.ok("GET", "/healthz", client=Client(self.app))


class Records(Base):
    def test_link_rules(self):
        a, b = self.line("A"), self.line("B")
        commitment, body = self.commitment(a, "10")
        draft, _ = self.commitment(a, "10", number="PO2", status="draft")
        cost = {"date": "2026-01-01", "amount": "5"}
        self.fails(400, "POST", self.p + "/costs", dict(cost, line_id=b, commitment_id=commitment))
        self.fails(400, "POST", self.p + "/costs", dict(cost, line_id=a, commitment_id=draft))
        self.cost(a, "5", commitment_id=commitment)
        url = f"{self.p}/commitments/{commitment}"
        self.fails(409, "PUT", url, dict(body, status="draft"))
        self.fails(409, "PUT", url, dict(body, line_id=b))
        self.fails(409, "DELETE", url)
        self.fails(409, "DELETE", f"{self.p}/lines/{a}")

    def test_import_is_all_or_nothing(self):
        self.fails(400, "POST", self.p + "/import",
                   {"text": "Code\tName\tCategory\tBudget\nX\tOne\tlabor\t10\nY\tTwo\tbad\t5"})
        self.assertEqual(self.ok("GET", self.p)["lines"], [])
        done = self.ok("POST", self.p + "/import",
                       {"text": 'Code,Name,Category,Budget\nX,One,Labor,"1,500.25"'})
        self.assertEqual(done["added"], 1)
        self.assertEqual(self.ok("GET", self.p)["lines"][0]["budget"], 150025)

    def test_export_escapes_formulas(self):
        self.line("=1+1")
        self.assertIn("'=1+1", self.ok("GET", self.p + "/export.csv"))

    def test_history_and_sample(self):
        line = self.line()
        self.ok("DELETE", f"{self.p}/lines/{line}")
        self.assertEqual(self.ok("GET", self.p + "/history")[0]["action"], "deleted")
        sample = self.ok("POST", "/api/sample")["id"]
        self.assertEqual(self.ok("GET", f"/api/projects/{sample}")["totals"]["variance"], -1_500_000)


class Access(Base):
    def test_companies_are_separate(self):
        line = self.line()
        other = self.second_company()
        self.assertEqual(self.ok("GET", "/api/projects", client=other), [])
        for method, path in [("GET", ""), ("PUT", ""), ("GET", "/history"), ("GET", "/export.csv"),
                             ("POST", "/lines"), ("DELETE", f"/lines/{line}"), ("POST", "/import")]:
            self.fails(404, method, self.p + path, self.project(), other)
        mine = self.ok("POST", "/api/projects", self.project(), other)["id"]
        self.fails(404, "POST", f"/api/projects/{mine}/costs",
                   {"date": "2026-01-01", "line_id": line, "amount": "1"}, other)
        self.fails(404, "DELETE", f"/api/projects/{mine}/lines/{line}", client=other)
        self.assertEqual([u["name"] for u in self.ok("GET", "/api/users", client=other)], ["Bo"])

    def test_viewer_cannot_write(self):
        self.ok("POST", "/api/users", {"email": "v@a.test", "name": "Vi", "password": PASSWORD,
                                       "access": "viewer"})
        viewer = Client(self.app)
        self.ok("POST", "/api/login", {"email": "v@a.test", "password": PASSWORD}, viewer)
        self.ok("GET", self.p, client=viewer)
        self.fails(403, "PUT", self.p, self.project(), viewer)
        self.fails(403, "POST", "/api/sample", client=viewer)
        self.fails(403, "GET", "/api/users", client=viewer)

    def test_sign_in(self):
        stranger = Client(self.app)
        self.fails(401, "GET", self.p, client=stranger)
        self.fails(403, "POST", "/api/setup", client=stranger)
        for _ in range(5):
            self.fails(401, "POST", "/api/login", {"email": "a@a.test", "password": "no"}, stranger)
        self.fails(429, "POST", "/api/login", {"email": "a@a.test", "password": PASSWORD}, stranger)
        self.ok("POST", "/api/logout")
        self.fails(401, "GET", self.p)

    def test_cross_site_posts_blocked(self):
        status, _ = self.c.call("POST", "/api/sample", HTTP_ORIGIN="https://evil.test")
        self.assertEqual(status, 403)
        status, _ = self.c.call("POST", "/api/sample", CONTENT_TYPE="text/plain")
        self.assertEqual(status, 415)


if __name__ == "__main__":
    unittest.main()
