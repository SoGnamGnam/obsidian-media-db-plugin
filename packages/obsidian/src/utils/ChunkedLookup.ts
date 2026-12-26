import type { Result } from 'packages/obsidian/src/utils/result';
import { ok } from 'packages/obsidian/src/utils/result';

/**
 * Splits a known list of ids into fixed size chunks and fetches a chunk the first time one of its ids is asked for.
 * Callers keep working one id at a time (progress, cancellation), while the api sees one request per chunk.
 * A chunk that is never asked for, e.g. after a cancel, is never fetched.
 */
export class ChunkedLookup<V, E> {
	private readonly chunkIndexById = new Map<string, number>();
	private readonly chunks: string[][] = [];
	private readonly requests = new Map<number, Promise<Result<Map<string, V>, E>>>();

	constructor(
		ids: string[],
		chunkSize: number,
		private readonly fetchChunk: (ids: string[]) => Promise<Result<Map<string, V>, E>>,
	) {
		for (const id of ids) {
			if (this.chunkIndexById.has(id)) {
				continue;
			}
			const last = this.chunks.at(-1);
			if (!last || last.length >= chunkSize) {
				this.chunks.push([id]);
			} else {
				last.push(id);
			}
			this.chunkIndexById.set(id, this.chunks.length - 1);
		}
	}

	/** The value for `id`, undefined when the response did not contain it. Ids outside the list are fetched on their own. */
	async load(id: string): Promise<Result<V | undefined, E>> {
		const index = this.chunkIndexById.get(id);
		const request = index === undefined ? this.fetchChunk([id]) : this.requestChunk(index);
		const result = await request;
		return result.ok ? ok(result.value.get(id)) : result;
	}

	/** How many chunks were requested so far. */
	get requestCount(): number {
		return this.requests.size;
	}

	private requestChunk(index: number): Promise<Result<Map<string, V>, E>> {
		let request = this.requests.get(index);
		if (!request) {
			request = this.fetchChunk(this.chunks[index]);
			this.requests.set(index, request);
		}
		return request;
	}
}
