import { type EnvMap } from "./runtime";

/** Validate build-time environment hygiene before bundling browser code. */
export function validateBuildEnvironment(env: EnvMap) {
  const forbiddenPublicPrefixes = ["sb_secret_", "re_"];
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith("NEXT_PUBLIC_") || !value) continue;
    if (forbiddenPublicPrefixes.some((prefix) => value.startsWith(prefix))) {
      throw new Error(`A server secret must never be exposed via ${key}`);
    }
  }
}
