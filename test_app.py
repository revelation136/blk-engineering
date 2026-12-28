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
import codes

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

    def account(self, name="Bank", client=None, **kw):
        return self.ok("POST", "/api/accounts", {
            "name": name, "kind": "bank", "currency": "USD", "opening_date": "2026-01-01",
            "opening_balance": "0", "status": "active", **kw}, client)["id"]

    def payment(self, account, amount, **kw):
        return {"date": "2026-02-01", "account_id": account, "amount": amount, **kw}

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
                "retention_rate": "10", "released": "0", **kw}

    def test_totals(self):
        url = self.p + "/billings"
        bank = self.account()
        self.cost(self.line(), "100", account_id=bank)
        first = self.ok("POST", url, self.billing())["id"]
        for part in ("100", "200"):
            self.ok("POST", self.p + "/payments", self.payment(bank, part, billing_id=first))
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
        first = self.ok("POST", url, self.billing())["id"]
        second = self.ok("POST", url, self.billing(number="2", work="0", released="40"))["id"]
        draft = self.ok("POST", url, self.billing(number="3", status="draft"))["id"]
        pay, bank = self.p + "/payments", self.account()
        self.fails(400, "POST", pay, self.payment(bank, "360.01", billing_id=first))
        self.fails(400, "POST", pay, self.payment(bank, "1", billing_id=draft))
        self.fails(400, "POST", pay, self.payment(bank, "0", billing_id=first))
        self.fails(400, "POST", pay, self.payment(None, "1", billing_id=first))
        self.assertEqual(self.ok("GET", self.p)["payments"], [])
        self.ok("POST", pay, self.payment(bank, "40", billing_id=second))
        self.fails(400, "PUT", f"{url}/{second}", self.billing(number="2", work="0", released="40", status="draft"))
        self.fails(409, "DELETE", f"{url}/{second}")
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


