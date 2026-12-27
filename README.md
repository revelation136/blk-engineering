# BlkLabs Construction Oversight

Needs Python 3.12 or later. Only the hosted version needs a package (`requirements.txt`).

    python app.py            then open http://localhost:8790
    python -m unittest       runs the tests

The first visit asks for your company and creates the admin account.
Data is one file, `data/cost-control.db`. Copy a file from `backups` rather than the live one.

## How the figures work

- Revised budget = budget + approved budget changes
- Open commitments = approved commitments less what has been billed against them (never below zero)
- Still to commit = your own estimate if entered, otherwise the revised budget not yet spent or committed
- Forecast = actual cost + open commitments + still to commit
- Variance = revised budget - forecast (negative means over budget)
- Forecast margin = contract value + approved contract changes - forecast

- Retention = work billed x retention %, kept back by the client until you bill its release
- Amount due on a billing = work billed - retention - other deductions + retention released
- Cash position = all money received, with transfers between projects - actual costs recorded (it assumes recorded costs are paid)

Billing amounts are before tax. Draft billings are left out of the totals.
Pending changes and draft commitments are left out of the forecast.

## Import from Blk Books

Enter money once, in Blk Books. There, download the JSON backup (Setup or Reports). Here, open
Projects > Import from Blk Books and choose the file. You see the changes before anything is saved.

- It brings in projects, contract values, budget lines, costs, billings and money received.
  Contracts are added together into one contract value.
- A cost that fits one budget line gets that cost code. You choose the code when a cost fits several
  lines or none.
- Importing a newer backup adds, updates and removes records to match Blk Books, without duplicates.
  Older backups are refused.
- Cost codes, categories, estimates, commitments and change orders that you set here are kept. A cost
  stays on the code it was first given until you move it here.
- Imported details can only be changed in Blk Books, and new costs and billings are added there.
- Each project's cash must equal its Blk Books balance exactly, or nothing is saved.

Watch out for: variations entered as contracts in Blk Books are already in the contract value, so do not
also add their contract change as a change order here. If you undo a spreadsheet import in Blk Books and
import it again, its records count as new, so links to commitments made here are lost.

Backup files hold real financial data. Never put one in this folder's Git repository.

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
