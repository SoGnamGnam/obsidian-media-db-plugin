import { expect, test } from 'bun:test';
import type { BatchProgress } from 'packages/obsidian/src/utils/BatchRunner';
import { formatBatchReport, runBatch } from 'packages/obsidian/src/utils/BatchRunner';
import { MDBErrorKind } from 'packages/obsidian/src/utils/MDBError';
import { failure, OutcomeStatus, skipped, success } from 'packages/obsidian/src/utils/result';

const mdbError = (message: string): ReturnType<typeof failure<{ kind: MDBErrorKind; message: string; userMessage: string }>> =>
	failure({ kind: MDBErrorKind.Api, message, userMessage: message });

test('runBatch keeps input order and tallies every outcome', async () => {
	const result = await runBatch({
		items: ['a', 'b', 'c', 'd'],
		process: async item => {
			if (item === 'b') {
				return skipped();
			}
			if (item === 'c') {
				return mdbError('boom');
			}
			return success(item.toUpperCase());
		},
	});

	expect(result.entries.map(e => e.item)).toEqual(['a', 'b', 'c', 'd']);
	expect(result).toMatchObject({ total: 4, ok: 2, skipped: 1, errors: 1, cancelled: 0 });
});

test('runBatch turns a throwing process into an error entry instead of aborting the batch', async () => {
	const result = await runBatch({
		items: [1, 2, 3],
		process: async n => {
			if (n === 2) {
				throw new Error('kaput');
			}
			return success(n);
		},
	});

	expect(result.ok).toBe(2);
	const failed = result.entries[1];
	expect(failed.status).toBe(OutcomeStatus.Error);
	expect(failed.status === OutcomeStatus.Error && failed.error.message).toBe('kaput');
	// the report shows the user message, so it must carry the cause too
	expect(failed.status === OutcomeStatus.Error && failed.error.userMessage).toBe('Unexpected error: kaput');
});

test('runBatch limits parallelism per group and lets groups overlap', async () => {
	const running: Record<string, number> = { slow: 0, fast: 0 };
	const peak: Record<string, number> = { slow: 0, fast: 0 };
	let overlap = false;

	const items = [...Array.from({ length: 4 }, (_, i) => ({ id: `s${i}`, api: 'slow' })), ...Array.from({ length: 6 }, (_, i) => ({ id: `f${i}`, api: 'fast' }))];

	await runBatch({
		items,
		groupBy: item => item.api,
		concurrency: group => (group === 'fast' ? 3 : 1),
		process: async item => {
			running[item.api]++;
			peak[item.api] = Math.max(peak[item.api], running[item.api]);
			overlap ||= running.slow > 0 && running.fast > 0;
			await new Promise(resolve => setTimeout(resolve, 2));
			running[item.api]--;
			return success(item.id);
		},
	});

	expect(peak).toEqual({ slow: 1, fast: 3 });
	expect(overlap).toBe(true);
});

test('runBatch stops starting items once aborted and reports the rest as cancelled', async () => {
	const controller = new AbortController();
	const started: number[] = [];

	const result = await runBatch({
		items: [1, 2, 3, 4, 5],
		signal: controller.signal,
		process: async n => {
			started.push(n);
			if (n === 2) {
				controller.abort();
			}
			return success(n);
		},
	});

	expect(started).toEqual([1, 2]);
	expect(result).toMatchObject({ ok: 2, cancelled: 3, total: 5 });
	expect(result.entries.map(e => e.status)).toEqual([OutcomeStatus.Ok, OutcomeStatus.Ok, OutcomeStatus.Cancelled, OutcomeStatus.Cancelled, OutcomeStatus.Cancelled]);
});

test('runBatch reports progress from 0/N up to N/N, cancelled items excluded', async () => {
	const ticks: BatchProgress<number>[] = [];

	await runBatch({ items: [1, 2, 3], process: async n => (n === 2 ? skipped() : success(n)), onProgress: p => ticks.push(p) });

	expect(ticks.map(t => t.done)).toEqual([0, 1, 2, 3]);
	expect(ticks[0].last).toBeUndefined();
	expect(ticks.at(-1)).toMatchObject({ total: 3, done: 3, ok: 2, skipped: 1, errors: 0, last: 3 });
});

test('runBatch handles an empty batch', async () => {
	const result = await runBatch({ items: [], process: async () => success(1) });
	expect(result).toMatchObject({ total: 0, ok: 0, entries: [] });
});

test('formatBatchReport summarises, escapes pipes and can hide successes', async () => {
	const result = await runBatch({
		items: ['a.md', 'b.md', 'c.md'],
		process: async item => {
			if (item === 'b.md') {
				return mdbError('bad | pipe\nnewline');
			}
			return item === 'c.md' ? skipped() : success('2 updated');
		},
	});
	const describe = (entry: (typeof result.entries)[number]): { label: string; detail?: string } => ({
		label: entry.item,
		detail: entry.status === OutcomeStatus.Ok ? entry.data : undefined,
	});

	const full = formatBatchReport('Report', result, describe);
	expect(full).toContain('1 ok, 1 skipped, 1 failed, 0 cancelled (3 total)');
	expect(full).toContain('2 updated');
	expect(full).toContain('bad \\| pipe newline');

	const attentionOnly = formatBatchReport('Report', result, describe, { includeOk: false });
	expect(attentionOnly).not.toContain('a.md');
	expect(attentionOnly).toContain('b.md');

	const empty = formatBatchReport('Report', await runBatch<string, string>({ items: [], process: async () => success('') }), describe);
	expect(empty).toContain('_Nothing to report._');
});
