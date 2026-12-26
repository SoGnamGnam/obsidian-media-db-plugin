import { expect, test } from 'bun:test';
import { TFile, TFolder } from 'obsidian';
import type { FolderImportOptions } from 'packages/obsidian/src/utils/FolderImport';
import { FolderImporter, formatFolderImportReport, normalizeTitle, pickExactTitleMatch, selectImportSources } from 'packages/obsidian/src/utils/FolderImport';
import { err, ok, OutcomeStatus } from 'packages/obsidian/src/utils/result';

const result = (id: string, title: string, year = '', englishTitle = ''): { id: string; title: string; englishTitle: string; year: string } => ({ id, title, englishTitle, year });
const md = (path: string): TFile => Object.assign(new TFile(), { path, extension: path.split('.').pop() });

test('normalizeTitle ignores case, accents, punctuation and spacing', () => {
	expect(normalizeTitle('  Amélie  ')).toBe(normalizeTitle('amelie'));
	expect(normalizeTitle('Brass: Birmingham')).toBe('brass birmingham');
	expect(normalizeTitle('Pride & Prejudice')).toBe(normalizeTitle('Pride and Prejudice'));
	expect(normalizeTitle('Spider-Man')).toBe('spider man');
});

test('pickExactTitleMatch takes the single exact title, also through the English title', () => {
	const results = [result('1', 'The Arrival', '1996'), result('2', 'Arrival', '2016'), result('3', 'Arrivals', '2020')];
	expect(pickExactTitleMatch(results, 'arrival')).toEqual(ok(results[1]));

	const translated = [result('7', 'Le fabuleux destin d’Amélie Poulain', '2001', 'Amélie')];
	expect(pickExactTitleMatch(translated, 'Amelie')).toEqual(ok(translated[0]));
});

test('pickExactTitleMatch breaks a tie by year, and otherwise names the candidates', () => {
	const results = [result('329865', 'Arrival', '2016'), result('472349', 'Arrival', '2016'), result('696430', 'Arrival', '2018')];

	expect(pickExactTitleMatch(results, 'Arrival', '2018')).toEqual(ok(results[2]));
	expect(pickExactTitleMatch(results, 'Arrival', '2016')).toEqual(
		err('3 results titled "Arrival" (none or several from 2016): Arrival (2016, id 329865); Arrival (2016, id 472349); Arrival (2018, id 696430). Import it by id.'),
	);
	expect(pickExactTitleMatch(results, 'Arrival')).toEqual(expect.objectContaining({ ok: false }));
});

test('pickExactTitleMatch lists at most five candidates, those from the note year first', () => {
	const results = Array.from({ length: 8 }, (_, i) => result(String(i), 'Arrival', i < 2 ? '2016' : String(2000 + i)));

	const message = pickExactTitleMatch([...results].reverse(), 'Arrival', '2016');

	expect(!message.ok && message.error).toStartWith('8 results titled "Arrival" (none or several from 2016): Arrival (2016, id 1); Arrival (2016, id 0); Arrival (2007');
	expect(!message.ok && message.error).toEndWith(' and 3 more. Import it by id.');
});

test('pickExactTitleMatch never settles for a near match', () => {
	expect(pickExactTitleMatch([result('1', 'Arrivals', '2020'), result('2', 'The Arrival', '1996')], 'Arrival')).toEqual(
		err('No result titled exactly "Arrival" among 2. Closest: Arrivals (2020); The Arrival (1996).'),
	);
	expect(pickExactTitleMatch([], 'Arrival')).toEqual(err('No results for "Arrival".'));
});

const folder = Object.assign(new TFolder(), {
	path: 'Inbox',
	children: [md('Inbox/b.md'), md('Inbox/a.md'), md('Inbox/no-title.md'), md('Inbox/already.md'), md('Inbox/cover.png'), Object.assign(new TFolder(), { path: 'Inbox/sub' })],
});
const frontmatter: Record<string, Record<string, unknown>> = {
	'Inbox/a.md': { title: 'Arrival', year: 2016 },
	'Inbox/b.md': { title: 'Dune' },
	'Inbox/no-title.md': { tags: ['film'] },
	'Inbox/already.md': { title: 'Brazil', type: 'movie', id: '68', dataSource: 'TMDBMovieAPI' },
};

test('selectImportSources takes the markdown notes of the folder only, and keeps the ones it cannot import with a reason', () => {
	const sources = selectImportSources(folder, file => frontmatter[file.path], 'title');

	expect(sources.map(source => [source.file.path, source.lookupValue, source.year, source.skipReason])).toEqual([
		['Inbox/a.md', 'Arrival', '2016', undefined],
		['Inbox/already.md', 'Brazil', undefined, 'already a Media DB note'],
		['Inbox/b.md', 'Dune', undefined, undefined],
		['Inbox/no-title.md', undefined, undefined, 'no title in frontmatter'],
	]);
});

interface ImportMocks {
	existing: Record<string, TFile>;
	created: { path: string; overwriteConfirmed?: boolean; attachFile?: TFile }[];
	merged: string[];
}

