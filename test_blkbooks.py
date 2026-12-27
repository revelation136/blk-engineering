import copy
import unittest
from contextlib import closing

import app as cc
from test_app import PASSWORD, Base, Client


def backup(**kw):
    """A small invented backup in the shape Blk Books exports."""
    def txn(i, kind, amount, day, **more):
        return {"id": i, "kind": kind, "amount": amount, "date": f"2026-06-{day:02}", "projectId": "house",
                "accountId": "cash", "careOf": "", "description": "", "ref": "", **more}
    return {
        "app": "blk-books", "version": 1, "exportedAt": "2026-07-01T08:00:00.000Z",
        "settings": {"currencySymbol": "₱"},
        "projects": [
            {"id": "house", "name": "Test House", "client": "Client", "status": "ongoing",
             "contracts": [{"id": "c1", "name": "Main", "amount": 100000}, {"id": "c2", "name": "Extra", "amount": 5000.5}]},
            {"id": "shop", "name": "Test Shop", "status": "completed", "contracts": []}],
        "budget": [
            {"id": "b1", "projectId": "house", "name": "Crew", "allowance": 30000, "sortOrder": 0,
             "match": {"careOf": ["Juan  Cruz"], "fundTypes": ["Payroll"]}},
            {"id": "b2", "projectId": "house", "name": "Tools", "allowance": 8000, "sortOrder": 1,
             "match": {"careOf": [], "fundTypes": ["Operation"]}},
            {"id": "b3", "projectId": "house", "name": "Ana's purchases", "allowance": 4000, "sortOrder": 2,
             "match": {"careOf": ["Ana"], "fundTypes": []}}],
        "billings": [
            {"id": "i1", "projectId": "house", "contractId": "c1", "type": "progress", "date": "2026-06-05",
             "description": "Progress Invoice", "gross": 20000, "retentionPct": 10, "deductions": 500, "amount": 0},
            {"id": "i2", "projectId": "house", "contractId": "c1", "type": "retention", "date": "2026-06-20",
             "description": "Retention release", "gross": 0, "retentionPct": 10, "deductions": 0, "amount": 1000}],
        "txns": [
            txn("in1", "in", 17500, 6, party="Client", billingId="i1"),
            txn("in2", "in", 3000, 7, party="Client", billingId="", description="Advance"),
            txn("o1", "out", 6000.1, 8, careOf="juan cruz", fundType="Payroll", description="Week 1"),
            txn("o2", "out", 1500, 9, careOf="Ana", fundType="Operation", description="Drill"),
            txn("o3", "out", 250, 10, careOf="Ben", fundType="Food"),
            txn("t1", "transfer", 2000, 11, toProjectId="house", toAccountId="bank"),
            txn("t2", "transfer", 400, 12, toProjectId="shop", toAccountId="cash", description="Loan")],
        "accounts": [], "counts": [], "imports": [], **kw}


ANA, BEN = '["ana", "operation"]', '["ben", "food"]'
CHOICES = {"house": {ANA: "src:b2", BEN: "none"}}
HOUSE_CASH = 1750000 + 300000 - 600010 - 150000 - 25000 - 40000


