import { workersAIEnabled, workerBindings } from "@/lib/cloudflare/services";
import { withDeadline } from "@/lib/requests/deadline";
import { ProviderError, type ProviderRequestOptions } from "./provider-runtime";
import { runWithOpenRouterFallback, type OpenRouterMessage } from "./openrouter";
import { runWithGrokModelFallback } from "./grok";

export type TextMessage = OpenRouterMessage;
type UseCase = "blog" | "general";

export const WORKERS_AI_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

export function textProvider(scope: UseCase = "general") {
  if (workersAIEnabled()) return "workers-ai";
  if (process.env.OPENROUTER_API_KEY?.trim()) return "openrouter";
  if (scope === "blog" && process.env.XAI_API_KEY?.trim()) return "grok";
  return null;
}

// Explicit provider selection. A failed Worker request must never forward a CV,
// chat or other customer data to a different provider.
export async function generateText(
  messages: TextMessage[],
  options: ProviderRequestOptions = {},
  scope: UseCase = "general"
) {
  const provider = textProvider(scope);
  if (provider === "openrouter")
    return runWithOpenRouterFallback(process.env.OPENROUTER_API_KEY!.trim(), messages, options);
  if (provider === "grok")
    return runWithGrokModelFallback(process.env.XAI_API_KEY!.trim(), messages, options);
  if (!provider) throw new ProviderError("model_unavailable");
  const ai = workerBindings()?.AI;
  if (!ai?.run) throw new ProviderError("unavailable");
  const controller = new AbortController();
  const cancel = () => controller.abort(options.signal?.reason);
  options.signal?.throwIfAborted();
  options.signal?.addEventListener("abort", cancel, { once: true });
  try {
    const result = await withDeadline<{
      response?: string;
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    }>(
      (signal) =>
        ai.run(
          WORKERS_AI_MODEL,
          {
            messages,
            max_tokens: options.maxTokens ?? 450,
            temperature: options.temperature ?? 0.3,
          },
          { signal }
        ),
      options.timeoutMs ?? 12000,
      controller
    );
    const text = result?.response ?? result?.choices?.[0]?.message?.content;
    if (typeof text !== "string" || !text.trim()) throw new ProviderError("invalid_response");
    return {
      text: text.trim(),
      modelName: WORKERS_AI_MODEL,
      usage: {
        inputTokens: result.usage?.prompt_tokens ?? 0,
        outputTokens: result.usage?.completion_tokens ?? 0,
      },
    };
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError(controller.signal.aborted ? "timeout" : "unavailable");
  } finally {
    options.signal?.removeEventListener("abort", cancel);
  }
}
