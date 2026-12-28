"""Bank and cash accounts. Every balance is worked out from entries; none is typed in.

Money moves through an account in three ways: a cost paid from it, a payment received into it, or a
"move" (transfer, loan, or other money not tied to a project). Each peso in an account belongs to a
project or, when no project is given, to the company.
"""
from common import ApiError, rows

IN, OUT = ("loan_in", "other_in"), ("loan_out", "other_out")


def entries(db, company):
    """Everything that changed an account, as signed amounts."""
    found = rows(db, """
        SELECT 'costs' AS source, id, account_id, project_id, paid_on AS date, vendor AS party, reference,
               description, -amount AS amount FROM costs WHERE company_id = ? AND account_id IS NOT NULL
        UNION ALL
        SELECT 'payments', id, account_id, project_id, date, party, reference, description, amount
               FROM payments WHERE company_id = ? AND account_id IS NOT NULL""", company, company)
    for m in rows(db, "SELECT * FROM moves WHERE company_id = ?", company):
        base = {"source": "moves", "kind": m["kind"], **{k: m[k] for k in (
            "id", "date", "party", "reference", "description", "account_id", "project_id")}}
        found.append(dict(base, amount=m["amount"] if m["kind"] in IN else -m["amount"]))
        if m["kind"] == "transfer":
            found.append(dict(base, account_id=m["to_account_id"], project_id=m["to_project_id"],
                              amount=m["amount"]))
    return found


def accounts(db, company):
    found = rows(db, "SELECT * FROM accounts WHERE company_id = ? ORDER BY status, name", company)
    by_account = {a["id"]: [] for a in found}
    for e in entries(db, company):
        by_account[e["account_id"]].append(e)
    for a in found:
        own = by_account[a["id"]]
        a["balance"] = a["opening_balance"] + sum(e["amount"] for e in own)
        a["difference"] = None
        if a["statement_date"]:
            a["difference"] = a["statement_balance"] - a["opening_balance"] - sum(
                e["amount"] for e in own if e["date"] <= a["statement_date"])
    return found, by_account


def overview(db, company):
    found, by_account = accounts(db, company)
    projects = rows(db, "SELECT id, code, name, currency, parent_id FROM projects WHERE company_id = ? ORDER BY code",
                    company)
    main = {p["id"]: p["parent_id"] or p["id"] for p in projects}
    shares = {}  # {main project id or "company": {account id: amount}}; contracts count under their main project
    for a in found:
        shares.setdefault("company", {})[a["id"]] = a["opening_balance"]
        for e in by_account[a["id"]]:
            share = shares.setdefault(main.get(e["project_id"], "company"), {})
            share[a["id"]] = share.get(a["id"], 0) + e["amount"]
    loans = rows(db, """
        SELECT trim(party) AS party, a.currency,
               sum(CASE m.kind WHEN 'loan_in' THEN amount ELSE 0 END) AS borrowed,
               sum(CASE m.kind WHEN 'loan_out' THEN amount ELSE 0 END) AS repaid
        FROM moves m JOIN accounts a ON a.id = m.account_id
        WHERE m.company_id = ? AND m.kind IN ('loan_in','loan_out')
        GROUP BY lower(trim(party)), a.currency ORDER BY party""", company)
    return {
        "accounts": found, "shares": shares, "loans": loans,
        "projects": projects,
        "moves": rows(db, "SELECT * FROM moves WHERE company_id = ? ORDER BY date DESC, id DESC", company),
        "unpaid": rows(db, """SELECT p.currency, sum(c.amount) AS amount FROM costs c JOIN projects p ON p.id = c.project_id
                              WHERE c.company_id = ? AND c.account_id IS NULL GROUP BY p.currency""", company),
        "unplaced": db.execute("SELECT count(*) FROM payments WHERE company_id = ? AND account_id IS NULL",
                               (company,)).fetchone()[0]}


def statement(db, company, account_id):
    """One account with a running balance, oldest first."""
    found, by_account = accounts(db, company)
    account = next((a for a in found if a["id"] == account_id), None)
    if not account:
        raise ApiError(404, "Not found")
    balance, codes = account["opening_balance"], {
        p["id"]: p["code"] for p in rows(db, "SELECT id, code FROM projects WHERE company_id = ?", company)}
    lines = sorted(by_account[account_id], key=lambda e: (e["date"], e["amount"] < 0, e["source"], e["id"]))
    for e in lines:
        balance += e["amount"]
        e["balance"], e["project"] = balance, codes.get(e["project_id"], "")
    return {"account": account, "entries": lines}


