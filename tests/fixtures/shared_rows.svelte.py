"""A store whose rows JavaScript hands, keeps and moves from a name to another."""

rows = []
meta = {}
kept = {}


def total():
    return sum(row["n"] for row in rows)


def size():
    return len(rows)


def same():
    return rows[0] is rows[1]


def write_first(n):
    rows[0]["n"] = n


def second_n():
    return rows[1]["n"]


def holds_itself():
    return rows[0]["self"] is rows[0]


def owned_by_itself():
    return rows[0]["child"]["owner"] is rows[0]


def publish_through(link):
    (rows[0]["self"] if link == "self" else rows[0]["child"]["owner"])["title"] = "Published"


def first():
    return rows[0]


def keep_first():
    kept["first"] = rows[0]


def resort():
    global rows
    rows = sorted(rows, key=lambda row: -row["n"])


def held(nested):
    return rows[0] if nested else rows


def kind(nested):
    return type(held(nested)).__name__


def insert_seven(nested):
    held(nested).insert(1, 7)


def joined(nested):
    return ", ".join(held(nested))


def meta_size():
    return len(meta)
