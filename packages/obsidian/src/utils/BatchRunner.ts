import type { MDBError } from 'packages/obsidian/src/utils/MDBError';
import { MDBErrorKind, toMdbError } from 'packages/obsidian/src/utils/MDBError';
import type { Outcome } from 'packages/obsidian/src/utils/result';
import { OutcomeStatus } from 'packages/obsidian/src/utils/result';
import { markdownTable } from 'packages/obsidian/src/utils/Utils';

export type BatchEntry<I, R> = { item: I } & Outcome<R, MDBError>;

export interface BatchProgress<I> {
	total: number;
	/** Items that reached a final state, whatever it was. */
	done: number;
	ok: number;
	skipped: number;
	errors: number;
	/** The item that just finished, undefined for the initial 0/N tick. */
	last?: I;
}

export interface BatchRunnerOptions<I, R> {
	items: I[];
	/** Must resolve to an outcome; a throw is caught and recorded as an error for that item. */
	process: (item: I) => Promise<Outcome<R, MDBError>>;
	/**
	 * Items of different groups run in parallel, items of one group are limited by `concurrency`.
	 * Group by data source so a slow, rate limited api does not hold back a fast one.
	 */
	groupBy?: (item: I) => string;
	/** Max parallel items per group. Defaults to 1. */
	concurrency?: number | ((group: string) => number);
	/** Aborting stops starting new items; the ones already running finish and the rest are reported as cancelled. */
	signal?: AbortSignal;
	onProgress?: (progress: BatchProgress<I>) => void;
}

export interface BatchResult<I, R> {
	/** Same order as the input items. */
	entries: BatchEntry<I, R>[];
	total: number;
	ok: number;
	skipped: number;
	cancelled: number;
	errors: number;
}

/**
 * Generic engine behind every multi note operation (bulk update, syncs): queue, per group concurrency,
 * cancellation, progress and a result that can be turned into a report. It knows nothing about notes or apis.
 */
export async function runBatch<I, R>(options: BatchRunnerOptions<I, R>): Promise<BatchResult<I, R>> {
	const { items, process, groupBy, signal, onProgress } = options;
	const entries: (BatchEntry<I, R> | undefined)[] = new Array<BatchEntry<I, R> | undefined>(items.length).fill(undefined);
	const progress: BatchProgress<I> = { total: items.length, done: 0, ok: 0, skipped: 0, errors: 0 };

	const queues = new Map<string, number[]>();
	items.forEach((item, index) => {
		const group = groupBy ? groupBy(item) : '';
		const queue = queues.get(group);
		if (queue) {
			queue.push(index);
		} else {
			queues.set(group, [index]);
		}
	});

	onProgress?.({ ...progress });

	const record = (index: number, entry: BatchEntry<I, R>): void => {
		entries[index] = entry;
		if (entry.status === OutcomeStatus.Cancelled) {
			return;
		}
		progress.done++;
		if (entry.status === OutcomeStatus.Ok) {
			progress.ok++;
		} else if (entry.status === OutcomeStatus.Skipped) {
			progress.skipped++;
		} else {
			progress.errors++;
		}
		onProgress?.({ ...progress, last: entry.item });
	};

	const worker = async (queue: number[]): Promise<void> => {
		for (let index = queue.shift(); index !== undefined; index = queue.shift()) {
			const item = items[index];
			if (signal?.aborted) {
				record(index, { item, status: OutcomeStatus.Cancelled });
				continue;
			}
			try {
				record(index, { item, ...(await process(item)) });
			} catch (cause) {
				record(index, {
					item,
					status: OutcomeStatus.Error,
					// the cause's message is all there is to go on when a process throws, so it goes in the report
					error: toMdbError(cause, { kind: MDBErrorKind.Unexpected, message: '', userMessage: `Unexpected error: ${causeMessage(cause)}` }),
				});
			}
		}
	};

	const workers: Promise<void>[] = [];
	for (const [group, queue] of queues) {
		const limit = typeof options.concurrency === 'function' ? options.concurrency(group) : (options.concurrency ?? 1);
		for (let i = 0; i < Math.max(1, Math.min(limit, queue.length)); i++) {
			workers.push(worker(queue));
		}
	}
	await Promise.all(workers);

	const finished = entries as BatchEntry<I, R>[];
	const count = (status: OutcomeStatus): number => finished.filter(entry => entry.status === status).length;
	return {
		entries: finished,
		total: items.length,
		ok: count(OutcomeStatus.Ok),
		skipped: count(OutcomeStatus.Skipped),
		cancelled: count(OutcomeStatus.Cancelled),
		errors: count(OutcomeStatus.Error),
	};
}

function causeMessage(cause: unknown): string {
	return cause instanceof Error ? cause.message : String(cause);
}

export interface BatchReportRow {
	/** What the row is about, usually a file path. */
	label: string;
	/** Free text shown for successful rows */
	detail?: string;
}

/**
 * Renders a batch result as a markdown note body: a one line summary and one table with a row per item.
 * Pass `includeOk: false` to keep only the rows that need attention.
 */
export function formatBatchReport<I, R>(
	title: string,
	result: BatchResult<I, R>,
	describe: (entry: BatchEntry<I, R>) => BatchReportRow,
	options: { includeOk?: boolean } = {},
): string {
	const includeOk = options.includeOk ?? true;
	const summary = `${result.ok} ok, ${result.skipped} skipped, ${result.errors} failed, ${result.cancelled} cancelled (${result.total} total)`;

	const rows = result.entries
		.filter(entry => includeOk || entry.status !== OutcomeStatus.Ok)
		.map(entry => {
			const { label, detail } = describe(entry);
			const note = entry.status === OutcomeStatus.Error ? (entry.error.userMessage ?? entry.error.message) : (detail ?? '');
			return [label, entry.status, note.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')];
		});

	const table = rows.length > 0 ? markdownTable([['item', 'status', 'details'], ...rows]) : '_Nothing to report._';
	return `# ${title}\n\n${summary}\n\n${table}\n`;
}
