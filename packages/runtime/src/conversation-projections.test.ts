import type { AssistantMessage } from '@earendil-works/pi-ai';
import { describe, expect, it } from 'vitest';
import type { ConversationRecord } from './conversation-records.ts';
import {
	buildConversationContext,
	createReducedInstanceState,
	reduceConversationRecords,
} from './conversation-reducer.ts';
import { projectConversationUi } from './conversation-projections.ts';

const CONVERSATION_ID = 'conv';
const CREATED: ConversationRecord = {
	v: 1,
	id: 'record_created',
	type: 'conversation_created',
	conversationId: CONVERSATION_ID,
	harness: 'default',
	session: 'default',
	timestamp: '2026-08-12T00:00:00.000Z',
	affinityKey: 'default',
	createdAt: '2026-08-12T00:00:00.000Z',
	kind: 'root',
};

const USER: ConversationRecord = {
	v: 1,
	id: 'record_user',
	type: 'user_message',
	conversationId: CONVERSATION_ID,
	harness: 'default',
	session: 'default',
	timestamp: '2026-08-12T00:00:01.000Z',
	messageId: 'entry_user',
	parentId: null,
	content: [{ type: 'text', text: 'Hello' }],
};

const ZERO_USAGE: AssistantMessage['usage'] = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

interface AssistantStep {
	/** 1-based step counter, uniquifies record/block ids. */
	index: number;
	messageId: string;
	parentId: string;
	submissionId: string;
	text: string;
	stopReason: AssistantMessage['stopReason'];
}

/** All five records that stream and complete one assistant text message. */
function assistantStep(step: AssistantStep): ConversationRecord[] {
	const envelope = {
		v: 1 as const,
		conversationId: CONVERSATION_ID,
		harness: 'default',
		session: 'default',
		timestamp: `2026-08-12T00:00:0${step.index}.000Z`,
		submissionId: step.submissionId,
	};
	const { messageId } = step;
	return [
		{
			...envelope,
			id: `record_a${step.index}_started`,
			type: 'assistant_message_started',
			messageId,
			parentId: step.parentId,
			modelInfo: { api: 'test', provider: 'test', model: 'test' },
		},
		{
			...envelope,
			id: `record_a${step.index}_text_started`,
			type: 'assistant_text_started',
			messageId,
			blockId: `block_a${step.index}`,
			blockIndex: 0,
		},
		{
			...envelope,
			id: `record_a${step.index}_text_delta`,
			type: 'assistant_text_delta',
			messageId,
			blockId: `block_a${step.index}`,
			sequence: 0,
			delta: step.text,
		},
		{
			...envelope,
			id: `record_a${step.index}_text_completed`,
			type: 'assistant_text_completed',
			messageId,
			blockId: `block_a${step.index}`,
			deltaCount: 1,
		},
		{
			...envelope,
			id: `record_a${step.index}_completed`,
			type: 'assistant_message_completed',
			messageId,
			stopReason: step.stopReason,
			usage: ZERO_USAGE,
		},
	];
}

function signal(
	index: number,
	messageId: string,
	parentId: string,
	signalType: 'stream_interrupted' | 'stream_continued',
	submissionId: string,
): ConversationRecord {
	return {
		v: 1,
		id: `record_sig_${index}`,
		type: 'signal',
		conversationId: CONVERSATION_ID,
		harness: 'default',
		session: 'default',
		timestamp: `2026-08-12T00:00:0${index}.000Z`,
		messageId,
		parentId,
		submissionId,
		signalType,
		content: '',
	};
}

function reduced(records: ConversationRecord[]) {
	return reduceConversationRecords(
		createReducedInstanceState(),
		[CREATED, USER, ...records],
		'-1',
	);
}

function assistantText(messages: readonly { role: string; content: unknown }[]): string[] {
	return messages
		.filter((message) => message.role === 'assistant')
		.map((message) => {
			const content = message.content as { type: 'text'; text: string }[];
			return content
				.filter((block) => block.type === 'text')
				.map((block) => block.text)
				.join('');
		});
}

