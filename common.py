"""Small helpers shared by app.py and blkbooks.py."""


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status, self.message = status, message


def insert(db, table, values):
    marks = ",".join("?" * len(values))
    return db.execute(f"INSERT INTO {table} ({','.join(values)}) VALUES ({marks})",
                      list(values.values())).lastrowid


def rows(db, sql, *args):
    return [dict(r) for r in db.execute(sql, args)]
