import type { VercelRequest, VercelResponse } from "@vercel/node";
import Groq from "groq-sdk";

interface HistoryTurn {
  question: string;
  answer: string;
}

function getHistory(value: unknown): HistoryTurn[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((turn): turn is HistoryTurn =>
      typeof turn === "object" && turn !== null &&
      "question" in turn && typeof turn.question === "string" &&
      turn.question.length <= 4_000 &&
      "answer" in turn && typeof turn.answer === "string" &&
      turn.answer.length <= 4_000,
    )
    .slice(-4);
}

function getGroqError(error: unknown) {
  const status =
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number"
      ? error.status
      : 502;

  if (status === 401)
    return { status, message: "Groq rejected the API key configured in Vercel." };
  if (status === 429)
    return { status, message: "The Groq free-tier rate limit has been reached. Wait a moment and try again." };
  if (status === 413)
    return {
      status,
      message: "The answer service could not process this question. Please try asking it in a different way.",
    };
  if (status === 404)
    return { status, message: "The configured Groq model is not available to this account." };
  if (status === 400)
    return { status, message: "Groq could not process this question." };
  if (error instanceof Error) {
    const message = error.message.toLowerCase();
    if (message.includes("timeout") || message.includes("timed out"))
      return { status: 504, message: "Groq took too long to answer. Please try again." };
    if (message.includes("connection") || message.includes("fetch failed"))
      return { status: 502, message: "The Vercel function temporarily could not connect to Groq. Please try again." };

    if (status >= 500)
      return {
        status,
        message: "The answer service is temporarily unavailable. Please try again in a moment.",
      };
  }
  return {
    status: status >= 400 && status <= 599 ? status : 502,
    message: "The answer could not be generated. Please try again.",
  };
}

export default async function handler(
  request: VercelRequest,
  response: VercelResponse,
) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    response.status(405).json({ error: "Method not allowed." });
    return;
  }

  const question =
    typeof request.body?.question === "string"
      ? request.body.question.trim()
      : "";
  const history = getHistory(request.body?.history);

  if (!question) {
    response.status(400).json({ error: "Please include a transcribed question." });
    return;
  }
  if (question.length > 4_000) {
    response.status(400).json({ error: "The question is too long." });
    return;
  }

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    response.status(503).json({ error: "The server is missing its Groq API key." });
    return;
  }

  try {
    const groq = new Groq({ apiKey, maxRetries: 4, timeout: 60_000 });
    const contextMessages = history.flatMap((turn) => [
      { role: "user" as const, content: turn.question },
      { role: "assistant" as const, content: turn.answer },
    ]);
    const now = new Date();
    const messages = [
        {
          role: "system" as const,
          content:
            `Answer the user's question clearly and accurately. The current server clock at request time is ${now.toISOString()} (UTC). For current time or date questions anywhere in the world, convert this timestamp to the requested location's time zone, accounting for daylight saving time and date changes. Use browser search to verify time zone rules if needed, but do not use stale web timestamps as the current clock. Never assume the user's location or time zone. If the requested location is missing or ambiguous, ask which city or time zone they mean. Never invent a time. Use browser search whenever other answers depend on current or recent information. Cite the sources you use with Markdown links. If search fails, explain that you could not verify the latest information rather than guessing. Use the previous messages as context for follow-up questions. Be concise unless detail is needed. Do not ask a follow-up question unless the time zone needs clarification.`,
        },
        ...contextMessages,
        { role: "user" as const, content: question },
      ];
    const primaryModel = process.env.GROQ_TEXT_MODEL?.trim() || "openai/gpt-oss-120b";
    const result = await groq.chat.completions.create({
      model: primaryModel,
      messages,
      tools: [{ type: "browser_search" }],
      tool_choice: "auto",
      reasoning_effort: "low",
    });
    const answer = result.choices[0]?.message.content?.trim();
    if (!answer) {
      response.status(502).json({ error: "Groq returned an empty answer. Please try again." });
      return;
    }
    response.status(200).json({ question, answer });
  } catch (error) {
    const groqError = getGroqError(error);
    console.error("Groq answer request failed", error);
    response.status(groqError.status).json({ error: groqError.message });
  }
}
