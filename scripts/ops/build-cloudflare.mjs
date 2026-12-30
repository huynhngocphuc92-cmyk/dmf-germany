import { spawnSync } from "node:child_process";
import { unstable_readConfig as readConfig } from "wrangler";

// Next inlines public values at build time. Use the same configuration that
// Wrangler deploys so CI cannot silently point Turnstile or public media elsewhere.
const { vars } = readConfig({ config: "wrangler.jsonc" });
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: "1" };
for (const [key, value] of Object.entries(vars)) {
  if (key.startsWith("NEXT_PUBLIC_")) env[key] = String(value);
}
const build = spawnSync("opennextjs-cloudflare", ["build", ...process.argv.slice(2)], {
  env,
  stdio: "inherit",
});
if (build.error) throw build.error;
process.exitCode = build.status ?? 1;
