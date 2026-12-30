#!/usr/bin/env node
// Listing, filtering and submission all run on the authenticated production Worker.
const token = process.env.DMF_OPS_TOKEN?.trim();
const preview = process.argv.includes("--dry-run");
if (!token) {
  console.error(
    "Set DMF_OPS_TOKEN or use the IndexNow control at https://www.dmf-talents.de/admin/settings."
  );
  process.exitCode = 1;
} else {
  try {
    const response = await fetch("https://www.dmf-talents.de/api/ops/indexnow", {
      method: preview ? "GET" : "POST",
      redirect: "error",
      signal: AbortSignal.timeout(20000),
      headers: { Authorization: "Bearer " + token },
    });
    const result = await response.json();
    if (!response.ok || (preview ? result.status !== "ready" : !result.ok)) {
      throw new Error("Submission unavailable");
    }
    process.stdout.write(
      `${result.urlCount} public URLs ${preview ? "ready for submission" : "accepted by IndexNow"}.\n`
    );
  } catch {
    console.error("IndexNow request failed. Check Worker credentials and connectivity.");
    process.exitCode = 1;
  }
}
