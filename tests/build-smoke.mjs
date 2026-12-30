// Runs a production build against a local fixture backend. Never uses production credentials.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const p1Backend = process.argv.includes("--p1-backend");
const intakeOnly = process.argv.includes("--intake-only");
const webpackBuild = process.argv.includes("--webpack");
const sentinel = "DMF_PRIVATE_SENTINEL";
const candidate = {
  id: "12345678-1111-4111-8111-111111111111",
  category: "skilled",
  profession: "Elektriker",
  experience_years: 3,
  german_level: "B1",
  visa_status: true,
  is_featured: true,
  publication_status: "published",
  publication_valid_until: "2999-12-31",
  publication_consent_note: "Local fixture consent only",
  publication_reviewed_at: "2026-09-29T00:00:00Z",
  updated_at: "2026-09-29T00:00:00Z",
  created_at: "2026-09-01T00:00:00Z",
  avatar_url: null,
  video_url: null,
  full_name: sentinel,
  email: sentinel,
  phone: sentinel,
  date_of_birth: sentinel,
  notes: sentinel,
  unexpected_secret: sentinel,
};
const blogPost = {
  id: "23456789-1111-4111-8111-111111111111",
  slug: "fixture-current",
  title: "Fixture editorial article",
  status: "published",
  content: "<p>Fixture article body</p>",
  excerpt: "Fixture excerpt",
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-29T00:00:00Z",
  published_at: "2026-09-01T00:00:00Z",
};
let blogPublished = true;
let candidateMode = "allow";
let candidateGate = null;
let candidateQueries = 0;
const candidateRequests = [];
const candidateHangs = [];
const heroFixture = "/streaming-hero-fixture.webp";
const receipts = new Map();
const inbox = new Map();
// Controllable backend faults exercise the real HTTP/API boundary, not a live database.
let rateMode = "allow";
let writeMode = "allow";
const heldWrites = [];
const historyRows = new Map();
const rpcCalls = new Map();

