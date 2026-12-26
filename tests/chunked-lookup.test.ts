import { expect, test } from 'bun:test';
import { ChunkedLookup } from 'packages/obsidian/src/utils/ChunkedLookup';
import { err, ok } from 'packages/obsidian/src/utils/result';

function recordingFetch(missing: string[] = []): { fetch: (ids: string[]) => Promise<ReturnType<typeof ok<Map<string, string>>>>; requests: string[][] } {
	const requests: string[][] = [];
	return {
		requests,
		fetch: async (ids: string[]) => {
			requests.push(ids);
			return ok(new Map(ids.filter(id => !missing.includes(id)).map(id => [id, `model ${id}`])));
		},
	};
}

test('ChunkedLookup fetches a chunk once, the first time one of its ids is asked for', async () => {
	const { fetch, requests } = recordingFetch();
	const lookup = new ChunkedLookup(['1', '2', '3', '4', '5'], 2, fetch);

	expect(requests).toEqual([]);
	const [one, two] = await Promise.all([lookup.load('1'), lookup.load('2')]);
	expect(one).toEqual(ok('model 1'));
	expect(two).toEqual(ok('model 2'));
	expect(requests).toEqual([['1', '2']]);

	await lookup.load('5');
	expect(requests).toEqual([['1', '2'], ['5']]);
	expect(lookup.requestCount).toBe(2);
});

test('ChunkedLookup drops duplicate ids, reports missing ones as undefined and fetches unknown ids on their own', async () => {
	const { fetch, requests } = recordingFetch(['2']);
	const lookup = new ChunkedLookup(['1', '1', '2'], 20, fetch);

	expect(await lookup.load('2')).toEqual(ok(undefined));
	expect(requests).toEqual([['1', '2']]);

	expect(await lookup.load('7')).toEqual(ok('model 7'));
	expect(requests).toEqual([['1', '2'], ['7']]);
});

test('ChunkedLookup hands a failed request to every id of the chunk', async () => {
	const lookup = new ChunkedLookup(['1', '2'], 20, async () => err('down'));

	expect(await lookup.load('1')).toEqual(err('down'));
	expect(await lookup.load('2')).toEqual(err('down'));
});
