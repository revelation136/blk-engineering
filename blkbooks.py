"""Imports a Blk Books backup file (JSON) into Construction Oversight.

Blk Books stays the place where money is entered. Each imported project is linked to its Blk Books
project, so a newer backup updates the same records. What Construction Oversight adds is never overwritten:
cost codes, categories, links to commitments, estimates and change orders.
"""
import json
import re
from datetime import date
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from common import ApiError, insert, rows

TABLES = ("lines", "costs", "billings", "receipts")
# Fields that come from Blk Books and can only be changed there.
MANAGED = {
    "projects": ("name", "client", "status", "currency", "contract_value"),
    "lines": ("name", "budget"),
    "costs": ("date", "vendor", "reference", "description", "amount"),
}
STATUS = {"ongoing": "active", "onhold": "on_hold", "completed": "complete"}
CURRENCY = {"₱": "PHP", "P": "PHP", "$": "USD", "€": "EUR"}
UNBUDGETED = "__none"
MAX_CENTS = 10 ** 14


class Bad(Exception):
    """A record that cannot be imported as it is."""


def norm(value):
    return " ".join(str(value or "").lower().split())


def short(value, limit=200):
    return " ".join(str(value or "").split())[:limit].strip()


def cents(value):
    try:
        amount = Decimal(str(value or 0))
        if not amount.is_finite() or abs(amount) > MAX_CENTS // 100:
            raise ValueError
    except (InvalidOperation, ValueError):
        raise Bad("has an amount that is not a number")
    return int((amount * 100).quantize(Decimal(1), ROUND_HALF_UP))


def day(value):
    try:
        return date.fromisoformat(str(value or "")).isoformat()
    except ValueError:
        raise Bad("has no valid date")


def positive(value, what):
    if value < 0:
        raise Bad(f"has a negative {what}")
    return value


def read(data):
    """Check the file and return {collection: {id: record}} plus its export time and settings."""
    if not isinstance(data, dict) or data.get("app") != "blk-books":
        raise ApiError(400, "This is not a Blk Books backup file")
    if data.get("version") != 1:
        raise ApiError(400, "This backup comes from a Blk Books version that is not supported yet")
    exported = data.get("exportedAt")
    if not isinstance(exported, str) or not re.match(r"\d{4}-\d\d-\d\dT\d\d:\d\d", exported):
        raise ApiError(400, "The backup does not say when it was made")
    backup = {"exported": exported[:30],
              "settings": data["settings"] if isinstance(data.get("settings"), dict) else {}}
    for name in ("projects", "txns", "billings", "budget"):
        items = data.get(name)
        if not isinstance(items, list) or not all(
                isinstance(i, dict) and isinstance(i.get("id"), str) and i["id"] for i in items):
            raise ApiError(400, f"The backup is damaged: '{name}' cannot be read")
        backup[name] = {i["id"]: i for i in items}
        if len(backup[name]) != len(items):
            raise ApiError(400, f"The backup is damaged: '{name}' has repeated records")
    return backup


def names_in(match, key):
    values = match.get(key) if isinstance(match, dict) else None
    return {norm(v) for v in values if norm(v)} if isinstance(values, list) else set()


def guess_category(line):
    words = norm(f"{line.get('name')} {' '.join(names_in(line.get('match'), 'fundTypes'))}")
    for category, pattern in (("subcontract", r"subcon"), ("labor", r"payroll|labou?r|salar|wage"),
                              ("equipment", r"equipment|tool|rental"), ("material", r"material")):
        if re.search(pattern, words):
            return category
    return "other"