const fixtureAdmin = {
  id: "00000000-0000-4000-8000-000000000001",
  aud: "authenticated",
  role: "authenticated",
  email: "admin@example.invalid",
  app_metadata: { role: "admin" },
  user_metadata: {},
  created_at: "2026-09-01T00:00:00Z",
  is_anonymous: false,
};
const fixtureKey = crypto.randomUUID();
const db = new DatabaseSync(":memory:");
db.exec(readFileSync("migrations/d1/0001_initial_schema.sql", "utf8"));
db.prepare("INSERT INTO site_assets(key,value,asset_type) VALUES ('home_hero_bg',?,'image')").run(
  heroFixture
);
const adminToken = randomBytes(32).toString("hex");
db.prepare(
  "INSERT INTO users(id,email,role,account_type,email_confirmed_at) VALUES (?,?,'admin','admin',?)"
).run(fixtureAdmin.id, fixtureAdmin.email, fixtureAdmin.created_at);
db.prepare("INSERT INTO auth_sessions(id,user_id,token_hash,expires_at) VALUES (?,?,?,?)").run(
  crypto.randomUUID(),
  fixtureAdmin.id,
  createHash("sha256").update(adminToken).digest("hex"),
  "2999-12-31"
);
db.prepare(
  "INSERT INTO posts(" +
    Object.keys(blogPost).join(",") +
    ") VALUES (" +
    Object.keys(blogPost)
      .map(() => "?")
      .join(",") +
    ")"
).run(...Object.values(blogPost));
db.prepare("INSERT INTO post_slug_redirects(slug,post_id) VALUES ('fixture-old',?)").run(
  blogPost.id
);
const syncCandidates = () => {
  db.exec("DELETE FROM candidates");
  if (candidate.publication_status === "published" && !candidate.publication_valid_until) return;
  const fields = { ...candidate, publication_reviewed_by: fixtureAdmin.id };
  delete fields.unexpected_secret;
  db.prepare(
    "INSERT INTO candidates(" +
      Object.keys(fields).join(",") +
      ") VALUES (" +
      Object.keys(fields)
        .map(() => "?")
        .join(",") +
      ")"
  ).run(...Object.values(fields).map((v) => (typeof v === "boolean" ? Number(v) : v)));
};
syncCandidates();
function syncResults() {
  for (const row of db.prepare("SELECT * FROM intake_submissions").all()) {
    const table = row.kind === "lead" ? "leads" : "inquiries";
    const source = row.kind === "lead" ? "lead" : "inquiry";
    receipts.set(row.id, {
      p_kind: row.kind,
      p_payload: JSON.parse(row.payload),
      recordId: row.record_id,
    });
    inbox.set(
      source + ":" + row.id,
      db.prepare("SELECT * FROM " + table + " WHERE id=?").get(row.record_id)
    );
  }
  for (const row of db.prepare("SELECT * FROM chat_sessions").all())
    historyRows.set(row.session_id, {
      p_messages: JSON.parse(row.messages),
      p_owner_token: row.owner_token_hash,
    });
}
const fixture = createServer(async (request, response) => {
  if (
    request.method !== "POST" ||
    request.url !== "/query" ||
    request.headers.authorization !== "Bearer " + fixtureKey
  ) {
    response.writeHead(403).end();
    return;
  }
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { statements, batch } = JSON.parse(Buffer.concat(chunks).toString());
    const { sql, params } = statements[0];
    const ok = (obj) =>
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(obj));
    if (/INSERT INTO intake_rate_limits/i.test(sql)) {
      if (rateMode === "network") return response.destroy();
      if (rateMode === "hang") return;
      if (rateMode === "unavailable") return response.writeHead(503).end();
      if (rateMode === "deny")
        return ok({
          success: true,
          results: [
            { count: 999, expires_at: new Date(Date.parse(params[2]) + 25000).toISOString() },
          ],
        });
      db.exec("DELETE FROM intake_rate_limits");
    }
    // Simulate a disconnect persisting through the immediate read-back.
    if (
      writeMode === "commit-network" &&
      /FROM intake_submissions WHERE id/.test(sql) &&
      receipts.has(params[0])
    )
      return response.destroy();
    const write = /INSERT INTO (intake_submissions|chat_sessions)/i.test(sql);
    if (write) {
      if (writeMode === "network") return response.destroy();
      if (writeMode === "error" || JSON.stringify(params).includes("failure@example.invalid"))
        return response.writeHead(503).end();
      if (writeMode === "hold") {
        heldWrites.push({ response });
        return;
      }
    }
    if (/FROM candidates WHERE publication_status/.test(sql)) {
      candidateQueries++;
      candidateRequests.push({ sql, params });
      if (candidateGate) await candidateGate;
      if (candidateMode === "hang") {
        candidateHangs.push(response);
        return;
      }
      if (candidateMode === "fail") return response.writeHead(503).end();
      syncCandidates();
    }
    if (/FROM (posts|post_slug_redirects)/i.test(sql))
      db.prepare("UPDATE posts SET status=? WHERE id=?").run(
        blogPublished ? "published" : "draft",
        blogPost.id
      );
    if (/FROM notification_deliveries|UPDATE notification_deliveries/i.test(sql))
      rpcCalls.set("notification", true);
    if (batch) db.exec("BEGIN IMMEDIATE");
    let results;
    try {
      results = statements.map(({ sql, params }) => {
        const s = db.prepare(sql);
        if (s.columns().length) return { success: true, results: s.all(...params), meta: {} };
        const { changes } = s.run(...params);
        return { success: true, results: [], meta: { changes } };
      });
      if (batch) db.exec("COMMIT");
    } catch (err) {
      if (batch) db.exec("ROLLBACK");
      throw err;
    }
    if (write) syncResults();
    if (write && writeMode === "commit-network") return response.destroy();
    ok(batch ? results : results[0]);
  } catch (error) {
    console.error("SQLite fixture", error.message);
    response.writeHead(500).end();
  }
});
fixture.listen(0, "127.0.0.1");
await once(fixture, "listening");
const fixturePort = fixture.address().port;
const appPort = Number(process.env.SMOKE_PORT || 4198);
const env = {
  ...process.env,
  APP_ENV: "preview",
  DMF_FIXTURE_PORT: String(fixturePort),
  DMF_FIXTURE_KEY: fixtureKey,
  DMF_AI_PROVIDER: "legacy",
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
  TURNSTILE_SECRET: "",
  NEXT_TELEMETRY_DISABLED: "1",
  VERCEL_ENV: "preview",
  INTAKE_TEST_BACKEND: "true",
  NOTIFICATION_DELIVERY: "disabled",
  XAI_API_KEY: "",
  GEMINI_API_KEY: "",
  OPENROUTER_API_KEY: "",
  GOOGLE_GENERATIVE_AI_API_KEY: "",

  SMTP_HOST: "",
  SMTP_PORT: "",
  OPENAI_API_KEY: "",
  ANTHROPIC_API_KEY: "",
  SMTP_USER: "",
  SMTP_PASSWORD: "",
  CONTACT_EMAIL: "",
  TELEGRAM_BOT_TOKEN: "",
  TELEGRAM_CHAT_ID: "",
  NEXT_PUBLIC_GA_ID: "",
  SENTRY_DSN: "",
  SENTRY_AUTH_TOKEN: "",
};
let app;
try {
  if (!intakeOnly && !process.argv.includes("--reuse-build")) {
    const build = spawn(
      process.execPath,
      ["node_modules/next/dist/bin/next", "build", ...(webpackBuild ? ["--webpack"] : [])],
      {
        env,
        stdio: "inherit",
      }
    );
    const [code] = await once(build, "exit");
    assert.equal(code, 0, "production build failed");
  }
  app = spawn(
    process.execPath,
    [
      "--import",
      "./tests/helpers/d1-smoke-context.mjs",
      "node_modules/next/dist/bin/next",
      intakeOnly ? "dev" : "start",
      ...(intakeOnly ? ["--webpack"] : []),
      "--hostname",
      "127.0.0.1",
      "--port",
      String(appPort),
    ],
    { env, stdio: "inherit" }
  );
  const base = `http://127.0.0.1:${appPort}`;
  for (let attempt = 0; attempt < 50; attempt++) {
    if (
      await fetch(base).then(
        async (response) => {
          // Drain the warmup stream before installing the candidate gate.
          await response.text();
          return true;
        },
        () => false
      )
    )
      break;
    await delay(200);
  }
  if (!intakeOnly && !p1Backend) {
    const browserHeaders = {
      "User-Agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
    };
    // Strip complete AND partially received scripts: Flight strings must never
    // satisfy an assertion about actual server-rendered elements.
    const markup = (html) =>
      html.replace(/<script\b[^>]*>[\s\S]*?(?:<\/script>|$)/gi, "").replace(/<!--[\s\S]*?-->/g, "");
    const waitFor = async (predicate, label, timeoutMs = 15000) => {
      const deadline = Date.now() + timeoutMs;
      while (!predicate()) {
        assert.ok(Date.now() < deadline, label);
        await delay(20);
      }
    };
    const originalCandidate = { ...candidate };
    const code = "87654321";
    const freshProfession = "Fresh streaming fixture profession";
    const hasHero = (html) => {
      const hero = markup(html).match(/<section\b[^>]*id="home"[\s\S]*?<\/section>/)?.[0] ?? "";
      return (
        /<h1\b[^>]*>[^<]+<\/h1>/.test(hero) &&
        /<a\b[^>]*href="#contact"/.test(hero) &&
        /<img\b[^>]*>/.test(hero) &&
        hero.includes("streaming-hero-fixture")
      );
    };
    Object.assign(candidate, {
      id: `${code}-1111-4111-8111-111111111111`,
      profession: freshProfession,
    });
    const assertBothRegions = (html, expectedCode = code, expectedProfession = freshProfession) => {
      const ssr = markup(html);
      assert.match(ssr, new RegExp(`<h3[^>]*>DMF-${expectedCode}</h3>`), "desktop SSR profile");
      // Streaming HTML retains the fallback followed by the resolved section;
      // React swaps them in the browser. Assert the resolved SSR region, not
      // the first matching placeholder, while still excluding Flight scripts.
      const lower =
        [...ssr.matchAll(/<section\b[^>]*id="talent-showcase"[\s\S]*?<\/section>/g)]
          .map(([section]) => section)
          .find((section) => section.includes(expectedProfession)) ?? "";
      assert.match(lower, new RegExp(`#${expectedCode}</p>`), "lower SSR profile");
      assert.ok(lower.includes(expectedProfession), "lower SSR fresh profession");
      assert.equal(
        ssr.split(expectedProfession).length - 1,
        2,
        "same fresh profile in both SSR regions"
      );
      assert.ok(!html.includes(sentinel), "streamed HTML/Flight leaked private fields");
      assert.ok(!html.includes(originalCandidate.id), "previous profile reused");
    };
    let releaseCandidates;
    candidateGate = new Promise((resolve) => {
      releaseCandidates = resolve;
    });
    const before = candidateQueries;
    let streamed = "";
    let finished = false;
    // Start reading immediately; a buffered response must fail while the gate is held.
    const reading = (async () => {
      const response = await fetch(base, {
        headers: browserHeaders,
        signal: AbortSignal.timeout(20000),
      });
      assert.equal(response.status, 200);
      const decoder = new TextDecoder();
      for await (const chunk of response.body) streamed += decoder.decode(chunk, { stream: true });
      streamed += decoder.decode();
      finished = true;
    })().then(
      () => null,
      (error) => error
    );
    try {
      await waitFor(() => candidateQueries > before, "candidate query never reached held backend");
      await waitFor(
        () => hasHero(streamed),
        "actual SSR hero image/heading/CTA did not stream before candidate release"
      );
      assert.equal(finished, false, "response finished while candidate response held");
      assert.ok(
        !streamed.includes(code) && !streamed.includes(freshProfession),
        "profile arrived before release"
      );
      assert.equal(candidateQueries - before, 1, "both regions must share one query");
    } finally {
      candidateGate = null;
      releaseCandidates();
    }
    const readError = await reading;
    if (readError) throw readError;
    assertBothRegions(streamed);
    assert.equal(candidateQueries - before, 1);
    const { sql, params } = candidateRequests.at(-1);
    assert.match(sql, /is_featured = 1/);
    assert.match(sql, /LIMIT [?]/);
    assert.match(sql, /publication_status = 'published'/);
    assert.match(sql, /publication_valid_until >= [?]/);
    assert.deepEqual(params, [new Date().toISOString().slice(0, 10), 20]);
    const requestHome = async () => {
      const count = candidateQueries;
      const response = await fetch(base, {
        headers: browserHeaders,
        signal: AbortSignal.timeout(20000),
      });
      assert.equal(response.status, 200);
      const html = await response.text();
      assert.equal(
        candidateQueries - count,
        1,
        "every request must issue one fresh candidate query"
      );
      assert.ok(!html.includes(sentinel), "private fields leaked");
      return html;
    };
    for (const [label, change] of [
      ["withdrawn", { publication_status: "draft" }],
      ["expired", { publication_status: "published", publication_valid_until: "2000-01-01" }],
      ["nonfeatured", { publication_valid_until: "2999-12-31", is_featured: false }],
      ["null expiry", { is_featured: true, publication_valid_until: null }],
    ]) {
      Object.assign(candidate, change);
      const html = await requestHome();
      assert.ok(
        !html.includes(code) && !html.includes(freshProfession),
        `${label}: stale profile in HTML/Flight`
      );
    }
    // An inclusive UTC date must still publish, then an outage must not reuse it.
    candidate.publication_valid_until = new Date().toISOString().slice(0, 10);
    assertBothRegions(await requestHome());
    candidateMode = "fail";
    const failed = await requestHome();
    const assertUnavailable = (html) => {
      assert.ok(
        !html.includes(code) &&
          !html.includes(freshProfession) &&
          !html.includes(originalCandidate.id),
        "failure reused a previous profile"
      );
      assert.ok(!html.includes(sentinel), "failure leaked private fields");
      assert.equal(
        markup(html).split("Fehler beim Laden der Kandidaten").length - 1,
        2,
        "both regions show unavailable state"
      );
    };
    assertUnavailable(failed);

    candidateMode = "hang";
    const hangCount = candidateHangs.length;
    const hangStartedAt = performance.now();
    let hangingHtml = "";
    let hangFinished = false;
    const hangingRead = (async () => {
      const response = await fetch(base, {
        headers: browserHeaders,
        signal: AbortSignal.timeout(7500),
      });
      assert.equal(response.status, 200);
      const decoder = new TextDecoder();
      for await (const chunk of response.body)
        hangingHtml += decoder.decode(chunk, { stream: true });
      hangingHtml += decoder.decode();
      hangFinished = true;
    })().then(
      () => null,
      (error) => error
    );
    await waitFor(
      () => candidateHangs.length > hangCount && hasHero(hangingHtml),
      "SSR hero did not stream while candidate request hung",
      7500
    );
    assert.equal(hangFinished, false, "hung candidates must still be pending when hero streams");
    const hangError = await hangingRead;
    if (hangError) throw hangError;
    assert.ok(performance.now() - hangStartedAt < 7500, "homepage exceeded deadline allowance");
    assertUnavailable(hangingHtml);
    // D1 has no network abort handle. The route must still meet its deadline.
    for (const res of candidateHangs.slice(hangCount)) res.writeHead(503).end();
    candidateMode = "allow";
    const recoveredCode = "76543210";
    const recoveredProfession = "Fresh recovered fixture profession";
    Object.assign(candidate, {
      id: `${recoveredCode}-1111-4111-8111-111111111111`,
      profession: recoveredProfession,
    });
    const recovered = await requestHome();
    assertBothRegions(recovered, recoveredCode, recoveredProfession);
    assert.ok(
      !recovered.includes(code) && !recovered.includes(freshProfession),
      "recovery reused the pre-failure profile"
    );
    Object.assign(candidate, originalCandidate);
    process.stdout.write(
      "PASS homepage streaming: SSR hero before candidate release/deadline, one shared query, fresh withdrawal/expiry/featured/error states, hung SDK request aborted within budget and fresh recovery\n"
    );
  }
  if (!intakeOnly && !p1Backend) {
    for (const path of ["/", "/fuer-arbeitgeber/kandidaten"]) {
      const response = await fetch(`${base}${path}`);
      assert.equal(response.status, 200);
      const html = await response.text();
      assert.ok(html.includes(candidate.profession), `${path}: fixture was not rendered`);
      assert.ok(!html.includes(sentinel), `${path}: private data leaked in HTML/RSC`);
      assert.ok(!html.includes("example@example.com"), `${path}: mock profile fallback rendered`);
      process.stdout.write(
        `PASS ${path}: published fixture rendered; HTML/RSC has no private fields\n`
      );
    }

    const publicPaths = [
      "/",
      "/services/azubi",
      "/services/skilled-workers",
      "/services/seasonal",
      "/ueber-uns/ausbildung",
      "/ueber-uns/studium",
      "/ueber-uns/skilled-workers",
      "/fuer-arbeitgeber/kandidaten",
      "/fuer-arbeitgeber/personalbedarf",
      "/fuer-arbeitgeber/roi-rechner",
      "/fuer-arbeitgeber/zeitplan",
      "/roi-rechner",
      "/referenzen",
      "/blog",
      "/impressum",
      "/datenschutz",
      "/blog/fixture-current",
    ];
    for (const path of publicPaths) {
      const response = await fetch(`${base}${path}`, { headers: { "User-Agent": "Googlebot" } });
      assert.equal(response.status, 200, path);
      const html = await response.text();
      const canonical = [...html.matchAll(/<link rel="canonical" href="([^"]+)"/g)].map(
        (m) => new URL(m[1]).href
      );
      assert.deepEqual(canonical, [`https://www.dmf-talents.de${path}`], `${path}: canonical`);
      const title = html.match(/<title>(.*?)<\/title>/)?.[1] ?? "";
      assert.equal(
        (title.match(/DMF Talents/g) ?? []).length,
        1,
        `${path}: duplicated/missing brand: ${title}`
      );
      assert.equal(
        new URL(html.match(/property="og:url" content="([^"]+)"/)?.[1]).href,
        `https://www.dmf-talents.de${path}`,
        `${path}: OG URL`
      );
      // Restoring owner-authored layout/copy supersedes M2 editorial exclusions.
      // Privacy boundaries and the ban on fictional candidate/video fallbacks remain.
      for (const sample of ["dQw4w9WgXcQ", "DMF-2401"])
        assert.ok(!html.includes(sample), `${path}: unverified content ${sample}`);
      if (path === "/blog/fixture-current") {
        const schemas = [
          ...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g),
        ].flatMap((match) => JSON.parse(match[1]));
        const article = schemas.find((schema) => schema["@type"] === "BlogPosting");
        assert.equal(article?.headline, blogPost.title, "server-rendered article schema");
        assert.equal(article?.url, canonical[0]);
        assert.equal(article?.datePublished, "2026-09-01T00:00:00.000Z");
        assert.ok(!article?.image, "no invented cover image in article schema");
        const breadcrumbs = schemas.find((schema) => schema["@type"] === "BreadcrumbList");
        assert.equal(breadcrumbs?.itemListElement.at(-1)?.item, canonical[0]);
        assert.ok(html.includes('<time dateTime="2026-09-01T00:00:00Z"'), "semantic visible date");
        assert.ok(
          html.includes('name="twitter:image" content="https://www.dmf-talents.de/opengraph-image"')
        );
      }
    }
    const robotText = await (await fetch(`${base}/robots.txt`)).text();
    assert.ok(robotText.includes("https://www.dmf-talents.de/sitemap.xml"));
    assert.ok(!robotText.includes("/_next/"));
    const loginHtml = await (await fetch(`${base}/login`)).text();
    assert.ok(loginHtml.includes('name="robots" content="noindex, nofollow"'));
    const sitemap = await (await fetch(`${base}/sitemap.xml`)).text();
    assert.ok(sitemap.includes("https://www.dmf-talents.de/fuer-arbeitgeber/kandidaten"));
    assert.ok(
      sitemap.includes("/blog/fixture-current") &&
        !sitemap.includes("/admin") &&
        !sitemap.includes("/login")
    );
    const oldPost = await fetch(`${base}/blog/fixture-old`, { redirect: "manual" });
    assert.equal(oldPost.status, 308);
    assert.ok(oldPost.headers.get("location").endsWith("/blog/fixture-current"));
    blogPublished = false;
    assert.equal((await fetch(`${base}/blog/fixture-old`, { redirect: "manual" })).status, 404);
    assert.equal((await fetch(`${base}/blog/fixture-current`)).status, 404);
    assert.ok(
      !(await (await fetch(`${base}/sitemap.xml`)).text()).includes("/blog/fixture-current")
    );
    process.stdout.write(
      "PASS M2/M3: 17 canonical/OG/title pages, no sample profiles/videos, robots/login, sitemap, 308 alias and unpublished 404s\n"
    );

    // GEO & Agent-Readiness HTTP verification (Markdown negotiation, Agent 404, Trust Anchors, JSON-LD)
    const homeMdRes = await fetch(`${base}/`, { headers: { Accept: "text/markdown" } });
    assert.equal(homeMdRes.status, 200);
    assert.ok(homeMdRes.headers.get("content-type")?.includes("text/markdown"));
    assert.ok(homeMdRes.headers.get("vary")?.toLowerCase().includes("accept"));
    const homeMdBody = await homeMdRes.text();
    assert.ok(homeMdBody.includes("# DMF Talents"));
    assert.ok(homeMdBody.includes("## When to use DMF Talents"));

    const probe404Res = await fetch(`${base}/__ora-404-probe-smoke`, {
      headers: { Accept: "text/markdown" },
    });
    assert.equal(probe404Res.status, 404);
    assert.ok(probe404Res.headers.get("content-type")?.includes("text/markdown"));
    assert.ok(probe404Res.headers.get("vary")?.toLowerCase().includes("accept"));
    const probe404Body = await probe404Res.text();
    assert.ok(probe404Body.includes("https://www.dmf-talents.de/llms.txt"));

    for (const trustPath of ["/privacy", "/about", "/contact"]) {
      const trustRes = await fetch(`${base}${trustPath}`);
      assert.equal(trustRes.status, 200, `${trustPath}: trust anchor must resolve 200`);
      const trustHtml = await trustRes.text();
      assert.ok(trustHtml.length > 500, `${trustPath}: trust anchor must have >500 chars`);
    }

    const homeHtmlRes = await fetch(`${base}/`, { headers: { Accept: "text/html" } });
    assert.equal(homeHtmlRes.status, 200);
    assert.ok(homeHtmlRes.headers.get("vary")?.toLowerCase().includes("accept"));
    const homeHtml = await homeHtmlRes.text();
    assert.ok(homeHtml.includes("PostalAddress"), "Organization PostalAddress JSON-LD");
    assert.ok(homeHtml.includes("ContactPoint"), "Organization ContactPoint JSON-LD");
    assert.ok(homeHtml.includes('"@type":"FAQPage"'), "Homepage FAQPage JSON-LD");
    process.stdout.write(
      "PASS GEO & Agent-Readiness: Markdown negotiation, Vary: Accept, Agent-friendly 404, /privacy+/about+/contact trust anchors, and Organization/FAQPage JSON-LD\n"
    );
  }
  for (const path of ["/api/chat/history", "/api/leads"]) {
    const response = await fetch(`${base}${path}`);
    assert.equal(response.status, 401, `${path}: anonymous read must fail`);
    assert.ok(response.headers.get("cache-control").includes("no-store"));
    process.stdout.write(`PASS ${path}: anonymous request denied, no-store\n`);
  }
  const contact = {
    name: "Fixture Company",
    email: "fixture@example.invalid",
    message: "Synthetic smoke test request",
    privacy: true,
  };
  const post = (path, body, key = crypto.randomUUID()) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify(body),
    });
  // Public chat is a built-in scripted FAQ, independent of provider readiness.
  const chatHealth = await fetch(`${base}/api/chat`);
  assert.equal(chatHealth.headers.get("cache-control"), "no-store");
  assert.equal(chatHealth.status, 200);
  const health = await chatHealth.json();
  assert.equal(health.mode, "guided");
  assert.equal(health.status, "ready");
  assert.equal(health.aiEnabled, false);
  assert.ok(!("providers" in health));
  for (const [language, message, expected] of [
    ["de", "Ausbildung Kosten", "**Kosten:**"],
    ["en", "nursing visa", "**Visa and recognition:**"],
    ["vn", "giay to lao dong thoi vu", "**Hồ sơ:**"],
    ["en", "xyzzy", "I have no prepared answer"],
  ]) {
    const response = await post("/api/chat", {
      language,
      message,
      mode: "ai",
      bypassRateLimit: true,
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.deepEqual(body.usage, { inputTokens: 0, outputTokens: 0 });
    assert.equal(body.mode, "guided");
    assert.equal(body.provider, "guided_engine");
    assert.ok(body.message.startsWith(expected));
    assert.ok(body.message.includes("mailto:contact@dmf-talents.de"));
    assert.ok(body.requestId && Number.isFinite(body.durationMs));
  }
  assert.equal((await post("/api/chat", { message: "" })).status, 400);
  assert.equal((await fetch(`${base}/api/chat?diagnostics=1`)).status, 401);
  process.stdout.write(
    "PASS public chat: guided FAQ, mixed intents, vn alias, unknown handoff, guarded diagnostics\n"
  );
  const key = crypto.randomUUID();
  const appointmentPage = await fetch(`${base}/termin`);
  assert.equal(appointmentPage.status, 200);
  const appointmentHtml = await appointmentPage.text();
  assert.match(appointmentHtml, /Terminanfrage senden/);
  assert.match(appointmentHtml, /href="tel:\+491749015811"/);
  assert.doesNotMatch(appointmentHtml, /calendly\.com|googletagmanager\.com/);
  assert.equal((await post("/api/contact", contact, key)).status, 200);
  const duplicate = await post("/api/contact", contact, key);
  assert.equal((await duplicate.json()).duplicate, true);
  assert.equal(receipts.size, 1, "retry duplicated a receipt");
  const failure = await post("/api/contact", { ...contact, email: "failure@example.invalid" });
  assert.equal(failure.status, 503);
  assert.equal((await failure.json()).success, false);
  assert.equal((await post("/api/contact", { ...contact, privacy: false })).status, 400);
  assert.equal((await post("/api/inquiry", { ...contact, candidateId: candidate.id })).status, 200);
  const leadKey = crypto.randomUUID();
  const lead = {
    email: "chat-lead@example.invalid",
    company: "Fixture Chat Lead",
    interest: "Synthetic guided chat callback request",
    sessionId: "fixture-smoke-chat",
  };
  const leadReceipt = await post("/api/leads", lead, leadKey);
  assert.equal(leadReceipt.status, 200);
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(await leadReceipt.json()).filter(([field]) =>
        ["success", "saved", "accepted", "requestId"].includes(field)
      )
    ),
    { success: true, saved: true, accepted: true, requestId: leadKey }
  );
  assert.equal((await (await post("/api/leads", lead, leadKey)).json()).duplicate, true);
  assert.equal(receipts.size, 3);
  const chat = await post("/api/chat/history", { sessionId: "fixture-smoke-chat", messages: [] });
  assert.equal(chat.status, 200);
  assert.ok(chat.headers.get("set-cookie").includes("HttpOnly"));
  assert.equal((await post("/api/telegram", { message: "must never dispatch" })).status, 410);
  process.stdout.write(
    "PASS intake: persisted contact/profile/lead, duplicate safe, database failure rejected, owned chat cookie; legacy sender disabled\n"
  );
  const hiring = {
    ...contact,
    company: "Fixture Hiring Works",
    service: "azubi",
    headcount: 3,
    location: "Hamburg",
    timing: "2027",
    sourcePath: "/services/azubi",
    campaign: { source: "fixture" },
  };
  const hiringKey = crypto.randomUUID();
  assert.equal((await post("/api/hiring", hiring, hiringKey)).status, 200);
  assert.equal((await (await post("/api/hiring", hiring, hiringKey)).json()).duplicate, true);
  assert.equal((await post("/api/hiring", { ...hiring, privacy: false })).status, 400);
  const profileKey = crypto.randomUUID();
  assert.equal(
    (await post("/api/hiring", { ...hiring, candidateId: candidate.id }, profileKey)).status,
    200
  );
  assert.equal(receipts.get(profileKey).p_kind, "profile");
  assert.equal(receipts.get(profileKey).p_payload.candidateId, candidate.id);
  assert.equal(inbox.get(`inquiry:${hiringKey}`).headcount, 3);
  assert.equal(receipts.size, 5);
  // These responses are what the forms use to decide whether to show a saved state.
  // Faults must never produce a saved receipt or an admin row.
  for (const [path, payload, invalid] of [
    ["/api/contact", contact, { ...contact, privacy: false }],
    ["/api/hiring", hiring, { ...hiring, privacy: false }],
    ["/api/leads", lead, { ...lead, email: "not-an-email" }],
  ]) {
    const before = receipts.size;
    const beforeInbox = inbox.size;
    for (const [input, expected, mode] of [
      [invalid, 400, "allow"],
      [{ ...payload, email: "failure@example.invalid" }, 503, "allow"],
      [payload, 429, "deny"],
      [payload, 503, "unavailable"],
    ]) {
      rateMode = mode;
      const rejected = await post(path, input);
      assert.equal(rejected.status, expected, `${path}: ${mode}`);
      assert.equal(rejected.headers.get("cache-control"), "no-store");
      if (expected === 429) assert.equal(rejected.headers.get("retry-after"), "25");
      const rejection = await rejected.json();
      assert.equal(rejection.success, false);
      assert.notEqual(rejection.saved, true);
      assert.notEqual(rejection.accepted, true);
      assert.equal(receipts.size, before, `${path}: failure persisted a receipt`);
      assert.equal(inbox.size, beforeInbox, `${path}: failure appeared in admin inbox`);
    }
    rateMode = "allow";
  }
  if (!p1Backend) {
    const headers = { Cookie: "dmf_session=" + adminToken };
    // Each public path must produce an authenticated admin receipt with the same reference.
    for (const [source, reference, expected] of [
      ["inquiry", key, contact.email],
      ["inquiry", hiringKey, hiring.company],
      ["lead", leadKey, lead.email],
    ]) {
      const receipt = await fetch(
        `${base}/admin/requests/${source}/${receipts.get(reference).recordId}`,
        { headers }
      );
      assert.equal(receipt.status, 200);
      const receiptHtml = await receipt.text();
      assert.ok(
        receiptHtml.includes(expected),
        `${source}: submitted data missing in admin receipt`
      );
      assert.ok(
        receiptHtml.includes(receipts.get(reference).recordId),
        `${source}: receipt reference missing`
      );
    }
    process.stdout.write(
      "PASS fixture intake HTTP -> persistence -> authenticated admin: contact/hiring/chat lead; retries, validation, limiter denial/outage and database failure never claim saved\n"
    );
    const adminInbox = await fetch(`${base}/admin/requests?kind=hiring`, { headers });
    assert.equal(adminInbox.status, 200);
    assert.ok((await adminInbox.text()).includes("Fixture Hiring Works"));
    const detail = await fetch(
      `${base}/admin/requests/inquiry/${receipts.get(hiringKey).recordId}`,
      { headers }
    );
    assert.equal(detail.status, 200);
    const detailHtml = await detail.text();
    for (const value of [
      "Hamburg",
      "2027",
      "Bearbeitung speichern",
      "admin@example.invalid",
      "1-Click Bewerbungsmappe Generator",
    ])
      assert.ok(detailHtml.includes(value), value);
    const adminCandidates = await fetch(`${base}/admin/candidates`, { headers });
    assert.equal(adminCandidates.status, 200);
    const adminCandidatesHtml = await adminCandidates.text();
    assert.ok(adminCandidatesHtml.includes("Bewerber-Portal"));
    assert.ok(adminCandidatesHtml.includes("Cổng Học Viên"));
    const legacyLeads = await fetch(`${base}/admin/leads`, { headers, redirect: "manual" });
    // Admin has a loading boundary; a navigation redirect may use the framework stream.
    assert.ok([200, 307].includes(legacyLeads.status));
    process.stdout.write(
      "PASS M3: employer and profile hiring intake, consent validation, retry, source/campaign, signed-in unified inbox and request detail\n"
    );
    const redirect = await fetch(`${base}/admin`, { redirect: "manual" });
    assert.equal(redirect.status, 307);
    assert.ok(redirect.headers.get("location").endsWith("/login"));
    process.stdout.write("PASS /admin: anonymous user redirected to login\n");

    // Student & Candidate Portal (/portal): auth guard, header overrides, CSP media-src, and chrome isolation
    const homeHeadersRes = await fetch(`${base}/`);
    assert.ok(
      homeHeadersRes.headers.get("permissions-policy")?.includes("camera=(), microphone=()"),
      "public home must keep camera/microphone disabled"
    );
    const portalAnon = await fetch(`${base}/portal`, { redirect: "manual" });
    assert.equal(portalAnon.status, 307);
    assert.ok(portalAnon.headers.get("location")?.endsWith("/portal/login"));
    assert.ok(portalAnon.headers.get("x-robots-tag")?.includes("noindex"));
    for (const portalPublicPath of ["/portal/login", "/portal/register"]) {
      const res = await fetch(`${base}${portalPublicPath}`);
      assert.equal(res.status, 200);
      assert.ok(res.headers.get("x-robots-tag")?.includes("noindex"));
      assert.ok(
        res.headers.get("permissions-policy")?.includes("camera=(self), microphone=(self)"),
        `${portalPublicPath} must unlock self camera/microphone for WebRTC teleprompter`
      );
      assert.ok(
        res.headers
          .get("content-security-policy")
          ?.includes("media-src 'self' blob: https://media.dmf-talents.de"),
        `${portalPublicPath} CSP must permit blob: and R2 media playback`
      );
      const html = await res.text();
      assert.ok(!html.includes("<footer"), `${portalPublicPath} must hide public B2B footer`);
    }
    const portalAuthed = await fetch(`${base}/portal`, { headers });
    assert.equal(portalAuthed.status, 200);
    assert.ok(
      portalAuthed.headers.get("permissions-policy")?.includes("camera=(self), microphone=(self)")
    );
    const portalAuthedHtml = await portalAuthed.text();
    assert.ok(
      portalAuthedHtml.includes("DMF Student &amp; Candidate Portal") ||
        portalAuthedHtml.includes("DMF Talent Portal") ||
        portalAuthedHtml.includes("Lebenslauf")
    );
    assert.ok(!portalAuthedHtml.includes("Không thể đồng bộ hồ sơ từ cơ sở dữ liệu"));
    process.stdout.write(
      "PASS /portal: anonymous redirect, noindex, scoped camera/mic Permissions-Policy, CSP media-src, chrome isolation, and authenticated workspace bootstrap\n"
    );
  }
  const appointmentKey = crypto.randomUUID();
  const booking = {
    ...contact,
    sourcePath: "/termin",
    message: "Terminanfrage für Umit Elezov: Montag 11 Uhr MEZ",
  };
  const submitBooking = () =>
    fetch(base + "/api/contact", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": appointmentKey,
        "X-DMF-Analytics": "1",
      },
      body: JSON.stringify(booking),
    });
  const saved = await submitBooking();
  assert.equal(saved.status, 200);
  assert.equal(saved.headers.get("X-DMF-Conversion"), "appointment");
  assert.equal(inbox.get("inquiry:" + appointmentKey).source_path, "/termin");
  assert.equal((await submitBooking()).headers.get("X-DMF-Conversion"), null);
  const jobs = db
    .prepare(
      "SELECT channel,status FROM notification_deliveries WHERE submission_id=? ORDER BY channel"
    )
    .all(appointmentKey);
  assert.deepEqual(
    jobs.map((r) => r.channel),
    ["auto_reply", "email", "telegram"]
  );
  assert.ok(jobs.every((r) => r.status === "pending"));
  assert.equal((await fetch(base + "/api/portal/storage")).status, 401);
  process.stdout.write("PASS D1 booking, durable queue, deduplication and private R2 denial\n");
  // The default CI smoke also gates the backend failure/timeout regressions.
  const { verifyP1Http } = await import("./p1-backend-http.mjs");
  await verifyP1Http({
    base,
    post,
    receipts,
    historyRows,
    rpcCalls,
    setRate: (mode) => {
      rateMode = mode;
    },
    setWrite: (mode) => {
      writeMode = mode;
    },
    heldWrites,
  });
  if (process.env.SMOKE_KEEP_SERVER === "1") {
    process.stdout.write(`LOCAL BROWSER FIXTURE READY ${base} (isolated D1 fixture)\n`);
    await new Promise((resolve) => {
      process.once("SIGTERM", resolve);
      process.once("SIGINT", resolve);
    });
  }
} finally {
  if (app && app.exitCode === null) {
    app.kill("SIGTERM");
    await once(app, "exit");
  }
  fixture.closeAllConnections();
  db.close();
  await new Promise((resolve) => fixture.close(resolve));
}
