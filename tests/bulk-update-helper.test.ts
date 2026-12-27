import { expect, test } from 'bun:test';
import type { TFile } from 'obsidian';
import {
	BulkUpdateHelper,
	describeNoteUpdate,
	formatBulkUpdateReport,
	formatReportValue,
	getSelectableFields,
	parseOlderThanDays,
	selectBulkUpdateTargets,
} from 'packages/obsidian/src/utils/BulkUpdateHelper';
import { BulkUpdateMode } from 'packages/obsidian/src/utils/BulkUpdateMode';
import type { NoteUpdateSummary } from 'packages/obsidian/src/utils/frontmatterMerge';
import { MDBErrorKind } from 'packages/obsidian/src/utils/MDBError';
import { MediaType } from 'packages/obsidian/src/utils/MediaType';
import { err, ok, OutcomeStatus } from 'packages/obsidian/src/utils/result';

const file = (path: string): TFile => ({ path }) as TFile;

const notes: Record<string, Record<string, unknown> | undefined> = {
	'Games/Catan.md': { type: 'boardgame', id: 13, dataSource: 'BoardGameGeekAPI' },
	'Movies/Arrival.md': { type: 'movie', id: '329865', dataSource: 'TMDBMovieAPI' },
	'Manga/Berserk.md': { type: 'manga', id: '2', dataSource: 'MALAPIManga' },
	'Movies/No id.md': { type: 'movie', dataSource: 'TMDBMovieAPI' },
	'Movies/No source.md': { type: 'movie', id: '1' },
	'Daily/2026-12-26.md': { tags: ['daily'] },
	'Empty.md': undefined,
};
const files = Object.keys(notes).map(file);
const frontmatterOf = (f: TFile): Record<string, unknown> | undefined => notes[f.path];

const summary = (overrides: Partial<NoteUpdateSummary> = {}): NoteUpdateSummary => ({
	updated: [],
	added: [],
	removed: [],
	preserved: [],
	changes: [],
	changed: false,
	...overrides,
});

test('selectBulkUpdateTargets picks notes by type, reads numeric ids and migrates the legacy manga type', () => {
	const targets = selectBulkUpdateTargets(files, frontmatterOf, [MediaType.BoardGame, MediaType.ComicManga]);

	expect(targets.map(t => t.file.path)).toEqual(['Games/Catan.md', 'Manga/Berserk.md']);
	expect(targets[0]).toMatchObject({ id: '13', dataSource: 'BoardGameGeekAPI', type: MediaType.BoardGame });
	expect(targets[1].type).toBe(MediaType.ComicManga);
});

test('selectBulkUpdateTargets keeps notes it cannot resolve, with the reason they will be skipped', () => {
	const targets = selectBulkUpdateTargets(files, frontmatterOf, [MediaType.Movie]);

	expect(targets.map(t => [t.file.path, t.skipReason])).toEqual([
		['Movies/Arrival.md', undefined],
		['Movies/No id.md', 'no id in frontmatter'],
		['Movies/No source.md', 'no dataSource in frontmatter'],
	]);
});

test('selectBulkUpdateTargets filters by folder, subfolders included, without matching sibling folders', () => {
	const paths = ['Games/A.md', 'Games/Old/B.md', 'Games 2/C.md', 'D.md'];
	const select = (folder?: string): string[] =>
		selectBulkUpdateTargets(paths.map(file), () => ({ type: 'game', id: 1, dataSource: 'RAWGAPI' }), [MediaType.Game], { folder }).map(t => t.file.path);

	expect(select('Games').sort()).toEqual(['Games/A.md', 'Games/Old/B.md']);
	expect(select('Missing')).toEqual([]);
	expect(select('/')).toHaveLength(4);
	expect(select()).toHaveLength(4);
});

test('selectBulkUpdateTargets filters by lastUpdate age and keeps notes without a readable one', () => {
	const lastUpdates: Record<string, unknown> = {
		'exactly 30.md': '2026-11-27T12:00:00.000Z',
		'29 days.md': '2026-11-28T12:00:00.000Z',
		'old.md': '2025-01-01T00:00:00.000Z',
		'none.md': undefined,
		'broken.md': 'yesterday-ish',
	};
	const targets = selectBulkUpdateTargets(
		Object.keys(lastUpdates).map(file),
		f => ({ type: 'game', id: 1, dataSource: 'RAWGAPI', lastUpdate: lastUpdates[f.path] }),
		[MediaType.Game],
		{ olderThanDays: 30 },
		new Date('2026-12-27T12:00:00.000Z'),
	);

	expect(targets.map(t => t.file.path).sort()).toEqual(['broken.md', 'exactly 30.md', 'none.md', 'old.md']);
});