def translate(backup, project):
    """Turn one Blk Books project into Construction Oversight records. Nothing is written here."""
    pid, problems, warnings = project["id"], [], []
    records = {name: {} for name in TABLES}
    rules, groups, balance = {}, {}, 0

    def attempt(label, work):
        try:
            return work()
        except Bad as e:
            problems.append(f"{label} {e}")

    contracts = [c for c in project.get("contracts") or [] if isinstance(c, dict)]
    contract_names = {c.get("id"): short(c.get("name")) for c in contracts}
    symbol = short(backup["settings"].get("currencySymbol") or "₱").upper()
    currency = CURRENCY.get(symbol) or (symbol if re.fullmatch("[A-Z]{3}", symbol) else None)
    if not currency:
        currency = "PHP"
        warnings.append("The currency symbol was not recognized, so PHP is used")
    values = {
        "name": short(project.get("name")) or "Unnamed project", "client": short(project.get("client")),
        "status": STATUS.get(project.get("status"), "active"), "currency": currency,
        "contract_value": attempt("The contract", lambda: positive(
            sum(cents(c.get("amount")) for c in contracts), "value"))}

    budget = [b for b in backup["budget"].values() if b.get("projectId") == pid]
    budget.sort(key=lambda b: (b.get("sortOrder") or 0, norm(b.get("name"))))
    for line in budget:
        name = short(line.get("name")) or "Unnamed line"
        allowance = attempt(f"Budget line '{name}'",
                            lambda: positive(cents(line.get("allowance")), "allowance"))
        records["lines"][line["id"]] = {"values": {"name": name, "budget": allowance},
                                        "category": guess_category(line)}
        rules[line["id"]] = (names_in(line.get("match"), "careOf"),
                             names_in(line.get("match"), "fundTypes"))

    def matches(care, fund):  # the same test Blk Books uses
        return [i for i, (cares, funds) in rules.items()
                if (cares or funds) and (not cares or care in cares) and (not funds or fund in funds)]

    own_billings = {i: b for i, b in backup["billings"].items() if b.get("projectId") == pid}
    received = dict.fromkeys(own_billings, 0)

    def other(source, t, amount, description):
        records["receipts"][source] = {"values": {
            "date": day(t.get("date")), "party": short(t.get("party") or t.get("careOf")),
            "reference": short(t.get("ref"), 80), "description": short(description, 500),
            "amount": amount}}

    def project_name(i):
        return short(backup["projects"].get(i, {}).get("name")) or "another project"

    def entry(source, t):
        nonlocal balance
        amount, kind, text = cents(t.get("amount")), t.get("kind"), short(t.get("description"), 400)
        if not amount:
            return
        if kind == "out" and t.get("projectId") == pid:
            care, fund = short(t.get("careOf")), short(t.get("fundType"))
            key = json.dumps([norm(care), norm(fund)])
            if key not in groups:
                groups[key] = {"care": care, "fund": fund, "matched": matches(norm(care), norm(fund))}
            records["costs"][source] = {"group": key, "values": {
                "date": day(t.get("date")), "vendor": care, "reference": short(t.get("ref"), 80),
                "description": short(": ".join(filter(None, (fund, text))), 500), "amount": amount}}
            balance -= amount
        elif kind == "in" and t.get("projectId") == pid:
            if t.get("billingId") in received:
                received[t["billingId"]] += amount
            else:
                other(source, t, amount, text or "Money received")
            balance += amount
        elif kind == "transfer" and t.get("projectId") != t.get("toProjectId"):
            if t.get("projectId") == pid:
                other(source + ":from", t, -amount,
                      f"Transfer to {project_name(t.get('toProjectId'))}: {text}")
                balance -= amount
            elif t.get("toProjectId") == pid:
                other(source + ":to", t, amount,
                      f"Transfer from {project_name(t.get('projectId'))}: {text}")
                balance += amount
        elif kind not in ("in", "out", "transfer"):
            raise Bad("is of an unknown type")

    for source, t in backup["txns"].items():
        if pid in (t.get("projectId"), t.get("toProjectId")):
            label = f"Entry '{short(t.get('description'), 60) or 'no description'}' ({t.get('date') or 'no date'})"
            attempt(label, lambda: entry(source, t))

    def billing(b, got):
        released = b.get("type") == "retention"
        rate = 0 if released else cents(10 if b.get("retentionPct") in (None, "") else b["retentionPct"])
        if not 0 <= rate <= 10_000:
            raise Bad("has a retention rate outside 0 to 100%")
        name = contract_names.get(b.get("contractId")) if len(contracts) > 1 else ""
        return {"values": {
            "date": day(b.get("date")), "status": "submitted",
            "description": short(": ".join(filter(None, (name, short(b.get("description"), 280)))), 500),
            "work": 0 if released else positive(cents(b.get("gross")), "amount"),
            "retention_rate": rate,
            "deductions": 0 if released else positive(cents(b.get("deductions")), "deduction"),
            "released": positive(cents(b.get("amount")), "amount") if released else 0,
            "received": positive(got, "amount received")}}

    for source, b in sorted(own_billings.items(), key=lambda x: str(x[1].get("date"))):
        label = f"Billing '{short(b.get('description'), 60) or 'no description'}' ({b.get('date') or 'no date'})"
        records["billings"][source] = attempt(label, lambda: billing(b, received[source]))

    return {"source": pid, "values": values, "records": records, "groups": groups,
            "balance": balance, "problems": problems, "warnings": warnings}


