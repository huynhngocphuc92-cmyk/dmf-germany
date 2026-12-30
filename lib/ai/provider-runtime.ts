export type ProviderFailureCode =
  | "timeout"
  | "authentication"
  | "rate_limited"
  | "model_unavailable"
  | "invalid_response"
  | "unavailable";

export class ProviderError extends Error {
  constructor(
    public readonly code: ProviderFailureCode,
    public readonly status?: number
  ) {
    super(code);
    this.name = "ProviderError";
  }
}

export interface ProviderRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  maxTokens?: number;
  temperature?: number;
}

// Never include a provider's raw response: it can contain credentials or user input.
export function providerFailure(error: unknown): ProviderFailureCode {
  if (error instanceof ProviderError) return error.code;
  const value = error as { name?: string; status?: number };
  if (value?.name === "AbortError" || value?.name === "TimeoutError") return "timeout";
  if (value?.status === 401 || value?.status === 403) return "authentication";
  if (value?.status === 429) return "rate_limited";
  if (value?.status === 404) return "model_unavailable";
  return "unavailable";
}