def cash_flow(db, company, projects):
    """Money in and out of a project and its contracts, oldest first, with a running balance and monthly totals."""
    ids = {p["id"]: p["code"] for p in projects}
    names = {a["id"]: a["name"] for a in rows(db, "SELECT id, name FROM accounts WHERE company_id = ?", company)}
    marks, found = ",".join("?" * len(ids)), []

    def add(source, item, amount, kind, project_id, day, party, line=""):
        found.append({"source": source, "id": item["id"], "date": day, "kind": kind, "project_id": project_id,
                      "code": ids[project_id], "party": party, "line": line, "reference": item["reference"],
                      "description": item["description"], "amount": amount,
                      "account": names.get(item["account_id"], "")})
    for c in rows(db, f"""SELECT c.*, l.code || ' ' || l.name AS line FROM costs c JOIN lines l ON l.id = c.line_id
                          WHERE c.account_id IS NOT NULL AND c.project_id IN ({marks})""", *ids):
        add("costs", c, -c["amount"], "cost", c["project_id"], c["paid_on"], c["vendor"], c["line"])
    for p in rows(db, f"SELECT * FROM payments WHERE project_id IN ({marks})", *ids):
        add("payments", p, p["amount"], "payment", p["project_id"], p["date"], p["party"])
    for m in rows(db, f"SELECT * FROM moves WHERE project_id IN ({marks}) OR to_project_id IN ({marks})", *ids, *ids):
        effect = sum(project_effect(m, pid) for pid in ids)
        if effect:  # moving money between this project's own accounts or contracts is neither in nor out
            inside = m["project_id"] if m["project_id"] in ids else m["to_project_id"]
            add("moves", m, effect, m["kind"], inside, m["date"], m["party"])
    found.sort(key=lambda e: (e["date"], e["amount"] < 0, e["source"], e["id"]))
    balance, months = 0, {}
    for e in found:
        balance += e["amount"]
        e["balance"] = balance
        month = months.setdefault(e["date"][:7], {
            "month": e["date"][:7], "client": 0, "costs": 0, "loans": 0, "transfers": 0, "net": 0})
        group = {"payment": "client", "cost": "costs", "transfer": "transfers"}.get(e["kind"], "loans")
        month[group] += e["amount"]
        month["net"] += e["amount"]
        month["balance"] = balance
    return {"entries": found, "months": list(months.values()),
            "money_in": sum(e["amount"] for e in found if e["amount"] > 0),
            "money_out": -sum(e["amount"] for e in found if e["amount"] < 0), "balance": balance,
            "loans_in": sum(e["amount"] for e in found if e["kind"] == "loan_in"),
            "loans_out": -sum(e["amount"] for e in found if e["kind"] == "loan_out")}


def project_effect(move, pid):
    """How a move changes one project's money."""
    if move["kind"] != "transfer":
        if move["project_id"] != pid:
            return 0
        return move["amount"] if move["kind"] in IN else -move["amount"]
    return (move["amount"] if move["to_project_id"] == pid else 0) - (
        move["amount"] if move["project_id"] == pid else 0)


def check_account(db, company, account_id, day, currency=None):
    """An entry must use this company's account, in the right currency, after its opening balance."""
    account = db.execute("SELECT * FROM accounts WHERE id = ? AND company_id = ?",
                         (account_id, company)).fetchone()
    if not account:
        raise ApiError(404, "Account not found")
    if currency and account["currency"] != currency:
        raise ApiError(400, f"{account['name']} holds {account['currency']}, not {currency}")
    if day < account["opening_date"]:
        raise ApiError(400, f"{account['name']} starts on {account['opening_date']}, so an earlier entry "
                            "is already in its opening balance")
    return account


def check_move(db, company, move):
    """Tidy and check a transfer, loan or other entry."""
    account = check_account(db, company, move["account_id"], move["date"])
    transfer = move["kind"] == "transfer"
    if move["amount"] <= 0:
        raise ApiError(400, "Enter an amount above zero")
    if not transfer:
        move["to_account_id"] = move["to_project_id"] = None
    if move["kind"].startswith("other"):
        move["project_id"] = None  # project money belongs in its costs or payments
    if move["kind"].startswith("loan") and not move["party"]:
        raise ApiError(400, "Enter who the loan is with")
    if transfer:
        if not move["to_account_id"]:
            raise ApiError(400, "Choose the account the money goes to")
        check_account(db, company, move["to_account_id"], move["date"], account["currency"])
        if (move["account_id"], move["project_id"]) == (move["to_account_id"], move["to_project_id"]):
            raise ApiError(400, "Choose a different account or project to move the money to")
    for key in ("project_id", "to_project_id"):
        if move[key]:
            project = db.execute("SELECT currency FROM projects WHERE id = ? AND company_id = ?",
                                 (move[key], company)).fetchone()
            if not project:
                raise ApiError(404, "Project not found")
            if project["currency"] != account["currency"]:
                raise ApiError(400, "The project and the account use different currencies")


def check_account_change(db, company, old, new):
    if bool(new["statement_date"]) != (new["statement_balance"] is not None):
        raise ApiError(400, "Enter both the statement date and its balance, or leave both empty")
    if new["statement_date"] and new["statement_date"] < new["opening_date"]:
        raise ApiError(400, "The statement date is before the opening date")
    if old:
        used = [e["date"] for e in entries(db, company) if e["account_id"] == old["id"]]
        if used and new["currency"] != old["currency"]:
            raise ApiError(400, "This account already has entries, so its currency cannot change")
        if used and min(used) < new["opening_date"]:
            raise ApiError(400, f"This account has an entry on {min(used)}, so it cannot start later than that")