class Money(Base):
    def move(self, kind, account, amount, **kw):
        return {"kind": kind, "date": "2026-02-01", "account_id": account, "amount": amount, **kw}

    def balances(self):
        return {a["name"]: a["balance"] for a in self.ok("GET", "/api/money")["accounts"]}

    def test_project_money_adds_up(self):
        """Loans, progress payments, retention, payroll, and a transfer from bank to cash."""
        bank, cash = self.account(opening_balance="50"), self.account("Cash", kind="cash")
        bill = self.ok("POST", self.p + "/billings", {"number": "1", "date": "2026-01-31", "status": "approved",
                                                      "work": "550", "retention_rate": "10", "released": "0"})["id"]
        self.ok("POST", "/api/moves", self.move("loan_in", cash, "82", party="Lender", project_id=self.pid))
        self.ok("POST", self.p + "/payments", self.payment(bank, "495", billing_id=bill))
        self.ok("POST", self.p + "/payments", self.payment(bank, "20.55"))
        self.ok("POST", "/api/moves", self.move("transfer", bank, "300", to_account_id=cash,
                                                project_id=self.pid, to_project_id=self.pid))
        self.ok("POST", "/api/moves", self.move("loan_out", cash, "60", party="lender ", project_id=self.pid))
        self.ok("POST", "/api/moves", self.move("other_out", bank, "10", party="Office"))
        line = self.line()
        self.cost(line, "210.05", account_id=cash)
        self.cost(line, "7")  # not paid yet
        self.assertEqual(self.balances(), {"Bank": 25555, "Cash": 11195})
        out, t = self.ok("GET", "/api/money"), self.ok("GET", self.p)["totals"]
        self.assertEqual((t["cash"], t["loans"], t["unpaid_costs"]), (32750, 2200, 700))
        self.assertEqual(t["received"] + t["other_received"], 51555)  # loans are not income
        self.assertEqual(t["actual"], 21705)
        self.assertEqual(sum(out["shares"][str(self.pid)].values()), t["cash"])
        self.assertEqual(sum(out["shares"]["company"].values()), 4000)
        self.assertEqual([(x["borrowed"], x["repaid"]) for x in out["loans"]], [(8200, 6000)])
        self.assertEqual(out["unpaid"], [{"currency": "USD", "amount": 700}])
        lines = self.ok("GET", f"/api/accounts/{cash}")["entries"]
        self.assertEqual(lines[-1]["balance"], 11195)

    def test_transfer_between_projects(self):
        bank = self.account()
        two = self.ok("POST", "/api/projects", self.project(code="P2", name="Two"))["id"]
        move = self.move("transfer", bank, "30", to_account_id=bank, project_id=self.pid, to_project_id=two)
        new = self.ok("POST", "/api/moves", move)["id"]
        self.assertEqual(self.balances(), {"Bank": 0})
        self.assertEqual(self.ok("GET", self.p)["totals"]["cash"], -3000)
        self.assertEqual(self.ok("GET", f"/api/projects/{two}")["totals"]["cash"], 3000)
        self.fails(400, "POST", "/api/moves", dict(move, to_project_id=self.pid))
        self.ok("DELETE", f"/api/moves/{new}")
        self.assertEqual(self.ok("GET", self.p)["totals"]["cash"], 0)

    def test_rules(self):
        bank, pesos = self.account(), self.account("Pesos", currency="PHP")
        moves = "/api/moves"
        self.fails(400, "POST", moves, self.move("transfer", bank, "1"))
        self.fails(400, "POST", moves, self.move("transfer", bank, "1", to_account_id=bank))
        self.fails(400, "POST", moves, self.move("transfer", bank, "1", to_account_id=pesos))
        self.fails(400, "POST", moves, self.move("loan_in", bank, "1"))
        self.fails(400, "POST", moves, self.move("other_in", bank, "0"))
        self.fails(400, "POST", moves, self.move("other_in", bank, "-1"))
        self.fails(400, "POST", moves, self.move("other_in", bank, "1", date="2025-12-31"))
        self.fails(400, "POST", moves, self.move("loan_in", pesos, "1", party="L", project_id=self.pid))
        self.fails(400, "POST", self.p + "/payments", self.payment(pesos, "1"))
        self.assertEqual(self.ok("GET", "/api/money")["moves"], [])
        cost = self.cost(self.line(), "5", account_id=bank)
        self.assertEqual(self.ok("GET", self.p)["costs"][0]["paid_on"], "2026-01-02")
        self.fails(409, "DELETE", f"/api/accounts/{bank}")
        self.fails(400, "PUT", self.p, self.project(currency="PHP"))
        self.ok("DELETE", f"{self.p}/costs/{cost}")
        self.ok("DELETE", f"/api/accounts/{bank}")

    def test_checking_an_account(self):
        bank = self.account(opening_balance="100")
        self.cost(self.line(), "30", account_id=bank, paid_on="2026-01-10")
        self.cost(self.line("B"), "20", account_id=bank, paid_on="2026-02-10")
        body = {"name": "Bank", "kind": "bank", "currency": "USD", "opening_date": "2026-01-01",
                "opening_balance": "100", "status": "active", "statement_date": "2026-01-31"}
        url = f"/api/accounts/{bank}"
        self.fails(400, "PUT", url, body)
        self.fails(400, "PUT", url, dict(body, statement_balance="70", opening_date="2026-01-11"))
        self.fails(400, "PUT", url, dict(body, statement_balance="70", currency="PHP"))
        for actual, difference in (("70", 0), ("65.50", -450)):
            self.ok("PUT", url, dict(body, statement_balance=actual))
            self.assertEqual(self.ok("GET", url)["account"]["difference"], difference)
        self.assertEqual(self.balances(), {"Bank": 5000})

    def test_companies_and_viewers(self):
        bank = self.account()
        move = self.ok("POST", "/api/moves", self.move("other_in", bank, "1"))["id"]
        other = self.second_company()
        self.assertEqual(self.ok("GET", "/api/money", client=other)["accounts"], [])
        for method, path in [("GET", f"accounts/{bank}"), ("DELETE", f"accounts/{bank}"), ("DELETE", f"moves/{move}")]:
            self.fails(404, method, "/api/" + path, client=other)
        own = self.account("Theirs", other)
        self.fails(404, "POST", "/api/moves", self.move("other_in", bank, "1"), other)
        self.fails(404, "POST", "/api/moves", self.move("transfer", own, "1", to_account_id=bank), other)
        self.fails(404, "POST", "/api/moves", self.move("loan_in", own, "1", party="L", project_id=self.pid), other)
        self.fails(404, "POST", self.p + "/payments", self.payment(own, "1"))
        self.fails(404, "POST", self.p + "/costs", {"date": "2026-01-02", "line_id": self.line(), "amount": "1",
                                                    "account_id": own})
        self.ok("POST", "/api/users", {"email": "v@a.test", "name": "V", "password": PASSWORD, "access": "viewer"})
        viewer = Client(self.app)
        self.ok("POST", "/api/login", {"email": "v@a.test", "password": PASSWORD}, viewer)
        self.ok("GET", "/api/money", client=viewer)
        self.fails(403, "POST", "/api/moves", self.move("other_in", bank, "1"), viewer)
        self.fails(403, "DELETE", f"/api/accounts/{bank}", client=viewer)

    def test_commitments_from_earlier_version(self):
        line = self.line()
        order, body = self.commitment(line, "50")
        self.cost(line, "20", commitment_id=order)
        with closing(self.app.connect()) as db:  # rebuild the table as the earlier version made it
            old = db.execute("SELECT sql FROM sqlite_master WHERE name = 'commitments'").fetchone()[0]
            db.execute("PRAGMA foreign_keys = OFF")
            db.execute(old.replace(",'allowance'", "").replace("commitments", "older", 1))
            db.execute("INSERT INTO older SELECT * FROM commitments")
            db.execute("DROP TABLE commitments")
            db.execute("ALTER TABLE older RENAME TO commitments")
        for _ in range(2):
            self.c.app = self.app = cc.App(self.app.db_path)
        self.assertEqual([(c["number"], c["billed"]) for c in self.ok("GET", self.p)["commitments"]], [("PO1", 2000)])
        self.commitment(line, "5", number="AL1", kind="allowance")
        self.fails(409, "DELETE", f"{self.p}/commitments/{order}")  # costs still point to it
        self.fails(409, "POST", self.p + "/commitments", body)

    def test_received_totals_from_earlier_version(self):
        self.ok("POST", self.p + "/billings", {"number": "1", "date": "2026-01-31", "status": "approved",
                                               "work": "400", "retention_rate": "10", "released": "0"})
        with closing(self.app.connect()) as db:
            db.execute("UPDATE billings SET received = 30000")
        for _ in range(2):  # repeating the upgrade adds nothing
            self.c.app = self.app = cc.App(self.app.db_path)
        data = self.ok("GET", self.p)
        self.assertEqual([p["amount"] for p in data["payments"]], [30000])
        self.assertEqual((data["totals"]["received"], data["totals"]["unpaid"]), (30000, 6000))
        self.assertEqual(self.ok("GET", "/api/money")["unplaced"], 1)