test('parseOlderThanDays takes positive whole numbers, blank for no filter, and rejects the rest', () => {
	expect(parseOlderThanDays(' 30 ')).toEqual(ok(30));
	expect(parseOlderThanDays('  ')).toEqual(ok(undefined));
	for (const text of ['0', '-3', '1.5', '30d', 'true']) {
		expect(parseOlderThanDays(text).ok).toBe(false);
	}
});

test('the report names the filters in use', () => {
	const result = { entries: [], total: 0, ok: 0, skipped: 0, errors: 0, cancelled: 0 } as never;
	const report = formatBulkUpdateReport(result, { mediaTypes: [MediaType.Game], dryRun: true, folder: 'Games', olderThanDays: 30 }, new Date());
	expect(report).toContain('- Folder: Games\n- Last update: at least 30 days ago, or unknown\n');
});

test('describeNoteUpdate lists what changed, or says the note is up to date', () => {
	expect(describeNoteUpdate(summary())).toBe('up to date');
	const changes = summary({
		changed: true,
		updated: ['onlineRating', 'lastUpdate'],
		added: ['bggRank'],
		removed: ['rating'],
		// toNoteUpdateSummary has already dropped the lastUpdate stamp from the changes
		changes: [
			{ key: 'onlineRating', kind: 'updated', before: 8.1, after: 8.4 },
			{ key: 'bggRank', kind: 'added', after: 12 },
			{ key: 'rating', kind: 'removed', before: 8 },
		],
	});
	expect(describeNoteUpdate(changes)).toBe('updated: onlineRating; added: bggRank; removed: rating');
});

function createHelper(updates: string[]): BulkUpdateHelper {
	return new BulkUpdateHelper({
		apiManager: {
			getApiByName: () => undefined,
			queryDetailedInfoById: async (id: string, dataSource: string) => {
				if (dataSource === 'BoardGameGeekAPI') {
					return err({ kind: MDBErrorKind.Network, message: 'down', userMessage: 'BGG is down.' });
				}
				return ok({ id, dataSource });
			},
		},
		fileHelper: {
			updateNoteMerging: async (target: TFile, _model: unknown, options: { dryRun?: boolean }) => {
				updates.push(`${target.path}${options.dryRun ? ' (dry)' : ''}`);
				return ok(
					target.path.includes('Arrival')
						? summary({ changed: true, updated: ['onlineRating'], changes: [{ key: 'onlineRating', kind: 'updated', before: 7.9, after: 8.1 }] })
						: summary(),
				);
			},
		},
	} as never);
}

test('a bulk update runs every resolvable note, skips the rest and records api failures per note', async () => {
	const updates: string[] = [];
	const helper = createHelper(updates);
	const targets = selectBulkUpdateTargets(files, frontmatterOf, [MediaType.Movie, MediaType.BoardGame, MediaType.ComicManga]);

	const result = await helper.run(targets, { mediaTypes: [MediaType.Movie], dryRun: true });

	expect(updates.sort()).toEqual(['Manga/Berserk.md (dry)', 'Movies/Arrival.md (dry)']);
	expect(result).toMatchObject({ total: 5, ok: 2, skipped: 2, errors: 1, cancelled: 0 });

	const report = formatBulkUpdateReport(result, { mediaTypes: [MediaType.Movie, MediaType.BoardGame], dryRun: true }, new Date(2026, 11, 26, 10, 0, 0));
	expect(report.startsWith('# Bulk update preview 12-26-2026 10-0-0\n\n- Media types: movie, boardgame')).toBe(true);
	expect(report).toContain('Would change: 1, up to date: 1');
	expect(report).toContain('updated: onlineRating');
	expect(report).toContain('no id in frontmatter');
	expect(report).toContain('BGG is down.');
	// the before / after table, only for the note that changes
	expect(report).toContain('## Changes\n\n### [[Movies/Arrival.md]]');
	expect(report).toMatch(/\| onlineRating +\| 7\.9 +\| 8\.1 +\|/);
	expect(report).not.toContain('### [[Manga/Berserk.md]]');
});

test('formatReportValue keeps report cells short and on one line, and escapes table pipes', () => {
	expect(formatReportValue(undefined)).toBe('–');
	expect(formatReportValue('')).toBe('–');
	expect(formatReportValue([])).toBe('–');
	expect(formatReportValue(['Drama', 'Sci-Fi'])).toBe('Drama, Sci-Fi');
	expect(formatReportValue(false)).toBe('false');
	expect(formatReportValue('[[Denis Villeneuve|Villeneuve]]')).toBe('[[Denis Villeneuve\\|Villeneuve]]');
	expect(formatReportValue('line one\nline two')).toBe('line one line two');

	const long = formatReportValue('x'.repeat(200));
	expect(long).toHaveLength(80);
	expect(long.endsWith('…')).toBe(true);
});

