import "dotenv/config";
import cors from "cors";
import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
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

const port = Number(process.env.PORT ?? 3001);
const app = express();

class GroqAnswerError extends Error {
  constructor(public originalError: unknown) {
    super("Groq answer request failed");
  }
}

function getApiStatus(error: unknown) {
  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number"
  ) {
    return error.status;
  }
  return undefined;
}

function getErrorMessage(error: unknown) {
  const status = getApiStatus(error);
  if (status === 401)
    return "Groq rejected the API key. Check that it is active and copied completely.";
  if (status === 429)
    return "The Groq free-tier rate limit has been reached. Wait a moment and try again.";
  if (status === 404)
    return "The configured Groq answer model is not available to this account.";
  if (status === 400)
    return "Groq could not process this question. Please try a different question.";
  if (error instanceof Error && error.message.toLowerCase().includes("connection error"))
    return "The server could not connect to Groq.";
  return "The answer could not be generated. Please try again.";
}

app.use(cors({ origin: process.env.CLIENT_ORIGIN ?? "http://localhost:5173" }));
app.use(express.json({ limit: "64kb" }));

app.get("/api/health", (_request, response) => {
  response.json({ status: "ok" });
});

app.post("/api/ask-text", async (request, response, next) => {
  const question =
    typeof request.body?.question === "string" ? request.body.question.trim() : "";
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
    const groq = new Groq({ apiKey });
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
    response.json({ question, answer });
  } catch (error) {
    next(new GroqAnswerError(error));
  }
});

app.use(
  (
    error: unknown,
    _request: Request,
    response: Response,
    _next: NextFunction,
  ) => {
    void _next;
    console.error(error);
    if (error instanceof GroqAnswerError) {
      const status = getApiStatus(error.originalError);
      response
        .status(status && status >= 400 && status < 500 ? status : 502)
        .json({ error: getErrorMessage(error.originalError) });
      return;
    }
    response.status(500).json({ error: "The request could not be processed." });
  },
);

app.listen(port, () => {
  console.log(`Voice API listening on http://localhost:${port}`);
});
