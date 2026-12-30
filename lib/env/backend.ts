import { isPreviewDeploy, type EnvMap } from "./runtime";

// Preview deployments cannot write to the production D1 database without explicit opt-in.
export function previewBackendAllowed(env: EnvMap = process.env) {
  if (!isPreviewDeploy(env)) return true;
  return env.INTAKE_TEST_BACKEND === "true";
}