def next_code(prefix, used):
    n = 1
    while f"{prefix}{n:02}" in used:
        n += 1
    used.add(f"{prefix}{n:02}")
    return f"{prefix}{n:02}"


def compare(current, wanted):
    """Which source ids are new, changed and gone."""
    added = [s for s in wanted if s not in current]
    changed = [s for s in wanted if s in current
               and any(current[s][k] != v for k, v in wanted[s]["values"].items())]
    removed = [s for s in current if s not in wanted and s != UNBUDGETED]
    return added, changed, removed


def examine(db, company, backup, project):
    """Translate one project and compare it with what was imported before."""
    plan = translate(backup, project)
    link = db.execute("SELECT * FROM blk_links WHERE company_id = ? AND source_id = ?",
                      (company, project["id"])).fetchone()
    plan["project_id"] = pid = link["project_id"] if link else None
    plan["current"] = {t: {} for t in TABLES}
    lines = []
    if pid:
        if backup["exported"] < link["exported_at"]:
            plan["problems"].append("A newer backup was already imported for this project")
        for table in TABLES:
            for r in rows(db, f"SELECT i.source_id, t.* FROM blk_records i JOIN {table} t ON t.id = i.entity_id "
                              "WHERE i.project_id = ? AND i.entity = ?", pid, table):
                plan["current"][table][r["source_id"]] = r
        lines = rows(db, "SELECT id, code, name FROM lines WHERE project_id = ? ORDER BY code", pid)
    elif db.execute("SELECT 1 FROM projects WHERE company_id = ? AND lower(name) = lower(?)",
                    (company, plan["values"]["name"])).fetchone():
        plan["warnings"].append("Construction Oversight already has a project with this name. "
                                "This import creates a second, separate one")

    plan["changes"] = {} if plan["problems"] else {
        t: compare(plan["current"][t], plan["records"][t]) for t in TABLES}

    # Cost codes that can be chosen: those from Blk Books, plus any added in Construction Oversight.
    imported = {r["id"]: s for s, r in plan["current"]["lines"].items()}
    options = {"none": "Not in the budget"}
    for source, line in plan["records"]["lines"].items():
        options["src:" + source] = line["values"]["name"]
    for line in lines:
        if line["id"] not in imported:
            options[f"line:{line['id']}"] = f"{line['code']} {line['name']}"
    plan["options"] = options

    def option_for(line_id):
        source = imported.get(line_id)
        return "none" if source == UNBUDGETED else f"src:{source}" if source else f"line:{line_id}"

    earlier = {}  # how costs like this one were assigned last time
    for source, cost in sorted(plan["current"]["costs"].items(), key=lambda x: x[1]["date"]):
        if source in plan["records"]["costs"]:
            earlier[plan["records"]["costs"][source]["group"]] = option_for(cost["line_id"])

    plan["questions"] = []
    new_costs = plan["changes"]["costs"][0] if plan["changes"] else []
    for key, group in plan["groups"].items():
        costs = [plan["records"]["costs"][s] for s in new_costs
                 if plan["records"]["costs"][s]["group"] == key]
        if not costs or len(group["matched"]) == 1:
            continue
        suggested = earlier.get(key)
        if suggested not in options:
            suggested = "" if group["matched"] else "none"
        plan["questions"].append({
            "key": key, "care": group["care"], "fund": group["fund"], "count": len(costs),
            "total": sum(c["values"]["amount"] for c in costs), "matched": len(group["matched"]),
            "suggested": suggested})
    plan["questions"].sort(key=lambda q: (-q["matched"], -q["total"]))
    return plan


