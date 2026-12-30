import { invalidateEdgeCachePaths as invalidatePaths } from "./edge-worker";
import { workerBindings } from "./services";

export function invalidateEdgeCachePaths(paths: string[]) {
  return invalidatePaths(paths, { versionId: workerBindings()?.CF_VERSION_METADATA?.id });
}