function createImporter(mocks: ImportMocks): FolderImporter {
	const searchResults: Record<string, unknown[]> = {
		Arrival: [result('329865', 'Arrival', '2016'), result('10547', 'The Arrival', '1996')],
		Dune: [result('438631', 'Dune', '2021'), result('841', 'Dune', '1984')],
	};
	return new FolderImporter({
		apiManager: {
			query: async (title: string) => ok({ items: searchResults[title] ?? [], warnings: [] }),
			queryDetailedInfoById: async (id: string) => ok({ id, title: id === '329865' ? 'Arrival' : 'Dune', year: id === '329865' ? '2016' : '1984' }),
		},
		fileHelper: {
			resolveNoteTarget: async (model: { title: string; year: string }) => {
				const path = `Movies/${model.title} (${model.year}).md`;
				return ok({ path, existing: mocks.existing[path] });
			},
			createMediaDbNoteFromModel: async (model: { title: string; year: string }, options: { overwriteConfirmed?: boolean; attachFile?: TFile }) => {
				const path = `Movies/${model.title} (${model.year}).md`;
				mocks.created.push({ path, overwriteConfirmed: options.overwriteConfirmed, attachFile: options.attachFile });
				return ok(md(path));
			},
			updateNoteMerging: async (file: TFile) => {
				mocks.merged.push(file.path);
				return ok({ changed: true });
			},
		},
	} as never);
}

const options = (overrides: Partial<FolderImportOptions> = {}): FolderImportOptions => ({
	api: 'TMDBMovieAPI',
	lookup: 'title',
	field: 'title',
	append: false,
	onExisting: 'error',
	dryRun: false,
	...overrides,
});

test('an import creates a note per exact match and reports ambiguous titles instead of guessing', async () => {
	const mocks: ImportMocks = { existing: {}, created: [], merged: [] };
	const importer = createImporter(mocks);
	const sources = selectImportSources(folder, file => frontmatter[file.path], 'title');

	const run = await importer.run(sources, options({ append: true }));

	expect(mocks.created).toEqual([{ path: 'Movies/Arrival (2016).md', overwriteConfirmed: false, attachFile: sources[0].file }]);
	expect(run).toMatchObject({ ok: 1, skipped: 2, errors: 1 });
	const dune = run.entries[2];
	expect(dune.status === OutcomeStatus.Error && dune.error.userMessage).toStartWith('2 results titled "Dune": Dune (2021, id 438631); Dune (1984, id 841)');

	const report = formatFolderImportReport(run, 'Inbox', options(), new Date(2026, 11, 26, 9, 0, 0));
	expect(report).toContain('created: [[Movies/Arrival (2016).md]] (Arrival, 2016, id 329865)');
	expect(report).toContain('- Existing notes: left alone, reported as errors');
});

test('an import leaves an existing note alone unless told to merge or overwrite, and a dry run writes nothing', async () => {
	const existing = { 'Movies/Arrival (2016).md': md('Movies/Arrival (2016).md') };
	const arrival = selectImportSources(folder, file => frontmatter[file.path], 'title').slice(0, 1);

	const refusing: ImportMocks = { existing, created: [], merged: [] };
	const refused = await createImporter(refusing).run(arrival, options());
	expect(refused.entries[0].status === OutcomeStatus.Error && refused.entries[0].error.userMessage).toBe(
		'A note already exists at Movies/Arrival (2016).md. Pass merge or overwrite.',
	);
	expect(refusing.created).toEqual([]);

	const merging: ImportMocks = { existing, created: [], merged: [] };
	const merged = await createImporter(merging).run(arrival, options({ onExisting: 'merge' }));
	expect(merging.merged).toEqual(['Movies/Arrival (2016).md']);
	expect(merged.entries[0].status === OutcomeStatus.Ok && merged.entries[0].data.action).toBe('updated');

	const overwriting: ImportMocks = { existing, created: [], merged: [] };
	await createImporter(overwriting).run(arrival, options({ onExisting: 'overwrite' }));
	expect(overwriting.created[0]).toMatchObject({ overwriteConfirmed: true });

	const previewing: ImportMocks = { existing: {}, created: [], merged: [] };
	const preview = await createImporter(previewing).run(arrival, options({ dryRun: true }));
	expect(previewing.created).toEqual([]);
	expect(preview.entries[0].status === OutcomeStatus.Ok && preview.entries[0].data).toEqual({
		action: 'created',
		path: 'Movies/Arrival (2016).md',
		match: { id: '329865', title: 'Arrival', year: '2016' },
	});
});

test('an id lookup skips the search', async () => {
	const mocks: ImportMocks = { existing: {}, created: [], merged: [] };
	const importer = createImporter(mocks);
	const byId = selectImportSources(Object.assign(new TFolder(), { path: 'Inbox', children: [md('Inbox/x.md')] }), () => ({ tmdb: 329865 }), 'tmdb');

	const run = await importer.run(byId, options({ lookup: 'id', field: 'tmdb' }));

	expect(run.ok).toBe(1);
	expect(mocks.created.map(created => created.path)).toEqual(['Movies/Arrival (2016).md']);
});