def preview(db, company, data):
    backup = read(data)
    result = []
    for project in backup["projects"].values():
        plan = examine(db, company, backup, project)
        result.append({
            "source": plan["source"], "project_id": plan["project_id"], "name": plan["values"]["name"],
            "currency": plan["values"]["currency"], "contract_value": plan["values"]["contract_value"],
            "balance": plan["balance"], "problems": plan["problems"][:20],
            "problem_count": len(plan["problems"]), "warnings": plan["warnings"],
            "changes": {t: [len(x) for x in c] for t, c in plan["changes"].items()},
            "questions": plan["questions"], "options": plan["options"]})
    strays = sum(1 for t in backup["txns"].values() if t.get("projectId") not in backup["projects"])
    result.sort(key=lambda p: norm(p["name"]))
    return {"exported": backup["exported"], "projects": result, "strays": strays}


def run(db, user, data, selected, choices, log):
    """Write the selected projects. The caller's transaction makes this all or nothing."""
    backup = read(data)
    if not isinstance(selected, list) or not selected:
        raise ApiError(400, "Choose at least one project")
    if not isinstance(choices, dict):
        raise ApiError(400, "Bad request")
    done = []
    for source in dict.fromkeys(map(str, selected)):
        if source not in backup["projects"]:
            raise ApiError(400, "A chosen project is not in this backup")
        plan = examine(db, user["company_id"], backup, backup["projects"][source])
        picked = choices.get(source)
        done.append(write(db, user, backup, plan, picked if isinstance(picked, dict) else {}, log))
    return done


def write(db, user, backup, plan, picked, log):
    values, company = plan["values"], user["company_id"]
    if plan["problems"]:
        raise ApiError(400, f"{values['name']}: {plan['problems'][0]}. Nothing was imported")

    pid = plan["project_id"]
    if pid:
        old = dict(db.execute("SELECT * FROM projects WHERE id = ?", (pid,)).fetchone())
        update(db, user, pid, "projects", old, values, log)
        db.execute("UPDATE blk_links SET exported_at = ? WHERE project_id = ?", (backup["exported"], pid))
    else:
        used = {r["code"] for r in rows(db, "SELECT code FROM projects WHERE company_id = ?", company)}
        base = re.sub(r"[^A-Z0-9]+", "-", values["name"].upper()).strip("-")[:24].strip("-") or "PROJECT"
        code, n = base, 1
        while code in used:
            n += 1
            code = f"{base}-{n}"
        pid = insert(db, "projects", dict(values, company_id=company, code=code, role="general_contractor"))
        insert(db, "blk_links", {"project_id": pid, "company_id": company, "source_id": plan["source"],
                                 "exported_at": backup["exported"]})
    own = {"company_id": company, "project_id": pid}

    def add(table, source, fields):
        new = insert(db, table, dict(own, **fields))
        insert(db, "blk_records", {"project_id": pid, "entity": table, "source_id": source, "entity_id": new})
        return new

    def drop(table, source):
        old = plan["current"][table][source]
        db.execute("DELETE FROM blk_records WHERE project_id = ? AND entity = ? AND source_id = ?",
                   (pid, table, source))
        db.execute(f"DELETE FROM {table} WHERE id = ?", (old["id"],))
        log(db, user, pid, "deleted", table, old["id"], {k: v for k, v in old.items() if k != "source_id"}, None)

    for table in TABLES:
        for source in plan["changes"][table][1]:
            update(db, user, pid, table, plan["current"][table][source],
                   plan["records"][table][source]["values"], log)

    codes = {r["code"] for r in rows(db, "SELECT code FROM lines WHERE project_id = ?", pid)}
    line_ids = {s: r["id"] for s, r in plan["current"]["lines"].items()}
    for source in plan["changes"]["lines"][0]:
        line = plan["records"]["lines"][source]
        line_ids[source] = add("lines", source, dict(
            line["values"], code=next_code("B", codes), category=line["category"]))

    def line_for(group_key):
        matched = plan["groups"][group_key]["matched"]
        choice = "src:" + matched[0] if len(matched) == 1 else picked.get(group_key)
        if choice not in plan["options"]:
            group = plan["groups"][group_key]
            raise ApiError(400, f"{values['name']}: choose a cost code for "
                                f"{group['care'] or 'no name'} / {group['fund'] or 'no fund type'}")
        if choice.startswith("line:"):
            return int(choice[5:])
        source = UNBUDGETED if choice == "none" else choice[4:]
        if source not in line_ids:
            line_ids[source] = add("lines", source, {
                "code": next_code("X", codes), "name": "Not in the budget", "category": "other", "budget": 0})
        return line_ids[source]

    assigned = {}
    for source in plan["changes"]["costs"][0]:
        cost = plan["records"]["costs"][source]
        if cost["group"] not in assigned:
            assigned[cost["group"]] = line_for(cost["group"])
        add("costs", source, dict(cost["values"], line_id=assigned[cost["group"]]))

    numbers = {r["number"] for r in rows(db, "SELECT number FROM billings WHERE project_id = ?", pid)}
    for source in plan["changes"]["billings"][0]:
        add("billings", source, dict(plan["records"]["billings"][source]["values"],
                                     number=next_code("BILL-", numbers)))
    for source in plan["changes"]["receipts"][0]:
        add("receipts", source, plan["records"]["receipts"][source]["values"])

    for table in ("costs", "billings", "receipts"):
        for source in plan["changes"][table][2]:
            drop(table, source)
    for source in plan["changes"]["lines"][2]:
        old = plan["current"]["lines"][source]
        if any(db.execute(f"SELECT 1 FROM {t} WHERE line_id = ?", (old["id"],)).fetchone()
               for t in ("costs", "commitments", "changes")):
            update(db, user, pid, "lines", old, {"budget": 0}, log)  # still in use, so keep the code
        else:
            drop("lines", source)

    counts = [sum(len(c[i]) for c in plan["changes"].values()) for i in range(3)]
    log(db, user, pid, "imported", "projects", pid, None, {
        "name": f"Blk Books backup of {backup['exported'][:16].replace('T', ' ')} UTC: "
                f"{counts[0]} added, {counts[1]} changed, {counts[2]} removed"})
    return {"id": pid, "name": values["name"], "balance": plan["balance"],
            "added": counts[0], "changed": counts[1], "removed": counts[2]}


