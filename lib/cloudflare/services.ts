import { getCloudflareContext } from "@opennextjs/cloudflare";

// Read bindings per request. Never keep Worker resources on the module singleton.
export function workerBindings() {
  try {
    return getCloudflareContext().env;
  } catch {
    // No request context in next build, standalone Node or unit tests.
    return undefined;
  }
}

export function workersAIEnabled() {
  return process.env.DMF_AI_PROVIDER === "workers-ai" || process.env.APP_ENV === "production";
}
