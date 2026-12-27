import { expect, test } from 'bun:test';
import { TFile, TFolder } from 'obsidian';
import { CliCommands, findApis, flagBool, flagList, parseMediaTypes, parseUpdateOptions } from 'packages/obsidian/src/utils/CliCommands';
import { BulkUpdateMode } from 'packages/obsidian/src/utils/BulkUpdateMode';
import type { NoteUpdateSummary } from 'packages/obsidian/src/utils/frontmatterMerge';
import { MediaType } from 'packages/obsidian/src/utils/MediaType';
import { ok, OutcomeStatus } from 'packages/obsidian/src/utils/result';

const summary = (overrides: Partial<NoteUpdateSummary> = {}): NoteUpdateSummary => ({
	updated: [],
	added: [],
	removed: [],
	preserved: [],
	changes: [],
	changed: false,
	...overrides,
});
const note = (path: string): TFile => Object.assign(new TFile(), { path });
const errorMessage = (result: { ok: boolean; error?: { userMessage?: string } }): string | undefined => (result.ok ? undefined : result.error?.userMessage);

test('flag helpers read booleans and comma lists the way the CLI passes them', () => {
	expect(flagBool({ 'dry-run': 'true' }, 'dry-run')).toBe(true);
	expect(flagBool({ 'dry-run': 'no' }, 'dry-run')).toBe(false);
	expect(flagBool({}, 'dry-run')).toBe(false);
	expect(flagList({ type: ' movie, ,series ' }, 'type')).toEqual(['movie', 'series']);
	expect(flagList({}, 'type')).toEqual([]);
});

test('parseMediaTypes is case insensitive, accepts manga and lists the valid types on a typo', () => {
	expect(parseMediaTypes(['Movie', 'manga'])).toEqual(ok([MediaType.Movie, MediaType.ComicManga]));
	const typo = parseMediaTypes(['moive']);
	expect(errorMessage(typo)).toStartWith('Unknown media type "moive". Use one of: boardgame,');
});

test('findApis matches api names case insensitively', () => {
	const apis = [{ apiName: 'BoardGameGeekAPI' }, { apiName: 'TMDBMovieAPI' }] as never[];
	expect(findApis(apis, ['tmdbmovieapi'])).toEqual(ok([apis[1]]));
	expect(errorMessage(findApis(apis, ['bgg']))).toBe('Unknown api "bgg". Use one of: BoardGameGeekAPI, TMDBMovieAPI.');
});

test('parseUpdateOptions defaults to merge and validates mode, fields and the recreate confirmation', () => {
	const types = [MediaType.Movie];
	const fields = ['onlineRating', 'plot'];

	expect(parseUpdateOptions({}, types, fields)).toEqual(ok({ mediaTypes: types, dryRun: false, mode: BulkUpdateMode.Merge, fields: undefined }));
	expect(parseUpdateOptions({ mode: 'fields', fields: 'onlineRating' }, types, fields)).toEqual(
		ok({ mediaTypes: types, dryRun: false, mode: BulkUpdateMode.Fields, fields: ['onlineRating'] }),
	);
	expect(errorMessage(parseUpdateOptions({ mode: 'fields' }, types, fields))).toBe('mode=fields needs fields=<a,b,...>.');
	expect(errorMessage(parseUpdateOptions({ mode: 'fields', fields: 'rating' }, types, fields))).toBe('Unknown fields: rating. Available: onlineRating, plot.');
	expect(errorMessage(parseUpdateOptions({ mode: 'replace' }, types, fields))).toStartWith('Unknown mode "replace"');

	// recreate is destructive: it needs overwrite, unless it only previews
	expect(errorMessage(parseUpdateOptions({ mode: 'recreate' }, types, fields))).toStartWith('mode=recreate replaces the note body');
	expect(parseUpdateOptions({ mode: 'recreate', overwrite: 'true' }, types, fields).ok).toBe(true);
	expect(parseUpdateOptions({ mode: 'recreate', 'dry-run': 'true' }, types, fields).ok).toBe(true);
});

interface CreateMocks {
	existing?: TFile;
	created: { overwriteConfirmed?: boolean; openNote?: boolean }[];
	merged: string[];
}

