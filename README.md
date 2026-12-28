# BlkLabs Construction Oversight

Needs Python 3.12 or later. Only the hosted version needs a package (`requirements.txt`).

    python app.py            then open http://localhost:8790
    python -m unittest       runs the tests

The first visit asks for your company and creates the admin account.
Data is one file, `data/cost-control.db`. Copy a file from `backups` rather than the live one.

## Project codes

`HC1-GSC-2026` means Harbor Center, 1st contract, General Santos City, awarded in 2026. The code fills
in from the project name, city and year, and you can type your own.

- Words like "renovation" and anything after "@" are left out of the initials.
- The contract number goes up when the same initials are already used in the same city.
- Cities with an airport use its code, except General Santos (GSC). The list is in `codes.py`. If you change
  a city's code on a project, later projects in that city follow it.

## How the figures work

- Revised budget = budget + approved budget changes
- Open commitments = approved commitments less what has been billed against them (never below zero)
- Still to commit = your own estimate if entered, otherwise the revised budget not yet spent or committed
- Forecast = actual cost + open commitments + still to commit
- Variance = revised budget - forecast (negative means over budget)
- Forecast margin = contract value + approved contract changes - forecast

- Retention = work billed x retention %, kept back by the client until you bill its release
- Amount due on a billing = work billed - retention - other deductions + retention released
- Cash position = client payments + loans and transfers in - costs paid - loans and transfers out

Billing amounts are before tax. Draft billings are left out of the totals.
Pending changes and draft commitments are left out of the forecast.

## Projects with several contracts

A main project can hold several contracts, each with its own budget, billing, costs and profit. Create the
project with "Several contracts", or use "Add contract" on an existing one.

- `HC-GSC-2026` is the main project. `HC1-GSC-2026` and `HC2-GSC-2026` are its 1st and 2nd contracts.
- The main project shows combined figures. Record costs that belong to no single contract, such as fuel,
  in the main project. They count in its total but not in any contract.
- To move a cost, billing or payment to another contract, open it and change its Contract.

To delete a project or contract, an admin opens Edit and chooses Delete, then types its code. Everything
recorded in it is removed, so account balances change. A backup is saved first in the `backups` folder.
Delete a project's contracts before the project itself. `--restore FILE` replaces all data with a backup,
including anything entered after the backup was made.

Every project and contract has a cash flow: money in and out by date, with monthly totals and a running
balance. Moving money between its own accounts or contracts is not counted as in or out. The entries can be
searched and filtered by month, contract, person, type, cost code and account.

## Bank and cash

Add each bank account, cash fund or e-wallet under Money, with its balance on the day you start. Then:

- A cost is unpaid until you choose the account it was paid from.
- Record each client payment under the project's Client billing tab, against a billing if there is one.
- Under Money, record transfers, loans and money that belongs to no project, such as office expenses.
- A loan is never income or a cost. Money shows what you still owe, or are owed, for each person.
- Balances always come from the entries. To check one, enter the bank statement balance or your cash
  count in the account, and the app shows any difference on that date.

A cost is paid from one account in full. If you pay in parts, record each part as its own cost.

If one payment covers several contracts, choose Money out on the main project, then Split between contracts.
Divide it evenly, by contract value or with your own amounts. Each contract gets its own cost entry, which can be
edited or deleted separately. "Shared by all contracts" keeps the whole cost on the main project instead.

To split a shared cost already entered, open it and choose Split between contracts. To split many at once, use
Split shared costs under Shared costs, for all of them or one cost code; a backup is made first. Their budget and
commitments move with them, so the totals of the whole project stay the same.

## Construction Control

The "Construction Control" link opens a separate tool for contract scope, site progress, material requests, stock
and progress invoices. Its files are in `construction-control/`. You must be signed in to open it.

- Its records are saved in the browser you use (localStorage), not in `data/cost-control.db`. They do not appear on
  another device, are not in the backups below, and are lost if the browser data is cleared.
- Anyone using the same browser can see them, even after you sign out or as another company.
- Nothing is shared with the projects, costs or billings in Construction Oversight.
- Download a backup in its Settings page. Invoice PDFs use jsPDF from cdnjs and the font comes from Google Fonts,
  so both need an internet connection.

## Client companies

`python app.py --add-company "Client name"` adds a company that cannot see any other company's records.

## Passwords

People change their own password with the Password button. If someone forgets theirs, an admin opens
Team and creates a reset link. If the only admin is locked out, run this where the app is running:

    python app.py --reset-link name@example.com

## Backups

While the app runs it makes one checked backup a day in the `backups` folder beside the database and
keeps the latest 14. Backups hold every company's data, so keep them private.

    python app.py --backup           makes one now
    python app.py --restore FILE     replaces ALL data (saves the current data first)

After a restore, everyone has to sign in again.

## Put it online with Render

`render.yaml` describes the setup: one small paid web service in Singapore with a 1 GB disk.
Render supplies HTTPS. The region cannot be changed after creation, so check it first.

1. Push this folder to the `cost-control` branch on GitHub. `main` there is a different app, Blk Books,
   so do not merge the two. `.gitignore` leaves out the database; never commit data or codes.
2. In Render, choose New > Blueprint, pick the repository and the
   `cost-control` branch, check the price and create it.
3. Open the service's Environment page and copy `BLK_SETUP_CODE`.
4. Open the app's address, enter that code and create your admin account.
5. In the service's Shell, run `python app.py --backup` and confirm it reports a backup.

Updates go live only when you deploy them in Render, and the app is unavailable for a few seconds.
Render also takes a daily snapshot of the disk and keeps it for 7 days. Once a month, copy a
backup to somewhere outside Render as well.

Keep it at one instance: the database is a file on one disk. Move to PostgreSQL before running
several instances or taking on many client companies.
