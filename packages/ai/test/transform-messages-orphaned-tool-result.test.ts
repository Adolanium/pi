import { describe, expect, it } from "vitest";
import { transformMessages } from "../src/api/transform-messages.ts";
import type { AssistantMessage, Message, Model, ToolResultMessage } from "../src/types.ts";

function makeModel(): Model<"anthropic-messages"> {
	return {
		id: "claude-sonnet-4.6",
		name: "Claude Sonnet 4.6",
		api: "anthropic-messages",
		provider: "anthropic",
		baseUrl: "https://api.anthropic.com",
		reasoning: false,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 200000,
		maxTokens: 16000,
	};
}

function makeAssistantMessage(
	content: AssistantMessage["content"],
	stopReason: AssistantMessage["stopReason"],
): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-sonnet-4.6",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason,
		timestamp: Date.now(),
	};
}

function makeToolResult(toolCallId: string, toolName: string): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text: "done" }],
		isError: false,
		timestamp: Date.now(),
	};
}

function makeTranscript(stopReason: "aborted" | "error"): Message[] {
	return [
		{ role: "user", content: "run two commands", timestamp: Date.now() },
		makeAssistantMessage(
			[{ type: "toolCall", id: "call_ok", name: "bash", arguments: { command: "pwd" } }],
			"toolUse",
		),
		makeToolResult("call_ok", "bash"),
		makeAssistantMessage(
			[{ type: "toolCall", id: "call_dropped", name: "bash", arguments: { command: "ls" } }],
			stopReason,
		),
		makeToolResult("call_dropped", "bash"),
		{ role: "user", content: "try again", timestamp: Date.now() },
	];
}

describe("orphaned tool results after aborted/errored assistant turns", () => {
	it("drops tool results whose parent tool call was aborted", () => {
		const result = transformMessages(makeTranscript("aborted"), makeModel());

		expect(result.some((m) => m.role === "assistant" && m.stopReason === "aborted")).toBe(false);
		expect(result.some((m) => m.role === "toolResult" && m.toolCallId === "call_dropped")).toBe(false);

		// No tool result may reference a tool call ID absent from the output
		const toolCallIds = new Set(
			result
				.filter((m) => m.role === "assistant")
				.flatMap((m) => (m as AssistantMessage).content)
				.filter((b) => b.type === "toolCall")
				.map((b) => b.id),
		);
		for (const m of result) {
			if (m.role === "toolResult") {
				expect(toolCallIds.has(m.toolCallId)).toBe(true);
			}
		}

		// The healthy tool call and its result pass through unchanged
		const healthyResult = result.find((m) => m.role === "toolResult" && m.toolCallId === "call_ok");
		expect(healthyResult).toMatchObject({ toolName: "bash", isError: false });
	});

	it("drops tool results whose parent tool call errored", () => {
		const result = transformMessages(makeTranscript("error"), makeModel());

		expect(result.some((m) => m.role === "assistant" && m.stopReason === "error")).toBe(false);
		expect(result.some((m) => m.role === "toolResult" && m.toolCallId === "call_dropped")).toBe(false);

		const healthyResult = result.find((m) => m.role === "toolResult" && m.toolCallId === "call_ok");
		expect(healthyResult).toMatchObject({ toolName: "bash", isError: false });
	});
});