function createCommands(mocks: CreateMocks): CliCommands {
	return new CliCommands({
		apiManager: {
			apis: [{ apiName: 'TMDBMovieAPI' }],
			queryDetailedInfoById: async (id: string) => ok({ id, title: 'Arrival' }),
		},
		fileHelper: {
			resolveNoteTarget: async () => ok({ path: 'Movies/Arrival (2016).md', existing: mocks.existing }),
			createMediaDbNoteFromModel: async (_model: unknown, options: { overwriteConfirmed?: boolean; openNote?: boolean }) => {
				mocks.created.push(options);
				return ok(note('Movies/Arrival (2016).md'));
			},
			updateNoteMerging: async (file: TFile) => {
				mocks.merged.push(file.path);
				return ok(summary({ changed: true, changes: [{ key: 'onlineRating', kind: 'updated', before: 7.9, after: 8.1 }] }));
			},
		},
	} as never);
}

test('create writes a new note, and never touches an existing one without overwrite or merge', async () => {
	const fresh: CreateMocks = { created: [], merged: [] };
	const created = await createCommands(fresh).create({ api: 'tmdbmovieapi', id: '329865' });
	expect(created.ok && created.value.data).toEqual({ action: 'created', path: 'Movies/Arrival (2016).md' });
	expect(fresh.created).toEqual([{ attachTemplate: true, openNote: false, overwriteConfirmed: false } as never]);

	const existing: CreateMocks = { existing: note('Movies/Arrival (2016).md'), created: [], merged: [] };
	const refused = await createCommands(existing).create({ api: 'TMDBMovieAPI', id: '329865' });
	expect(errorMessage(refused)).toBe('A note already exists at Movies/Arrival (2016).md. Pass merge to refresh it, keeping your edits, or overwrite to replace it.');
	expect(existing.created).toEqual([]);
	expect(existing.merged).toEqual([]);
});

test('create with merge refreshes the existing note, with overwrite replaces it, and refuses both at once', async () => {
	const merging: CreateMocks = { existing: note('Movies/Arrival (2016).md'), created: [], merged: [] };
	const merged = await createCommands(merging).create({ api: 'TMDBMovieAPI', id: '329865', merge: 'true' });
	expect(merged.ok && merged.value.text).toBe('Updated Movies/Arrival (2016).md: updated: onlineRating');
	expect(merging.created).toEqual([]);

	const overwriting: CreateMocks = { existing: note('Movies/Arrival (2016).md'), created: [], merged: [] };
	const overwritten = await createCommands(overwriting).create({ api: 'TMDBMovieAPI', id: '329865', overwrite: 'true', open: 'true' });
	expect(overwritten.ok && overwritten.value.data).toEqual({ action: 'overwritten', path: 'Movies/Arrival (2016).md' });
	expect(overwriting.created[0]).toMatchObject({ overwriteConfirmed: true, openNote: true });

	const both = await createCommands({ created: [], merged: [] }).create({ api: 'TMDBMovieAPI', id: '1', overwrite: 'true', merge: 'true' });
	expect(both.ok).toBe(false);
});

function updateCommands(frontmatter: Record<string, unknown> | undefined, runs: unknown[]): CliCommands {
	const file = note('Movies/Arrival (2016).md');
	return new CliCommands({
		app: {
			vault: { getAbstractFileByPath: (path: string) => (path === file.path ? file : null) },
			metadataCache: { getFileCache: () => (frontmatter ? { frontmatter } : null) },
		},
		bulkUpdateHelper: {
			getSelectableFields: () => ['onlineRating'],
			run: async (targets: { file: TFile }[], options: unknown) => {
				runs.push(options);
				return {
					entries: [
						{
							item: targets[0],
							status: OutcomeStatus.Ok,
							data: summary({ changed: true, changes: [{ key: 'onlineRating', kind: 'updated', before: 7.9, after: 8.1 }] }),
						},
					],
				};
			},
		},
	} as never);
}

test('update resolves the note by path, with or without .md, and runs it through the bulk update engine', async () => {
	const runs: unknown[] = [];
	const commands = updateCommands({ type: 'movie', id: '329865', dataSource: 'TMDBMovieAPI' }, runs);

	const result = await commands.update({ path: 'Movies/Arrival (2016)', 'dry-run': 'true' });

	expect(runs).toEqual([{ mediaTypes: [MediaType.Movie], dryRun: true, mode: BulkUpdateMode.Merge, fields: undefined }]);
	expect(result.ok && result.value.text).toStartWith('Would update Movies/Arrival (2016).md: updated: onlineRating\n\n| field');
	expect(result.ok && result.value.data).toMatchObject({
		path: 'Movies/Arrival (2016).md',
		changed: true,
		dryRun: true,
		changes: [{ field: 'onlineRating', before: 7.9, after: 8.1 }],
	});
});