class Import(Base):
    def preview(self, data):
        return self.ok("POST", "/api/blk-books/preview", {"backup": data})

    def load(self, data, projects=("house", "shop"), choices=CHOICES):
        body = {"backup": data, "projects": list(projects), "choices": choices}
        done = self.ok("POST", "/api/blk-books/import", body)["projects"]
        self.q = f"/api/projects/{done[0]['id']}"
        return self.ok("GET", self.q)

    def refused(self, data, status=400, projects=("house",), choices=CHOICES):
        before = self.ok("GET", "/api/projects")
        out = self.fails(status, "POST", "/api/blk-books/import",
                         {"backup": data, "projects": list(projects), "choices": choices})
        self.assertEqual(self.ok("GET", "/api/projects"), before)
        return out["error"]

    @staticmethod
    def newer(data, days=1):
        data = copy.deepcopy(data)
        data["exportedAt"] = f"2026-07-{1 + days:02}T08:00:00.000Z"
        return data

    def test_first_import(self):
        house = self.load(backup())
        total, p = house["totals"], house["project"]
        self.assertEqual((p["code"], p["currency"], p["contract_value"]), ("TEST-HOUSE", "PHP", 10500050))
        self.assertEqual(total["cash"], HOUSE_CASH)
        lines = {x["name"]: x for x in house["lines"]}
        self.assertEqual({n: x["actual"] for n, x in lines.items()},
                         {"Crew": 600010, "Tools": 150000, "Ana's purchases": 0, "Not in the budget": 25000})
        self.assertEqual((lines["Crew"]["category"], lines["Tools"]["category"]), ("labor", "equipment"))
        first, release = house["billings"]
        self.assertEqual((first["net"], first["unpaid"], release["net"]), (1750000, 0, 100000))
        self.assertEqual(total["retention_held"], 100000)
        self.assertEqual(sorted(r["amount"] for r in house["receipts"]), [-40000, 300000])
        shop = [d for d in self.ok("GET", "/api/projects") if d["project"]["name"] == "Test Shop"][0]
        self.assertEqual((shop["totals"]["cash"], shop["project"]["status"]), (40000, "complete"))

    def test_preview_asks_only_what_is_unclear_and_saves_nothing(self):
        plan = self.preview(backup())
        house = plan["projects"][0]
        self.assertEqual([(q["key"], q["matched"], q["suggested"]) for q in house["questions"]],
                         [(ANA, 2, ""), (BEN, 0, "none")])
        self.assertEqual(house["balance"], HOUSE_CASH)
        self.assertEqual(house["changes"]["costs"], [3, 0, 0])
        self.assertEqual(len(self.ok("GET", "/api/projects")), 1)
        self.assertIn("Ana", self.refused(backup(), choices={}))
        self.refused(backup(), choices={"house": {ANA: "src:other", BEN: "none"}})

    def test_same_backup_twice_changes_nothing(self):
        first = self.load(backup())
        second = self.load(backup())
        self.assertEqual(first, second)
        self.assertEqual(len(self.ok("GET", "/api/projects")), 3)

    def test_newer_backup_updates_and_keeps_cost_control_work(self):
        house = self.load(backup())
        code = {x["name"]: x for x in house["lines"]}
        cost = {x["description"]: x for x in house["costs"]}["Operation: Drill"]
        form = {"code": "09-100", "name": "Tools", "category": "other", "budget": "8000", "remaining": "700"}
        self.ok("PUT", f"{self.q}/lines/{code['Tools']['id']}", form)
        po = self.ok("POST", self.q + "/commitments", {
            "number": "PO1", "vendor": "V", "kind": "purchase_order", "date": "2026-06-01",
            "status": "approved", "line_id": code["Ana's purchases"]["id"], "amount": "2000"})["id"]
        self.ok("PUT", f"{self.q}/costs/{cost['id']}", {
            "date": cost["date"], "vendor": cost["vendor"], "reference": "", "description": cost["description"],
            "amount": "1500.00", "line_id": code["Ana's purchases"]["id"], "commitment_id": po})

        data = self.newer(backup())
        data["txns"][3]["amount"] = 1600                       # changed
        data["txns"] = [t for t in data["txns"] if t["id"] != "o3"]  # deleted
        data["txns"].append(dict(data["txns"][3], id="o9", amount=50))   # new, same kind as before
        data["budget"][1]["allowance"] = 9000
        plan = self.preview(data)["projects"][0]
        self.assertEqual(plan["changes"]["costs"], [1, 1, 1])
        self.assertEqual(plan["questions"][0]["suggested"], "src:b3")  # follows the last choice made
        after = self.load(data, choices={"house": {ANA: "src:b3"}})
        lines = {x["name"]: x for x in after["lines"]}
        self.assertEqual((lines["Tools"]["code"], lines["Tools"]["budget"], lines["Tools"]["remaining"]),
                         ("09-100", 900000, 70000))
        self.assertEqual((after["commitments"][0]["billed"], lines["Ana's purchases"]["actual"]), (160000, 165000))
        self.assertEqual(after["totals"]["cash"], HOUSE_CASH + 25000 - 10000 - 5000)
        self.assertIn("newer backup", self.refused(backup()))

    def test_removed_budget_line_in_use_is_kept_without_budget(self):
        self.load(backup())
        data = self.newer(backup())
        del data["budget"][0], data["budget"][1]  # Crew has a cost, Ana's purchases has none
        lines = {x["name"]: x["budget"] for x in self.load(data)["lines"]}
        self.assertEqual(lines, {"Crew": 0, "Tools": 800000, "Not in the budget": 0})

    def test_imported_records_are_locked(self):
        house = self.load(backup())
        line, cost, billing = house["lines"][0], house["costs"][0], house["billings"][0]
        project = dict(house["project"], contract_value="105000.50")
        self.fails(400, "PUT", self.q, dict(project, name="Other"))
        self.ok("PUT", self.q, dict(project, role="subcontractor", code="H1"))
        self.fails(400, "PUT", f"{self.q}/lines/{line['id']}", dict(line, budget="1", remaining=""))
        body = dict(cost, amount="1", commitment_id="")
        self.fails(400, "PUT", f"{self.q}/costs/{cost['id']}", body)
        self.fails(400, "POST", self.q + "/costs", body)
        for table, item in (("lines", line), ("costs", cost), ("billings", billing)):
            self.fails(400, "DELETE", f"{self.q}/{table}/{item['id']}")
        self.line()  # a project that is not linked still works as before

    def test_problems_block_the_import(self):
        for change, message in [
                (lambda d: d["txns"][2].update(date=""), "no valid date"),
                (lambda d: d["txns"][2].update(amount="abc"), "not a number"),
                (lambda d: d["txns"][2].update(kind="gift"), "unknown type"),
                (lambda d: d["billings"][0].update(gross=-5), "negative"),
                (lambda d: d["billings"][0].update(retentionPct=150), "retention rate")]:
            data = backup()
            change(data)
            self.assertTrue(self.preview(data)["projects"][0]["problem_count"])
            self.assertIn(message, self.refused(data, projects=("shop", "house")))

    def test_wrong_files(self):
        for data in (None, [], {}, {"app": "other"}, backup(version=2), backup(txns=None), backup(txns=[1]),
                     backup(exportedAt=None), backup(projects=[{"id": "a"}, {"id": "a"}])):
            self.fails(400, "POST", "/api/blk-books/preview", {"backup": data})

    def test_access_and_company_separation(self):
        house = self.load(backup())
        self.ok("POST", "/api/users", {"email": "v@a.test", "name": "Vi", "password": PASSWORD, "access": "viewer"})
        viewer = Client(self.app)
        self.ok("POST", "/api/login", {"email": "v@a.test", "password": PASSWORD}, viewer)
        self.fails(403, "POST", "/api/blk-books/preview", {"backup": backup()}, viewer)
        self.fails(401, "POST", "/api/blk-books/preview", {"backup": backup()}, Client(self.app))
        other = self.second_company()
        body = {"backup": backup(), "projects": ["house"], "choices": CHOICES}
        theirs = self.ok("POST", "/api/blk-books/import", body, other)["projects"][0]["id"]
        self.assertNotEqual(theirs, house["project"]["id"])
        self.fails(404, "GET", self.q, client=other)
        self.assertEqual(self.ok("GET", self.q), house)

    def test_size_limit_depends_on_sign_in(self):
        data = backup()
        data["settings"]["padding"] = "x" * (cc.MAX_BODY + 1)
        self.fails(413, "POST", "/api/blk-books/preview", {"backup": data}, Client(self.app))
        self.ok("POST", "/api/blk-books/preview", {"backup": data})
        self.fails(413, "POST", "/api/projects", {"x": "x" * cc.MAX_BODY})

    def test_billing_table_from_earlier_version_is_upgraded(self):
        with closing(self.app.connect()) as db:
            db.execute("ALTER TABLE billings DROP COLUMN deductions")
        self.c.app = self.app = cc.App(self.app.db_path)
        self.assertEqual(self.load(backup())["billings"][0]["deductions"], 50000)


if __name__ == "__main__":
    unittest.main()
