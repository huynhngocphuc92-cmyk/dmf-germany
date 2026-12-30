"""Operator-only D1 access for the editorial tools. Credentials stay in memory."""
import json
import os
from pathlib import Path
import subprocess
import uuid
from functools import lru_cache
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
CONFIG = json.loads((ROOT / "wrangler.jsonc").read_text())
DB = next(item for item in CONFIG["d1_databases"] if item["binding"] == "DMF_DB")
URL = f'https://api.cloudflare.com/client/v4/accounts/{CONFIG["account_id"]}/d1/database/{DB["database_id"]}/query'


@lru_cache(maxsize=1)
def token():
    if os.getenv("CLOUDFLARE_API_TOKEN"):
        return os.environ["CLOUDFLARE_API_TOKEN"]
    result = subprocess.run(
        [str(ROOT / "node_modules/.bin/wrangler"), "auth", "token", "--json"],
        cwd=ROOT, capture_output=True, check=True, text=True
    )
    return json.loads(result.stdout)["token"]


def query(sql, params=()):
    req = urllib.request.Request(URL, data=json.dumps({"sql": sql, "params": params}).encode(),
        headers={"Authorization": f"Bearer {token()}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=45) as response:
        body = json.load(response)
    if not body["success"] or not body["result"][0]["success"]:
        raise RuntimeError("D1 query failed")
    return body["result"][0]["results"]


def posts(published=False, ascending=False):
    where = "WHERE status='published'" if published else ""
    order = "ASC" if ascending else "DESC"
    rows = []
    while True:
        page = query(f"SELECT * FROM posts {where} ORDER BY published_at {order}, id LIMIT 40 OFFSET ?", [len(rows)])
        rows.extend(page)
        if len(page) < 40:
            return rows


def update_content(post_id, content):
    if not query("UPDATE posts SET content=?, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status='published' RETURNING id", [content, post_id]):
        raise RuntimeError("Post missing or no longer published")


def upsert_posts(records):
    columns = "title slug excerpt content cover_image status published_at author_id meta_title meta_description updated_at".split()
    sql = "INSERT INTO posts (id," + ",".join(columns) + ") VALUES (" + ",".join(["?"] * (1 + len(columns))) + ") ON CONFLICT(slug) DO UPDATE SET " + ",".join(c+"=excluded."+c for c in columns if c != "slug") + " RETURNING id"
    for record in records:
        if not query(sql, [str(uuid.uuid4())]+[record[c] for c in columns]):
            raise RuntimeError("Post was not saved")
