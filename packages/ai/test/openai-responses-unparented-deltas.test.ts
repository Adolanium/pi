import type { ResponseStreamEvent } from "openai/resources/responses/responses.js";
import { describe, expect, it, vi } from "vitest";
import { processResponsesStream } from "../src/api/openai-responses-shared.ts";
import type { AssistantMessage, AssistantMessageEvent, Model } from "../src/types.ts";
import { AssistantMessageEventStream } from "../src/utils/event-stream.ts";

function createModel(): Model<"openai-responses"> {
	return {
		id: "gpt-5-mini",
		name: "GPT-5 Mini",
		api: "openai-responses",
		provider: "openai",
		baseUrl: "https://api.openai.com/v1",
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 400000,
		maxTokens: 128000,
	};
}

function createOutput(model: Model<"openai-responses">): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "pending",
		timestamp: Date.now(),
	};
}

// Non-compliant Responses-compatible endpoints (Azure, OpenRouter, proxies) can
// stream deltas without a preceding response.output_item.added event.
async function* createUnparentedDeltaEvents(
	deltaType: "response.output_text.delta" | "response.refusal.delta",
): AsyncIterable<ResponseStreamEvent> {
	yield {
		type: deltaType,
		output_index: 0,
		delta: "Hello",
	} as ResponseStreamEvent;
	yield {
		type: deltaType,
		output_index: 0,
		delta: " world",
	} as ResponseStreamEvent;
	yield {
		type: "response.completed",
		sequence_number: 2,
		response: { id: "resp_unparented", status: "completed" },
	} as ResponseStreamEvent;
}

async function* createLateItemDoneEvents(): AsyncIterable<ResponseStreamEvent> {
	yield {
		type: "response.output_text.delta",
		output_index: 0,
		delta: "partial",
	} as ResponseStreamEvent;
	yield {
		type: "response.output_item.done",
		sequence_number: 1,
		output_index: 0,
		item: {
			type: "message",
			id: "msg_late",
			role: "assistant",
			status: "completed",
			content: [{ type: "output_text", text: "partial full", annotations: [] }],
		},
	} as ResponseStreamEvent;
	yield {
		type: "response.completed",
		sequence_number: 2,
		response: { id: "resp_late_done", status: "completed" },
	} as ResponseStreamEvent;
}

describe("openai responses unparented text deltas", () => {
	it.each(["response.output_text.delta", "response.refusal.delta"] as const)(
		"keeps %s events without a preceding output_item.added",
		async (deltaType) => {
			const model = createModel();
			const output = createOutput(model);
			const stream = new AssistantMessageEventStream();
			const pushSpy = vi.spyOn(stream, "push");

			await processResponsesStream(createUnparentedDeltaEvents(deltaType), output, stream, model);

			expect(output.content).toHaveLength(1);
			expect(output.content[0]).toMatchObject({ type: "text", text: "Hello world" });

			const emittedEvents = pushSpy.mock.calls.map(([event]) => event as AssistantMessageEvent);
			expect(emittedEvents.filter((event) => event.type === "text_start")).toHaveLength(1);
			expect(emittedEvents.filter((event) => event.type === "text_delta")).toHaveLength(2);
		},
	);

	it("finalizes a lazily created text slot when output_item.done arrives later", async () => {
		const model = createModel();
		const output = createOutput(model);
		const stream = new AssistantMessageEventStream();

		await processResponsesStream(createLateItemDoneEvents(), output, stream, model);

		expect(output.content).toHaveLength(1);
		expect(output.content[0]).toMatchObject({ type: "text", text: "partial full" });
	});
});
