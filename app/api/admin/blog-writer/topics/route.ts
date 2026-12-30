import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth/admin";
import { adminAuthorizationResponse } from "@/lib/auth/admin-http";
import { BlogLanguage, TopicSuggestion } from "@/app/admin/blog-writer/types";
import { buildTopicSuggestionsPrompt } from "@/lib/prompts/blog-writer";
import { generateText, type TextMessage } from "@/lib/ai/text";

export async function GET(request: NextRequest) {
  try {
    await requireAdmin();

    // Parse query params
    const { searchParams } = new URL(request.url);
    const language = (searchParams.get("language") || "de") as BlogLanguage;
    const category = searchParams.get("category") || undefined;

    // Build the prompt
    const systemPrompt = buildTopicSuggestionsPrompt(language, category);

    const messages: TextMessage[] = [{ role: "user", content: systemPrompt }];
    const result = await generateText(
      messages,
      {
        maxTokens: 900,
        temperature: 0.5,
        timeoutMs: 18000,
      },
      "blog"
    );
    const rawText = result.text;

    if (!rawText) {
      return NextResponse.json({ error: "No content generated" }, { status: 500 });
    }

    // Parse the JSON response
    let topics: TopicSuggestion[];
    try {
      // Clean up potential markdown code blocks
      let jsonText = rawText.trim();
      if (jsonText.startsWith("```json")) {
        jsonText = jsonText.slice(7);
      }
      if (jsonText.startsWith("```")) {
        jsonText = jsonText.slice(3);
      }
      if (jsonText.endsWith("```")) {
        jsonText = jsonText.slice(0, -3);
      }
      jsonText = jsonText.trim();

      const parsed = JSON.parse(jsonText);

      topics = parsed.map((item: TopicSuggestion, index: number) => ({
        id: `topic-${Date.now()}-${index}`,
        topic: item.topic,
        description: item.description,
        category: item.category,
        keywords: item.keywords || [],
      }));
    } catch {
      console.error("Failed to parse topics response:", rawText);
      return NextResponse.json(
        { error: "Failed to parse topic suggestions. Please try again." },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      data: topics,
    });
  } catch (error) {
    const denied = adminAuthorizationResponse(error);
    if (denied) return denied;
    console.error("Topic suggestions error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to generate topics" },
      { status: 500 }
    );
  }
}