test('update explains why a note cannot be updated instead of running it', async () => {
	const runs: unknown[] = [];

	expect(errorMessage(await updateCommands(undefined, runs).update({ path: 'Nope.md' }))).toBe('No note at Nope.md.');
	expect(errorMessage(await updateCommands({ tags: ['daily'] }, runs).update({ path: 'Movies/Arrival (2016).md' }))).toBe(
		'Movies/Arrival (2016).md is not a Media DB note (no known type in its frontmatter).',
	);
	expect(errorMessage(await updateCommands({ type: 'movie', id: '1' }, runs).update({ path: 'Movies/Arrival (2016).md' }))).toBe(
		'Movies/Arrival (2016).md cannot be updated: no dataSource in frontmatter.',
	);
	expect(runs).toEqual([]);
});

test('search queries the enabled apis serving the types, filters the results and marks the ones already in the vault', async () => {
	const queried: string[][] = [];
	const model = (type: MediaType, id: string, title: string): unknown => ({ id, title, year: '2016', dataSource: 'TMDBMovieAPI', type, getMediaType: () => type });
	const movieApi = { apiName: 'TMDBMovieAPI', isEnabled: () => true, hasTypeOverlap: (types: MediaType[]) => types.includes(MediaType.Movie) };
	const bookApi = { apiName: 'GoogleBooksAPI', isEnabled: () => true, hasTypeOverlap: (types: MediaType[]) => types.includes(MediaType.Book) };
	const commands = new CliCommands({
		apiManager: {
			apis: [movieApi, bookApi],
			getEnabledApis: () => [movieApi, bookApi],
			query: async (_query: string, apis: string[]) => {
				queried.push(apis);
				return ok({ items: [model(MediaType.Movie, '329865', 'Arrival'), model(MediaType.Series, '1', 'Arrival: the series')], warnings: [] });
			},
		},
		vaultMediaIndex: { build: () => undefined, find: (item: { id: string }) => (item.id === '329865' ? { file: note('Movies/Arrival (2016).md') } : undefined) },
	} as never);

	const result = await commands.search({ query: 'Arrival', type: 'movie' });

	expect(queried).toEqual([['TMDBMovieAPI']]);
	expect(result.ok && result.value.data).toEqual({
		items: [{ api: 'TMDBMovieAPI', id: '329865', type: MediaType.Movie, title: 'Arrival', year: '2016', note: 'Movies/Arrival (2016).md' }],
		warnings: [],
	});
	expect(errorMessage(await commands.search({ query: 'Arrival', api: 'nope' }))).toStartWith('Unknown api "nope"');
	expect((await commands.search({})).ok).toBe(false);
});

test('bulk passes the folder and older-than filters on, and refuses bad ones instead of updating everything', async () => {
	const received: unknown[] = [];
	const folder = Object.assign(new TFolder(), { path: 'Media/Games' });
	const commands = new CliCommands({
		app: { vault: { getAbstractFileByPath: (path: string) => (path === folder.path ? folder : null) } },
		bulkUpdateHelper: {
			getSelectableFields: () => [],
			findTargets: (_types: MediaType[], filters: { folder?: string; olderThanDays?: number }) => {
				received.push([filters.folder, filters.olderThanDays]);
				return [];
			},
			run: async () => ({ entries: [], total: 0, ok: 0, skipped: 0, errors: 0, cancelled: 0 }),
		},
	} as never);

	expect((await commands.bulk({ folder: 'Media/Games', 'older-than': '30', 'dry-run': 'true' })).ok).toBe(true);
	expect(received).toEqual([['Media/Games', 30]]);

	expect(errorMessage(await commands.bulk({ folder: 'Nope' }))).toBe('No folder at Nope.');
	expect(errorMessage(await commands.bulk({ folder: '' }))).toBe('Missing folder=<value>.');
	expect(errorMessage(await commands.bulk({ 'older-than': 'true' }))).toStartWith('"true" is not a number of days');
	expect(errorMessage(await commands.bulk({ 'older-than': '' }))).toBe('Missing older-than=<value>.');
	expect(received).toHaveLength(1);
});