def update(db, user, pid, table, old, values, log):
    changed = {k: v for k, v in values.items() if old[k] != v}
    if changed:
        sets = ",".join(f"{k} = ?" for k in changed)
        db.execute(f"UPDATE {table} SET {sets} WHERE id = ?", [*changed.values(), old["id"]])
        log(db, user, pid, "changed", table, old["id"], {k: old[k] for k in changed}, changed)


def link_info(db, pid):
    """What the screens need to know about a linked project, or None."""
    link = db.execute("SELECT exported_at FROM blk_links WHERE project_id = ?", (pid,)).fetchone()
    if not link:
        return None
    ids = {t: [] for t in TABLES}
    for r in db.execute("SELECT entity, entity_id FROM blk_records WHERE project_id = ?", (pid,)):
        ids[r["entity"]].append(r["entity_id"])
    return {"exported": link["exported_at"], "records": ids, "managed": MANAGED}


def guard(db, pid, table, old=None, values=None):
    """Stop a change that belongs in Blk Books. values=None means delete; old=None means add."""
    if not db.execute("SELECT 1 FROM blk_links WHERE project_id = ?", (pid,)).fetchone():
        return
    message = "This comes from Blk Books. Change it there, then import a new backup"
    if old is None:
        if table in ("costs", "billings"):
            raise ApiError(400, "This project's money is entered in Blk Books. Add it there, then import a new backup")
        return
    if table != "projects" and not db.execute(
            "SELECT 1 FROM blk_records WHERE project_id = ? AND entity = ? AND entity_id = ?",
            (pid, table, old["id"])).fetchone():
        return
    if values is None or table not in MANAGED or any(old[k] != values[k] for k in MANAGED[table]):
        raise ApiError(400, message)