class Contracts(Base):
    def setUp(self):
        super().setUp()
        self.ok("PUT", self.p, self.project(code="HC-GSC-2026", contract_value="0", location="General Santos"))
        self.main, self.bank = self.p, self.account()
        self.roof, self.wall = self.contract("Roof", "600"), self.contract("Wall", "400")

    def contract(self, name, value, **kw):
        new = self.ok("POST", "/api/projects", self.project(name=name, code="", contract_value=value, award_year="2026",
                                                            parent_id=self.pid, **kw))["id"]
        return f"/api/projects/{new}"

    def at(self, contract):
        self.p = contract
        return self

    def group(self):
        return self.ok("GET", self.main)["group"]

    def test_codes(self):
        self.assertEqual([self.ok("GET", p)["project"]["code"] for p in (self.roof, self.wall)],
                         ["HC1-GSC-2026", "HC2-GSC-2026"])
        def suggest(**kw):
            return self.ok("POST", "/api/projects/suggest-code", {"location": "Tupi", "award_year": "2026", **kw})["code"]
        self.assertEqual(suggest(name="Nice House", several="1"), "NH-TUP-2026")
        self.assertEqual(suggest(name="Paint", parent_id=self.pid, award_year="2027"), "HC3-GSC-2027")
        own = self.ok("POST", "/api/projects", self.project(code="My own"))["id"]
        self.assertEqual(suggest(name="Paint", parent_id=own), "My own-1")

    def test_combined_figures(self):
        shared, a, b = self.at(self.main).line(budget="50"), self.at(self.roof).line(), self.at(self.wall).line()
        self.at(self.main).cost(shared, "40", account_id=self.bank)
        self.at(self.roof).cost(a, "300", account_id=self.bank)
        self.at(self.wall).cost(b, "100")
        self.ok("POST", self.roof + "/payments", self.payment(self.bank, "450"))
        data, t = self.ok("GET", self.main), self.group()
        self.assertEqual((t["revised_contract"], t["actual"], t["cash"], t["unpaid_costs"]), (100000, 44000, 11000, 10000))
        self.assertEqual([c["totals"]["actual"] for c in data["contracts"]], [30000, 10000])
        self.assertEqual(data["totals"]["actual"], 4000)
        listed = {x["project"]["code"]: x["totals"]["actual"] for x in self.ok("GET", "/api/projects")}
        self.assertEqual(listed, {"HC-GSC-2026": 44000, "HC1-GSC-2026": 30000, "HC2-GSC-2026": 10000})
        self.assertEqual(self.ok("GET", "/api/money")["shares"][str(self.pid)], {str(self.bank): 11000})
        report = self.c.call("GET", self.main + "/export.csv")[1].splitlines()
        self.assertEqual((len(report), report[0][:9], report[2][:14]), (5, "Contract,", "HC1-GSC-2026,A"))
        self.assertIn(",440.00,", report[-1])

    def test_nesting_rules(self):
        roof = int(self.roof.split("/")[-1])
        post = lambda status, **kw: self.fails(status, "POST", "/api/projects", self.project(code="X", **kw))
        post(400, parent_id=roof)                       # only one level
        post(400, parent_id=self.pid, currency="PHP")
        post(404, parent_id=999)
        self.fails(400, "PUT", self.main, self.project(parent_id=self.pid))
        other = self.ok("POST", "/api/projects", self.project(code="Y"))["id"]
        self.fails(400, "PUT", self.main, self.project(parent_id=other))  # it holds contracts itself
        self.fails(400, "PUT", self.main, self.project(currency="PHP"))
        self.ok("PUT", f"/api/projects/{other}", self.project(code="Y", parent_id=self.pid))
        self.assertEqual(len(self.ok("GET", self.main)["contracts"]), 3)
        stranger = self.second_company()
        self.fails(404, "POST", "/api/projects", self.project(parent_id=self.pid), stranger)
        self.fails(404, "GET", self.main + "/cashflow", client=stranger)

    def test_moving_records(self):
        roof, wall = (int(p.split("/")[-1]) for p in (self.roof, self.wall))
        line = self.at(self.roof).line("L1")
        cost, other = self.cost(line, "70", account_id=self.bank), self.cost(line, "5")
        bill = self.ok("POST", self.roof + "/billings", {"number": "1", "date": "2026-01-31", "status": "approved",
                                                         "work": "100", "retention_rate": "10", "released": "0"})["id"]
        paid = self.ok("POST", self.roof + "/payments", self.payment(self.bank, "90", billing_id=bill))["id"]
        before = self.group()
        for table, item in (("costs", cost), ("costs", other), ("billings", bill)):
            self.ok("POST", f"{self.roof}/{table}/{item}/move", {"project_id": wall})
        data = self.ok("GET", self.wall)
        self.assertEqual([(x["code"], x["budget"], x["actual"]) for x in data["lines"]], [("L1", 0, 7500)])
        self.assertEqual((data["totals"]["received"], data["payments"][0]["id"]), (9000, paid))
        self.assertEqual(self.ok("GET", self.roof)["totals"]["cash"], 0)
        after = self.group()
        for key in ("actual", "cash", "received", "billed", "retention_held", "unpaid"):
            self.assertEqual(after[key], before[key], key)
        self.assertIn("contract", self.ok("GET", self.wall + "/history")[0]["after"])
        self.fails(400, "POST", f"{self.wall}/payments/{paid}/move", {"project_id": roof})
        outside = self.ok("POST", "/api/projects", self.project(code="Z"))["id"]
        self.fails(400, "POST", f"{self.wall}/costs/{cost}/move", {"project_id": outside})
        self.fails(404, "POST", f"{self.roof}/costs/{cost}/move", {"project_id": wall})
        # Releasing retention elsewhere would leave the wall contract short, so nothing changes.
        self.ok("POST", self.wall + "/billings", {"number": "2", "date": "2026-02-28", "status": "approved",
                                                  "work": "0", "retention_rate": "0", "released": "10"})
        self.fails(400, "POST", f"{self.wall}/billings/{bill}/move", {"project_id": roof})
        self.assertEqual(self.ok("GET", self.wall)["totals"]["received"], 9000)

    def test_splitting_a_cost(self):
        roof, wall = (p.split("/")[-1] for p in (self.roof, self.wall))
        line = self.at(self.main).line("T1")
        there = self.at(self.wall).line("T1")
        body = {"date": "2026-01-31", "line_id": line, "vendor": "V", "description": "Fuel", "amount": "100.01",
                "account_id": self.bank}
        split = lambda **shares: dict(body, shares={{"roof": roof, "wall": wall}[k]: v for k, v in shares.items()})
        url = self.main + "/split"
        self.ok("POST", url, split(roof="60.00", wall="40.01"))
        a, b = self.ok("GET", self.roof), self.ok("GET", self.wall)
        self.assertEqual([(c["amount"], c["paid_on"], c["description"]) for d in (a, b) for c in d["costs"]],
                         [(6000, "2026-01-31", "Fuel (part 1 of 2, total 100.01)"), (4001, "2026-01-31", "Fuel (part 2 of 2, total 100.01)")])
        self.assertEqual([(x["code"], x["budget"]) for x in a["lines"]], [("T1", 0)])  # added where it was missing
        self.assertEqual(b["costs"][0]["line_id"], there)
        self.assertEqual((self.group()["actual"], self.group()["cash"], self.ok("GET", self.main)["totals"]["actual"]),
                         (10001, -10001, 0))
        self.ok("POST", url, dict(split(roof="-1", wall="-2"), amount="-3"))  # a credit
        before = self.group()
        for bad in (split(roof="60", wall="40"), split(roof="100.01"), split(roof="100.01", wall="0"), split(roof="110.01", wall="-10"),
                    split(roof="x", wall="1"), dict(body), dict(body, shares=[roof, wall]),
                    dict(body, shares={roof: "60", wall: "40.01", self.p.split("/")[-1] + "9": "0"}),
                    dict(split(roof="60", wall="40.01"), date="2000-01-01")):
            self.fails(400, "POST", url, bad)
        other = self.ok("POST", "/api/projects", self.project(code="Z"))["id"]
        outside = self.at(f"/api/projects/{other}").line()
        self.fails(404, "POST", url, dict(split(roof="60", wall="40.01"), line_id=outside))
        self.fails(404, "POST", url, split(roof="60", wall="40.01"), self.second_company())
        self.assertEqual(self.group(), before)

    def test_splitting_recorded_costs(self):
        roof, wall = (p.split("/")[-1] for p in (self.roof, self.wall))
        url, keys = self.main + "/split-costs", ("actual", "cash", "forecast", "margin", "revised_budget", "unpaid_costs", "open_commitment", "to_commit")
        def split(cost, a, b):
            return {"id": cost, "shares": {roof: a, wall: b}}
        def figures():
            return {k: self.group()[k] for k in keys}
        self.at(self.main)
        full, short, none = self.line("T1", budget="100"), self.line("T2", budget="10"), self.line("T3", budget="0")
        self.ok("POST", self.main + "/changes", {"number": "1", "title": "More", "date": "2026-01-01", "status": "approved",
                                                 "line_id": short, "revenue": "0", "cost": "50"})
        order, _ = self.commitment(full, "80")
        a = self.cost(full, "30.01", commitment_id=order, account_id=self.bank)
        b, c, d = self.cost(short, "25"), self.cost(none, "7"), self.cost(none, "-3")
        before = figures()
        for bad in (None, [], [1], [split(a, "30", "0.02")], [split(a, "30.01", "")], [{"id": a}],
                    [split(a, "30", "0.01"), split(b, "1", "1")], [split(a, "30", "0.01")] * 2):  # one bad cost stops all of them
            self.fails(400, "POST", url, {"costs": bad})
        self.fails(404, "POST", url, {"costs": [split(999, "1", "1")]})
        self.fails(404, "POST", url, {"costs": [split(a, "30", "0.01")]}, self.second_company())
        self.assertEqual((figures(), len(self.ok("GET", self.main)["costs"])), (before, 4))

        self.ok("POST", url, {"costs": [split(a, "20", "10.01")]})
        self.assertEqual(figures(), before)
        data = self.ok("GET", self.main)
        self.assertEqual((data["commitments"][0]["amount"], data["commitments"][0]["billed"]), (4999, 0))
        there = self.ok("GET", self.roof)
        self.assertEqual([(x["code"], x["budget"], x["actual"], x["variance"]) for x in there["lines"]], [("T1", 2000, 2000, 0)])
        self.assertEqual((there["costs"][0]["account_id"], there["costs"][0]["paid_on"] is None, there["costs"][0]["commitment_id"]),
                         (self.bank, False, None))
        self.assertTrue(there["costs"][0]["description"].endswith("(part 1 of 2, total 30.01)"))

        self.ok("POST", url, {"costs": [split(b, "12.50", "12.50"), split(c, "3", "4"), split(d, "-1", "-2")]})
        after = figures()
        self.assertEqual(after, before)
        self.assertEqual(self.ok("GET", self.main)["costs"], [])
        self.assertEqual(len(list((Path(self.app.db_path).parent / "backups").glob("*before-splitting-HC-GSC-2026*"))), 1)

    def test_deleting(self):
        roof = int(self.roof.split("/")[-1])
        delete = lambda status, path, code, client=None: self.fails(status, "DELETE", path, {"confirm": code}, client)
        line = self.at(self.wall).line()
        self.cost(line, "10", account_id=self.bank)
        line = self.at(self.roof).line()
        bill = self.ok("POST", self.roof + "/billings", {"number": "1", "date": "2026-01-31", "status": "approved",
                                                         "work": "100", "retention_rate": "0", "released": "0"})["id"]
        self.ok("POST", self.roof + "/payments", self.payment(self.bank, "90", billing_id=bill))
        order, _ = self.commitment(line, "50")
        self.cost(line, "30", account_id=self.bank, commitment_id=order)
        self.ok("POST", "/api/moves", {"kind": "loan_in", "date": "2026-01-01", "account_id": self.bank,
                                       "amount": "5", "party": "L", "project_id": roof})
        transfer = {"kind": "transfer", "date": "2026-02-01", "account_id": self.bank, "amount": "1",
                    "to_account_id": self.bank, "project_id": roof, "to_project_id": self.pid}
        blocked = self.ok("POST", "/api/moves", transfer)["id"]
        self.ok("POST", "/api/users", {"email": "m@a.test", "name": "M", "password": PASSWORD, "access": "manager"})
        manager = Client(self.app)
        self.ok("POST", "/api/login", {"email": "m@a.test", "password": PASSWORD}, manager)
        delete(403, self.roof, "HC1-GSC-2026", manager)
        delete(404, self.roof, "HC1-GSC-2026", self.second_company())
        delete(400, self.main, "HC-GSC-2026")           # it still has contracts
        for wrong in ("", None, "HC2-GSC-2026"):
            delete(400, self.roof, wrong)
        delete(400, self.roof, "HC1-GSC-2026")          # money moved to another project
        self.ok("DELETE", f"/api/moves/{blocked}")
        folder = Path(self.app.db_path).parent / "backups"
        self.assertEqual(list(folder.glob("*deleting*")), [])  # refused attempts make no backup
        out = self.ok("DELETE", self.roof, {"confirm": "HC1-GSC-2026"})
        self.fails(404, "GET", self.roof)
        self.assertEqual(self.ok("GET", "/api/money")["accounts"][0]["balance"], -1000)
        self.assertEqual([c["project"]["code"] for c in self.ok("GET", self.main)["contracts"]], ["HC2-GSC-2026"])
        self.assertEqual(self.ok("GET", self.main + "/history")[0]["action"], "deleted")
        with closing(self.app.connect()) as db:
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
        with closing(cc.sqlite3.connect(folder / out["backup"])) as saved:  # the backup still has everything
            self.assertEqual(saved.execute("SELECT count(*) FROM payments").fetchone()[0], 1)
            self.assertEqual(saved.execute("SELECT count(*) FROM projects").fetchone()[0], 3)
        self.ok("DELETE", self.wall, {"confirm": "HC2-GSC-2026"})
        self.ok("DELETE", self.main, {"confirm": "HC-GSC-2026"})
        self.assertEqual(self.ok("GET", "/api/projects"), [])
        fresh = self.ok("POST", "/api/projects", self.project())["id"]
        self.assertEqual(len(self.ok("GET", f"/api/projects/{fresh}/history")), 1)  # no history from the deleted one

    def test_cash_flow(self):
        cash = self.account("Cash", kind="cash")
        roof = int(self.roof.split("/")[-1])
        line = self.at(self.roof).line()
        self.ok("POST", "/api/moves", {"kind": "loan_in", "date": "2026-01-01", "account_id": cash, "amount": "80",
                                       "party": "L", "project_id": self.pid})
        self.cost(line, "30", account_id=cash, paid_on="2026-01-15")
        self.cost(line, "999")  # unpaid, so not cash yet
        self.ok("POST", self.roof + "/payments", self.payment(self.bank, "200"))
        self.ok("POST", "/api/moves", {"kind": "transfer", "date": "2026-02-02", "account_id": self.bank, "amount": "50",
                                       "to_account_id": cash, "project_id": self.pid, "to_project_id": self.pid})
        self.ok("POST", "/api/moves", {"kind": "transfer", "date": "2026-02-03", "account_id": self.bank, "amount": "20",
                                       "to_account_id": self.bank, "project_id": roof, "to_project_id": self.pid})
        self.ok("POST", "/api/moves", {"kind": "transfer", "date": "2026-02-04", "account_id": self.bank, "amount": "7",
                                       "to_account_id": self.bank, "project_id": roof})
        flow = self.ok("GET", self.main + "/cashflow")
        self.assertEqual([(e["date"], e["amount"], e["balance"]) for e in flow["entries"]], [
            ("2026-01-01", 8000, 8000), ("2026-01-15", -3000, 5000), ("2026-02-01", 20000, 25000), ("2026-02-04", -700, 24300)])
        self.assertEqual((flow["money_in"], flow["money_out"], flow["loans_in"]), (28000, 3700, 8000))
        self.assertEqual([bool(e["line"]) for e in flow["entries"]], [False, True, False, False])  # only costs have a code
        self.assertEqual([(m["month"], m["net"], m["balance"]) for m in flow["months"]],
                         [("2026-01", 5000, 5000), ("2026-02", 19300, 24300)])
        self.assertEqual(flow["balance"], self.group()["cash"])
        one = self.ok("GET", self.roof + "/cashflow")
        self.assertEqual((one["balance"], one["balance"]), (14300, self.ok("GET", self.roof)["totals"]["cash"]))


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

    def test_project_codes(self):
        def add(name, location, year="2026", client=None, **kw):
            new = self.ok("POST", "/api/projects", self.project(
                name=name, location=location, award_year=year, **{"code": "", **kw}), client)["id"]
            return self.ok("GET", f"/api/projects/{new}", client=client)["project"]["code"]
        center = "Harbor Center Renovation @ Sample Mall"
        out = self.ok("POST", "/api/projects/suggest-code",
                      {"name": center, "location": "General Santos City", "award_year": "2026"})
        self.assertEqual(out, {"code": "HC1-GSC-2026", "meaning":
                               "HC = Harbor Center, 1 = 1st contract, GSC = General Santos City, 2026 = year awarded"})
        self.assertEqual(add(center, "General Santos City"), "HC1-GSC-2026")
        self.assertEqual(add("Harbor Center Extension", "gensan", "2027"), "HC2-GSC-2027")
        self.assertEqual(add(center, "Davao City"), "HC1-DVO-2026")
        self.assertEqual(add(center, ""), "HC1-2026")
        self.assertEqual(add(center, "General Santos City", client=self.second_company()), "HC1-GSC-2026")
        self.assertEqual(add("Any", "Lake Sebu", code="AN1-SEB-2026"), "AN1-SEB-2026")
        self.assertEqual(add("Other House", "lake  sebu"), "OH1-SEB-2026")  # keeps the chosen city code
        self.fails(409, "POST", "/api/projects", self.project(code="HC1-GSC-2026"))
        self.fails(400, "POST", "/api/projects", self.project(code="Z", award_year="26"))
        self.fails(400, "PUT", self.p, self.project(code=""))

    def test_code_parts(self):
        for name, expected in [("Harbor Center", "HC"), ("Warehouse", "WAR"), ("Proposed Two-Storey Residence", "TSR"),
                               ("House of Peña (Phase 2)", "HP"), ("Renovation", "REN"), ("Ana's Bakery - Lagao", "AB"),
                               ("@ Mall", "MAL"), ("2026", ""), ("", "")]:
            self.assertEqual(codes.initials(name)[0], expected, name)
        for place, expected in [("General Santos City", "GSC"), ("Brgy. Lagao, General Santos", "GSC"),
                                ("Cebu St., Davao City, Davao del Sur", "DVO"), ("Polomolok, South Cotabato", "POL"),
                                ("Norala, South Cotabato", "NOR"), ("Cotabato City", "CBO"), ("Lake Sebu", "LSE"),
                                ("South Cotabato", "SCO"), ("", ""), ("???", "")]:
            self.assertEqual(codes.city_code(place), expected, place)

    def test_projects_from_earlier_version_are_upgraded(self):
        with closing(self.app.connect()) as db:
            db.execute("ALTER TABLE projects DROP COLUMN location")
            db.execute("ALTER TABLE projects DROP COLUMN parent_id")
            db.execute("ALTER TABLE projects DROP COLUMN award_year")
        self.c.app = self.app = cc.App(self.app.db_path)
        project = self.ok("GET", self.p)["project"]
        self.assertEqual((project["code"], project["location"], project["award_year"]), ("P1", "", None))
        self.ok("PUT", self.p, self.project(location="Tupi", award_year="2025"))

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

    def test_construction_control_needs_sign_in(self):
        def get(client, path):
            seen = {}
            env = {"REQUEST_METHOD": "GET", "PATH_INFO": path, "HTTP_COOKIE": client.cookie}
            body = b"".join(self.app(env, lambda status, headers: seen.update(headers, status=status[:3])))
            return seen, body
        pages = [cc.CONTROL + str(f.relative_to(cc.ROOT / "construction-control").as_posix())
                 for f in (cc.ROOT / "construction-control").rglob("*.*") if f.name != "index.html"]
        self.assertEqual({cc.CONTROL, *pages}, set(cc.CONTROL_FILES))
        for path in cc.CONTROL_FILES:
            seen, body = get(Client(self.app), path)
            self.assertEqual((seen["status"], seen["Location"], body), ("302", "/", b""), path)
            seen, body = get(self.c, path)
            self.assertEqual(seen["status"], "200", path)
            self.assertIn("cdnjs.cloudflare.com", seen["Content-Security-Policy"])
        self.assertIn(b"saved only in this browser", get(self.c, cc.CONTROL)[1])
        self.assertEqual(get(self.c, "/construction-control")[0]["Location"], cc.CONTROL)
        self.assertEqual(get(self.c, "/")[0]["Content-Security-Policy"], "default-src 'self'; frame-ancestors 'none'")

    def test_cross_site_posts_blocked(self):
        status, _ = self.c.call("POST", "/api/sample", HTTP_ORIGIN="https://evil.test")
        self.assertEqual(status, 403)
        status, _ = self.c.call("POST", "/api/sample", CONTENT_TYPE="text/plain")
        self.assertEqual(status, 415)


if __name__ == "__main__":
    unittest.main()
