// Loaded only by the separate Next smoke-test process. The SQLite fixture never
// uses production bindings, auth secrets or network services outside loopback.
const port = Number(process.env.DMF_FIXTURE_PORT);
const key = process.env.DMF_FIXTURE_KEY;
if (!Number.isInteger(port) || !key || process.env.APP_ENV !== "preview") {
  throw new Error("Missing isolated test fixture");
}
async function call(statements, batch = false) {
  const response = await fetch(`http://127.0.0.1:${port}/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: JSON.stringify({ statements, batch }),
    cache: "no-store",
    signal: AbortSignal.timeout(26000),
  });
  if (!response.ok) throw new Error("SQLite fixture unavailable");
  return response.json();
}
function prepare(sql, params = []) {
  const statement = { sql, params };
  const all = () => call([statement]);
  return {
    statement,
    bind: (...args) => prepare(sql, args),
    all,
    run: all,
    async first(name) {
      const row = (await all()).results[0];
      return name ? (row?.[name] ?? null) : (row ?? null);
    },
  };
}
const DMF_DB = {
  prepare,
  batch: (statements) =>
    call(
      statements.map((s) => s.statement),
      true
    ),
};
globalThis[Symbol.for("__cloudflare-context__")] = {
  env: { DMF_DB },
  ctx: { waitUntil() {} },
  cf: {},
};