test('a cancelled bulk update stops starting notes and reports the rest as cancelled', async () => {
	const updates: string[] = [];
	const helper = createHelper(updates);
	// one data source, so the notes run one after the other and the abort lands between them
	const targets = selectBulkUpdateTargets(files, frontmatterOf, [MediaType.Movie]).filter(t => t.dataSource === 'TMDBMovieAPI');
	const controller = new AbortController();

	const result = await helper.run(
		targets,
		{ mediaTypes: [MediaType.Movie], dryRun: false },
		{
			signal: controller.signal,
			onProgress: progress => {
				if (progress.done === 1) {
					controller.abort();
				}
			},
		},
	);

	expect(updates).toEqual(['Movies/Arrival.md']);
	expect(result.entries.map(e => e.status)).toEqual([OutcomeStatus.Ok, OutcomeStatus.Cancelled]);
});

test('getSelectableFields offers the api fields of the chosen types, without identity, stamp and userData fields', () => {
	const properties: Record<string, { property: string; locked?: boolean }[]> = {
		movie: [{ property: 'id', locked: true }, { property: 'title' }, { property: 'onlineRating' }, { property: 'watched' }, { property: 'lastUpdate' }],
		boardgame: [{ property: 'title' }, { property: 'complexityRating' }, { property: 'played' }],
	};
	const userData: Record<string, string[]> = { movie: ['watched'], boardgame: ['played'] };

	const fields = getSelectableFields(
		[MediaType.Movie, MediaType.BoardGame],
		type => properties[type] ?? [],
		type => userData[type] ?? [],
	);

	// lastUpdate has no locked flag here, as in settings saved by older versions, and is still left out
	expect(fields).toEqual(['complexityRating', 'onlineRating', 'title']);
});

test('the bulk update mode picks the file helper operation and the report states the mode', async () => {
	const calls: string[] = [];
	const helper = new BulkUpdateHelper({
		apiManager: { getApiByName: () => undefined, queryDetailedInfoById: async (id: string, dataSource: string) => ok({ id, dataSource }) },
		fileHelper: {
			updateNoteMerging: async (target: TFile, _model: unknown, options: { onlyProperties?: string[] }) => {
				calls.push(`merge ${target.path} ${options.onlyProperties?.join(',') ?? 'all'}`);
				return ok(summary());
			},
			recreateNoteInPlace: async (target: TFile) => {
				calls.push(`recreate ${target.path}`);
				return ok(summary());
			},
		},
	} as never);
	const targets = selectBulkUpdateTargets(files, frontmatterOf, [MediaType.BoardGame]);

	await helper.run(targets, { mediaTypes: [MediaType.BoardGame], dryRun: false, mode: BulkUpdateMode.Fields, fields: ['bggRank', 'onlineRating'] });
	const recreate = { mediaTypes: [MediaType.BoardGame], dryRun: false, mode: BulkUpdateMode.Recreate };
	const result = await helper.run(targets, recreate);
	await helper.run(targets, { mediaTypes: [MediaType.BoardGame], dryRun: true });

	expect(calls).toEqual(['merge Games/Catan.md bggRank,onlineRating', 'recreate Games/Catan.md', 'merge Games/Catan.md all']);
	expect(formatBulkUpdateReport(result, recreate, new Date())).toContain('- Mode: recreate from template');
	expect(formatBulkUpdateReport(result, { mediaTypes: [MediaType.BoardGame], dryRun: true, mode: BulkUpdateMode.Fields, fields: ['bggRank'] }, new Date())).toContain(
		'- Mode: selected fields only (bggRank)\n- Dry run: nothing was written',
	);
});

test('a bulk update over a batch capable api fetches the entries in chunks instead of one request per note', async () => {
	const requests: string[][] = [];
	const games = Array.from({ length: 5 }, (_, i) => file(`Games/Game ${i}.md`));
	const frontmatter = new Map(games.map((game, i) => [game.path, { type: 'boardgame', id: String(100 + i), dataSource: 'BoardGameGeekAPI' }]));
	const batchApi = {
		maxIdsPerRequest: 2,
		getByIds: async (ids: string[]) => {
			requests.push(ids);
			// 103 is unknown to the api
			return ok(new Map(ids.filter(id => id !== '103').map(id => [id, { id }])));
		},
	};
	const helper = new BulkUpdateHelper({
		apiManager: {
			getApiByName: () => batchApi,
			queryDetailedInfoById: async () => {
				throw new Error('a batch capable api is never queried one id at a time');
			},
		},
		fileHelper: { updateNoteMerging: async () => ok(summary()) },
	} as never);

	const targets = selectBulkUpdateTargets(games, f => frontmatter.get(f.path), [MediaType.BoardGame]);
	const result = await helper.run(targets, { mediaTypes: [MediaType.BoardGame], dryRun: true });

	expect(requests).toEqual([['100', '101'], ['102', '103'], ['104']]);
	expect(result).toMatchObject({ ok: 4, errors: 1 });
	const missing = result.entries[3];
	expect(missing.status === OutcomeStatus.Error && missing.error.userMessage).toBe('No entry found for id 103.');
});
