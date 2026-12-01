import type Groq from "groq-sdk";
import type { ChatCompletionMessageParam, ChatCompletionTool } from "groq-sdk/resources/chat/completions.js";

export const timeInstructions = "For any current time or date question, call get_current_time for each requested time zone and report its result. Do not calculate the time yourself or reuse timestamps from previous messages or web search. Resolve locations to IANA time zones. Never assume the user's location; ask for a city or time zone when it is missing or ambiguous. If the tool reports an invalid zone, correct the zone or ask for clarification. Treat tool output as authoritative clock data.";

const tools: ChatCompletionTool[] = [
  { type: "browser_search" },
  {
    type: "function",
    function: {
      name: "get_current_time",
      description: "Get the actual current date and time from the server clock in a requested time zone, including daylight saving and date changes. Use for current time/date questions worldwide. May be called for multiple locations.",
      parameters: {
        type: "object",
        properties: {
          time_zone: {
            type: "string",
            description: "IANA time zone such as Africa/Lagos, Europe/London, America/New_York, Asia/Kolkata, or UTC. Use UTC for GMT. Do not guess a user's unspecified location.",
          },
        },
        required: ["time_zone"],
        additionalProperties: false,
      },
    },
  },
];

export function getCurrentTime(args: unknown, now = new Date()) {
  if (typeof args !== "object" || args === null || !("time_zone" in args) ||
      typeof args.time_zone !== "string" || !args.time_zone.trim()) {
    return { error: "Provide a nonempty IANA time_zone string." };
  }
  try {
    const formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: args.time_zone.trim(),
      weekday: "long", year: "numeric", month: "long", day: "numeric",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
      hourCycle: "h23", timeZoneName: "longOffset",
    });
    return {
      time_zone: formatter.resolvedOptions().timeZone,
      utc_timestamp: now.toISOString(),
      local_date_time: formatter.format(now),
      source: "Server clock, converted with Intl.DateTimeFormat",
    };
  } catch {
    return { error: "Invalid or unsupported time zone. Use a valid IANA time zone or ask for a specific city." };
  }
}

export async function answerWithTools(
  groq: Groq,
  model: string,
  initialMessages: ChatCompletionMessageParam[],
) {
  const messages = [...initialMessages];
  // Bound model/tool round trips so a repeated or malformed call cannot loop forever.
  for (let round = 0; round < 5; round++) {
    const result = await groq.chat.completions.create({
      model, messages, tools, tool_choice: "auto", reasoning_effort: "low",
    });
    const message = result.choices[0]?.message;
    if (!message) return undefined;
    if (!message.tool_calls?.length) return message.content?.trim();
    messages.push({ role: "assistant", content: message.content, tool_calls: message.tool_calls });
    for (const call of message.tool_calls) {
      let output;
      if (call.function.name !== "get_current_time") {
        output = { error: "Unknown tool. Use get_current_time for clock information." };
      } else {
        try {
          output = getCurrentTime(JSON.parse(call.function.arguments));
        } catch {
          output = { error: "Invalid JSON arguments. Supply a time_zone string." };
        }
      }
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(output) });
    }
  }
  throw new Error("The answer service reached its tool-call limit. Please try again.");
}