describe('projectConversationUi vs buildConversationContext', () => {
	it('excludes a superseded "error" partial from the projected response (no duplicated text)', () => {
		const records = [
			...assistantStep({
				index: 1,
				messageId: 'entry_a1',
				parentId: 'entry_user',
				submissionId: 'sub1',
				text: 'First attempt that errored ',
				stopReason: 'error',
			}),
			...assistantStep({
				index: 2,
				messageId: 'entry_a2',
				parentId: 'entry_a1',
				submissionId: 'sub1',
				text: 'The retried reply',
				stopReason: 'stop',
			}),
		];
		const state = reduced(records);

		const snapshot = projectConversationUi(state, '-1');
		const assistant = snapshot.messages.filter((message) => message.role === 'assistant');
		expect(assistant).toHaveLength(1);
		const projectedText = assistant[0]?.parts
			.filter((part) => part.type === 'text')
			.map((part) => (part as { text: string }).text)
			.join('');
		expect(projectedText).toBe('The retried reply');

		expect(assistantText(buildConversationContext(state))).toEqual(['The retried reply']);
	});

	it('excludes a superseded "aborted" partial that was not recovered', () => {
		const records = [
			...assistantStep({
				index: 1,
				messageId: 'entry_a1',
				parentId: 'entry_user',
				submissionId: 'sub1',
				text: 'Interrupted partial ',
				stopReason: 'aborted',
			}),
			...assistantStep({
				index: 2,
				messageId: 'entry_a2',
				parentId: 'entry_a1',
				submissionId: 'sub1',
				text: 'Replayed from scratch',
				stopReason: 'stop',
			}),
		];
		const state = reduced(records);

		const snapshot = projectConversationUi(state, '-1');
		const assistant = snapshot.messages.filter((message) => message.role === 'assistant');
		expect(assistant).toHaveLength(1);
		const projectedText = assistant[0]?.parts
			.filter((part) => part.type === 'text')
			.map((part) => (part as { text: string }).text)
			.join('');
		expect(projectedText).toBe('Replayed from scratch');

		expect(assistantText(buildConversationContext(state))).toEqual(['Replayed from scratch']);
	});

	it('keeps a recovered aborted partial and its live continuation merged in the response', () => {
		const records = [
			...assistantStep({
				index: 1,
				messageId: 'entry_a1',
				parentId: 'entry_user',
				submissionId: 'sub1',
				text: 'Partial text ',
				stopReason: 'aborted',
			}),
			signal(2, 'entry_sig_interrupted', 'entry_a1', 'stream_interrupted', 'sub1'),
			signal(3, 'entry_sig_continued', 'entry_sig_interrupted', 'stream_continued', 'sub1'),
			...assistantStep({
				index: 4,
				messageId: 'entry_a2',
				parentId: 'entry_sig_continued',
				submissionId: 'sub1',
				text: 'continued.',
				stopReason: 'stop',
			}),
		];
		const state = reduced(records);

		const snapshot = projectConversationUi(state, '-1');
		const assistant = snapshot.messages.filter((message) => message.role === 'assistant');
		expect(assistant).toHaveLength(1);
		const projectedText = assistant[0]?.parts
			.filter((part) => part.type === 'text')
			.map((part) => (part as { text: string }).text)
			.join('');
		// The recovered partial stays in the same response as its continuation.
		expect(projectedText).toBe('Partial text continued.');

		// The context builder retains the partial (and the continuation).
		expect(assistantText(buildConversationContext(state))).toEqual([
			'Partial text ',
			'continued.',
		]);
	});

	it('still merges legitimate non-superseded assistant steps of one submission', () => {
		const records = [
			...assistantStep({
				index: 1,
				messageId: 'entry_a1',
				parentId: 'entry_user',
				submissionId: 'sub1',
				text: 'First step',
				stopReason: 'stop',
			}),
			...assistantStep({
				index: 2,
				messageId: 'entry_a2',
				parentId: 'entry_a1',
				submissionId: 'sub1',
				text: ' and second step',
				stopReason: 'stop',
			}),
		];
		const state = reduced(records);

		const snapshot = projectConversationUi(state, '-1');
		const assistant = snapshot.messages.filter((message) => message.role === 'assistant');
		expect(assistant).toHaveLength(1);
		const projectedText = assistant[0]?.parts
			.filter((part) => part.type === 'text')
			.map((part) => (part as { text: string }).text)
			.join('');
		expect(projectedText).toBe('First step and second step');

		expect(assistantText(buildConversationContext(state))).toEqual([
			'First step',
			' and second step',
		]);
	});
});
