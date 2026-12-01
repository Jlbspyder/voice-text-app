import assert from "node:assert/strict";
import test from "node:test";
import type Groq from "groq-sdk";
import type { ChatCompletionCreateParamsNonStreaming } from "groq-sdk/resources/chat/completions.js";
import { answerWithTools, getCurrentTime } from "./answer.js";

test("time tool converts UTC across date boundaries and fractional offsets", () => {
  const now = new Date("2026-12-01T23:45:00Z");
  assert.match(getCurrentTime({ time_zone: "Africa/Lagos" }, now).local_date_time!, /Wednesday, 2 December 2026.*00:45:00.*GMT\+01:00/);
  assert.match(getCurrentTime({ time_zone: "Asia/Kolkata" }, now).local_date_time!, /2 December 2026.*05:15:00.*GMT\+05:30/);
  assert.match(getCurrentTime({ time_zone: "UTC" }, now).local_date_time!, /Tuesday, 1 December 2026.*23:45:00/);
});

test("time tool applies daylight saving rules for the requested instant", () => {
  assert.match(getCurrentTime({ time_zone: "America/New_York" }, new Date("2026-07-01T12:00:00Z")).local_date_time!, /08:00:00.*GMT-04:00/);
  assert.match(getCurrentTime({ time_zone: "America/New_York" }, new Date("2026-12-01T12:00:00Z")).local_date_time!, /07:00:00.*GMT-05:00/);
});

test("time tool rejects missing and invalid zones without silently defaulting", () => {
  for (const args of [null, {}, { time_zone: "" }, { time_zone: 1 }, { time_zone: "Not/AZone" }]) {
    assert.ok(getCurrentTime(args).error);
  }
});

test("tool loop forwards multiple clock results and preserves browser search", async () => {
  const requests: ChatCompletionCreateParamsNonStreaming[] = [];
  const client = { chat: { completions: { create: async (request: ChatCompletionCreateParamsNonStreaming) => {
    requests.push(structuredClone(request));
    if (requests.length === 1) return { choices: [{ message: { role: "assistant", content: null, tool_calls: [
      { id: "lagos", type: "function", function: { name: "get_current_time", arguments: '{"time_zone":"Africa/Lagos"}' } },
      { id: "london", type: "function", function: { name: "get_current_time", arguments: '{"time_zone":"Europe/London"}' } },
    ] } }] };
    return { choices: [{ message: { content: "Calculated times" } }] };
  } } } } as unknown as Groq;
  assert.equal(await answerWithTools(client, "openai/gpt-oss-120b", [{ role: "user", content: "Time in Lagos and London?" }]), "Calculated times");
  assert.ok(requests[0].tools?.some(tool => tool.type === "browser_search"));
  const results = requests[1].messages.filter(message => message.role === "tool");
  assert.equal(results.length, 2);
  assert.equal(results[0].tool_call_id, "lagos");
  assert.equal(JSON.parse(results[0].content as string).time_zone, "Africa/Lagos");
  assert.equal(results[1].tool_call_id, "london");
});

test("malformed arguments are returned to the model as a tool error", async () => {
  let calls = 0;
  const client = { chat: { completions: { create: async (request: ChatCompletionCreateParamsNonStreaming) => {
    if (++calls === 1) return { choices: [{ message: { role: "assistant", content: null, tool_calls: [
      { id: "invalid", type: "function", function: { name: "get_current_time", arguments: "{" } },
    ] } }] };
    const last = request.messages.at(-1)!;
    assert.equal(last.role, "tool");
    assert.match(last.content as string, /Invalid JSON/);
    return { choices: [{ message: { content: "Which time zone?" } }] };
  } } } } as unknown as Groq;
  assert.equal(await answerWithTools(client, "openai/gpt-oss-120b", []), "Which time zone?");
});
