"""Hosted version: a production web server that sits behind the host's HTTPS."""
import os
from pathlib import Path

from waitress import serve

from app import MAX_IMPORT, ROOT, App


def main():
    os.environ.setdefault("BLK_HTTPS", "1")
    if not os.environ.get("BLK_SETUP_CODE"):
        raise SystemExit("Set BLK_SETUP_CODE, so a stranger cannot claim the admin account")
    db = Path(os.environ.get("BLK_DB") or ROOT / "data" / "cost-control.db")
    db.parent.mkdir(parents=True, exist_ok=True)
    app = App(db)
    app.start_daily_backups()
    serve(app, host=os.environ.get("BLK_HOST", "0.0.0.0"), port=int(os.environ.get("PORT", 8790)),
          threads=8, ident=None, url_scheme="https", max_request_body_size=MAX_IMPORT + 1_000_000)


if __name__ == "__main__":
    main()
