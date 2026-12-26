import { expect, test } from 'bun:test';
import type { TFile } from 'obsidian';
import { BulkUpdateHelper, describeNoteUpdate, formatBulkUpdateReport, selectBulkUpdateTargets } from 'packages/obsidian/src/utils/BulkUpdateHelper';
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

const summary = (overrides: Partial<NoteUpdateSummary> = {}): NoteUpdateSummary => ({ updated: [], added: [], removed: [], preserved: [], changed: false, ...overrides });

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

test('describeNoteUpdate lists what changed, or says the note is up to date', () => {
	expect(describeNoteUpdate(summary())).toBe('up to date');
	expect(describeNoteUpdate(summary({ changed: true, updated: ['onlineRating', 'lastUpdate'], added: ['bggRank'], removed: ['rating'] }))).toBe(
		'updated: onlineRating, lastUpdate; added: bggRank; migrated: rating',
	);
});

function createHelper(updates: string[]): BulkUpdateHelper {
	return new BulkUpdateHelper({
		apiManager: {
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
				return ok(target.path.includes('Arrival') ? summary({ changed: true, updated: ['onlineRating'] }) : summary());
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
