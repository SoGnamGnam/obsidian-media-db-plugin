import { expect, test } from 'bun:test';
import type { TFile } from 'obsidian';
import { TFolder } from 'obsidian';
import { GameModel } from 'packages/obsidian/src/models/GameModel';
import { MovieModel } from 'packages/obsidian/src/models/MovieModel';
import { PropertyMappingOption } from 'packages/obsidian/src/settings/PropertyMapping';
import { MediaDbFileHelper } from 'packages/obsidian/src/utils/MediaDbFileHelper';
import { MediaType } from 'packages/obsidian/src/utils/MediaType';

function createHelper(fileContent = '', frontmatter: Record<string, unknown> = {}): MediaDbFileHelper {
	return new MediaDbFileHelper({
		app: {
			metadataCache: {
				getFileCache: () => ({ frontmatter }),
			},
			vault: {
				read: async () => fileContent,
			},
		},
	} as never);
}

test('getMetaDataFromFileContent parses frontmatter and ignores body-only files', () => {
	const helper = createHelper();

	expect(helper.getMetaDataFromFileContent('---\ntitle: Arrival\nyear: 2016\nwatched: true\n---\nBody')).toEqual({
		title: 'Arrival',
		year: 2016,
		watched: true,
	});
	expect(helper.getMetaDataFromFileContent('Body only')).toEqual({});
});

test('attachTemplate merges template metadata behind existing metadata and appends template body', async () => {
	const helper = createHelper();

	const result = await helper.attachTemplate({ title: 'Arrival', id: '1' }, 'Existing\n', '---\ntitle: Template\nrating: 8\n---\nTemplate body');

	expect(result.fileMetadata).toEqual({ title: 'Arrival', rating: 8, id: '1' });
	expect(result.fileContent).toBe('Existing\n\nTemplate body');
});

test('attachTemplate handles a template with CRLF line endings', async () => {
	const helper = createHelper();

	const result = await helper.attachTemplate({ title: 'Arrival' }, '', '---\r\ntitle:\r\nwishlist: false\r\n---\r\nTemplate body\r\n');

	expect(result).toEqual({ fileMetadata: { title: 'Arrival', wishlist: false }, fileContent: '\nTemplate body\n' });
});

test('attachFile merges attached note metadata behind generated metadata and strips frontmatter', async () => {
	const helper = createHelper('---\ntitle: Old title\ncustom: keep\n---\nAttached body', { title: 'Old title', custom: 'keep' });
	const file = { path: 'old.md' } as TFile;

	const result = await helper.attachFile({ title: 'New title', id: '1' }, '', file);

	expect(result.fileMetadata).toEqual({ title: 'New title', custom: 'keep', id: '1' });
	expect(result.fileContent).toBe('Attached body');
});

test('getMetadataFromFileCache returns a clone instead of cache object reference', () => {
	const frontmatter = { title: 'Arrival', nested: { rating: 9 } };
	const helper = createHelper('', frontmatter);
	const metadata = helper.getMetadataFromFileCache({ path: 'movie.md' } as TFile);

	(metadata.nested as { rating: number }).rating = 1;

	expect(frontmatter.nested.rating).toBe(9);
});

test('updateNoteMerging rewrites api fields in place, keeps user fields and never recreates the file', async () => {
	const model = new MovieModel({ id: '550', title: 'Fight Club', year: '1999', dataSource: 'TMDBMovieAPI', onlineRating: 8.4 });
	const frontmatter: Record<string, unknown> = {
		id: '550',
		type: 'movie',
		dataSource: 'TMDBMovieAPI',
		title: 'Fight club',
		onlineRating: 8.1,
		personalRating: 10,
		watched: true,
		myNotes: 'keep me',
	};

	const properties = Object.keys(model.toMetaDataObject()).map(property => ({
		property,
		newProperty: '',
		mapping: PropertyMappingOption.Default,
		locked: false,
		wikilink: false,
	}));

	const helper = new MediaDbFileHelper({
		settings: { imageDownload: false, propertyMappingModels: [{ type: MediaType.Movie, properties }] },
		modelPropertyMapper: { convertObject: (obj: Record<string, unknown>) => obj },
		app: {
			metadataCache: { getFileCache: () => ({ frontmatter }) },
			fileManager: {
				processFrontMatter: async (_file: TFile, fn: (fm: Record<string, unknown>) => void) => fn(frontmatter),
			},
		},
	} as never);

	const result = await helper.updateNoteMerging({ path: 'Movies/Fight Club.md' } as TFile, model);

	expect(result.ok).toBe(true);
	expect(frontmatter.title).toBe('Fight Club');
	expect(frontmatter.onlineRating).toBe(8.4);
	// user owned fields survive the refresh, even though the api reseeds them with its defaults
	expect(frontmatter.personalRating).toBe(10);
	expect(frontmatter.watched).toBe(true);
	expect(frontmatter.myNotes).toBe('keep me');
	expect(typeof frontmatter.lastUpdate).toBe('string');
});

test('updateNoteMerging with dryRun reports the changes without touching the note or downloading images', async () => {
	const model = new MovieModel({ id: '550', title: 'Fight Club', year: '1999', dataSource: 'TMDBMovieAPI', onlineRating: 8.4 });
	const frontmatter: Record<string, unknown> = { id: '550', type: 'movie', dataSource: 'TMDBMovieAPI', title: 'Fight club', onlineRating: 8.1, myNotes: 'keep me' };
	const snapshot = structuredClone(frontmatter);

	const properties = Object.keys(model.toMetaDataObject()).map(property => ({
		property,
		newProperty: '',
		mapping: PropertyMappingOption.Default,
		locked: false,
		wikilink: false,
	}));

	let written = false;
	const helper = new MediaDbFileHelper({
		// imageDownload is on: a dry run must still not download anything
		settings: { imageDownload: true, propertyMappingModels: [{ type: MediaType.Movie, properties }] },
		modelPropertyMapper: { convertObject: (obj: Record<string, unknown>) => obj },
		app: {
			metadataCache: { getFileCache: () => ({ frontmatter }) },
			fileManager: {
				processFrontMatter: async () => {
					written = true;
				},
			},
		},
	} as never);

	const result = await helper.updateNoteMerging({ path: 'Movies/Fight Club.md' } as TFile, model, { dryRun: true });

	expect(result.ok).toBe(true);
	expect(result.ok && result.value.updated).toEqual(expect.arrayContaining(['title', 'onlineRating']));
	expect(result.ok && result.value.preserved).toContain('myNotes');
	expect(written).toBe(false);
	expect(frontmatter).toEqual(snapshot);
});

test('updateNoteMerging with dryRun compares the image against the local link a real run would write', async () => {
	const imageUrl = 'https://image.tmdb.org/poster.jpg';
	const model = new MovieModel({ id: '550', title: 'Fight Club', year: '1999', dataSource: 'TMDBMovieAPI', image: imageUrl });
	const frontmatter: Record<string, unknown> = { id: '550', type: 'movie', title: 'Fight Club', image: '[[images/movie_Fight Club (1999).jpg]]' };

	const properties = Object.keys(model.toMetaDataObject()).map(property => ({
		property,
		newProperty: '',
		mapping: PropertyMappingOption.Default,
		locked: false,
		wikilink: false,
	}));

	const helper = new MediaDbFileHelper({
		settings: { imageDownload: true, imageFolder: 'images', propertyMappingModels: [{ type: MediaType.Movie, properties }] },
		modelPropertyMapper: { convertObject: (obj: Record<string, unknown>) => obj },
		app: { metadataCache: { getFileCache: () => ({ frontmatter }) } },
	} as never);
	const file = { path: 'Movies/Fight Club.md' } as TFile;

	const unchanged = await helper.updateNoteMerging(file, model, { dryRun: true });
	expect(unchanged.ok && unchanged.value.updated).not.toContain('image');
	// the model must stay usable for a real run, which only downloads remote urls
	expect(model.image).toBe(imageUrl);

	frontmatter.image = '[[images/old.jpg]]';
	const changed = await helper.updateNoteMerging(file, model, { dryRun: true });
	expect(changed.ok && changed.value.updated).toContain('image');
});

test('updateNoteMerging leaves a note alone when only lastUpdate would change', async () => {
	const model = new MovieModel({ id: '550', title: 'Fight Club', year: '1999', dataSource: 'TMDBMovieAPI', onlineRating: 8.4 });
	const properties = Object.keys(model.toMetaDataObject()).map(property => ({
		property,
		newProperty: '',
		mapping: PropertyMappingOption.Default,
		locked: false,
		wikilink: false,
	}));
	// the note as an earlier refresh left it: same api values, older stamp
	const frontmatter: Record<string, unknown> = { ...model.toMetaDataObject(), lastUpdate: '2020-01-01T00:00:00.000Z', myNotes: 'keep me' };

	let writes = 0;
	const helper = new MediaDbFileHelper({
		settings: { imageDownload: false, propertyMappingModels: [{ type: MediaType.Movie, properties }] },
		modelPropertyMapper: { convertObject: (obj: Record<string, unknown>) => obj },
		app: {
			metadataCache: { getFileCache: () => ({ frontmatter }) },
			fileManager: {
				processFrontMatter: async () => {
					writes++;
				},
			},
		},
	} as never);
	const file = { path: 'Movies/Fight Club.md' } as TFile;

	const result = await helper.updateNoteMerging(file, model);
	expect(result.ok && result.value.changed).toBe(false);
	expect(writes).toBe(0);
	expect(frontmatter.lastUpdate).toBe('2020-01-01T00:00:00.000Z');

	// a real change still writes, and the stamp goes along with it
	frontmatter.onlineRating = 7;
	const changed = await helper.updateNoteMerging(file, model);
	expect(changed.ok && changed.value.changed).toBe(true);
	expect(writes).toBe(1);
});

test('createNote trashes the existing file without prompting again once the overwrite is confirmed', async () => {
	const trashed: string[] = [];
	const created: string[] = [];
	const folder = Object.assign(new TFolder(), { path: 'Movies' });

	const helper = new MediaDbFileHelper({
		app: {
			vault: {
				getAbstractFileByPath: (path: string) => ({ path }),
				create: async (path: string) => {
					created.push(path);
					return { path };
				},
			},
			fileManager: {
				trashFile: async (file: { path: string }) => {
					trashed.push(file.path);
				},
			},
		},
	} as never);

	// without the flag this would open a modal the mock never closes, and the test would time out
	const result = await helper.createNote('Fight Club', 'content', { folder, overwriteConfirmed: true, openNote: false });

	expect(result.ok).toBe(true);
	expect(trashed).toEqual(['Movies/Fight Club.md']);
	expect(created).toEqual(['Movies/Fight Club.md']);
});

function movieProperties(model: MovieModel): { property: string; newProperty: string; mapping: PropertyMappingOption; locked: boolean; wikilink: boolean }[] {
	return Object.keys(model.toMetaDataObject()).map(property => ({ property, newProperty: '', mapping: PropertyMappingOption.Default, locked: false, wikilink: false }));
}

test('updateNoteMerging with onlyProperties refreshes the chosen fields and leaves every other key alone', async () => {
	const model = new MovieModel({ id: '550', title: 'Fight Club', year: '1999', dataSource: 'TMDBMovieAPI', onlineRating: 8.4, plot: 'New plot' });
	const frontmatter: Record<string, unknown> = { id: '550', type: 'movie', dataSource: 'TMDBMovieAPI', title: 'Fight club', onlineRating: 8.1, plot: 'My own plot' };

	const helper = new MediaDbFileHelper({
		settings: { imageDownload: false, propertyMappingModels: [{ type: MediaType.Movie, properties: movieProperties(model) }] },
		modelPropertyMapper: { convertObject: (obj: Record<string, unknown>) => obj },
		app: {
			metadataCache: { getFileCache: () => ({ frontmatter }) },
			fileManager: { processFrontMatter: async (_file: TFile, fn: (fm: Record<string, unknown>) => void) => fn(frontmatter) },
		},
	} as never);

	const result = await helper.updateNoteMerging({ path: 'Movies/Fight Club.md' } as TFile, model, { onlyProperties: ['onlineRating'] });

	expect(result.ok && result.value.changes.map(change => change.key)).toEqual(['onlineRating']);
	expect(frontmatter.onlineRating).toBe(8.4);
	expect(frontmatter.title).toBe('Fight club');
	expect(frontmatter.plot).toBe('My own plot');
	// the fields the selection leaves out are not added either
	expect('genres' in frontmatter).toBe(false);
	expect(typeof frontmatter.lastUpdate).toBe('string');
});

function createRecreateHelper(apiModel: MovieModel | GameModel): { helper: MediaDbFileHelper; setContent: (content: string) => void; written: string[] } {
	let content = '';
	const written: string[] = [];
	const helper: MediaDbFileHelper = new MediaDbFileHelper({
		settings: {
			imageDownload: false,
			useDefaultFrontMatter: true,
			enableTemplaterIntegration: false,
			propertyMappingModels: [{ type: MediaType.Movie, properties: apiModel instanceof MovieModel ? movieProperties(apiModel) : [] }],
		},
		modelPropertyMapper: {
			convertObject: (obj: Record<string, unknown>) => Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined)),
			convertObjectBack: (obj: Record<string, unknown>) => obj,
		},
		mediaTypeManager: {
			createMediaTypeModelFromMediaType: (obj: object) => (apiModel instanceof MovieModel ? new MovieModel(obj) : new GameModel(obj)),
			getTemplate: async () => '## Template body',
		},
		app: {
			metadataCache: { getFileCache: () => ({ frontmatter: helper.getMetaDataFromFileContent(content) }) },
			vault: {
				read: async () => content,
				modify: async (_file: TFile, next: string) => {
					written.push(next);
				},
			},
		},
	} as never);
	return { helper, setContent: (next: string): void => void (content = next), written };
}

test('recreateNoteInPlace leaves a note alone when only the lastUpdate stamp would change', async () => {
	const apiModel = new MovieModel({ id: '550', title: 'Fight Club', year: '1999', dataSource: 'TMDBMovieAPI', onlineRating: 8.4 });
	const { helper, setContent, written } = createRecreateHelper(apiModel);
	const previous = new MovieModel({ ...apiModel, lastUpdate: '2020-01-01T00:00:00.000Z' });
	setContent(await helper.generateMediaDbNoteContents(previous, { attachTemplate: true }));

	const result = await helper.recreateNoteInPlace({ path: 'Movies/Fight Club.md' } as TFile, apiModel);

	expect(result.ok && result.value.changed).toBe(false);
	expect(written).toEqual([]);
});

test('recreateNoteInPlace regenerates body and frontmatter in place, keeping only the userData fields', async () => {
	const apiModel = new MovieModel({ id: '550', title: 'Fight Club', year: '1999', dataSource: 'TMDBMovieAPI', onlineRating: 8.4 });
	const { helper, setContent, written } = createRecreateHelper(apiModel);
	const previous = await helper.generateMediaDbNoteContents(
		new MovieModel({ ...apiModel, onlineRating: 8.1, userData: { watched: false, lastWatched: '', personalRating: 9 } }),
		{ attachTemplate: false },
	);
	setContent(previous.replace('---\n', '---\nmyNotes: hand written\n') + 'My own notes\nmore notes\n');
	const file = { path: 'Movies/Fight Club.md' } as TFile;

	const preview = await helper.recreateNoteInPlace(file, apiModel, { dryRun: true });
	expect(written).toEqual([]);
	expect(preview.ok && preview.value.changes).toEqual(
		expect.arrayContaining([
			{ key: 'onlineRating', kind: 'updated', before: 8.1, after: 8.4 },
			{ key: 'myNotes', kind: 'removed', before: 'hand written' },
			{ key: 'note body', kind: 'updated', before: '2 lines', after: '1 line' },
		]),
	);
	// a userData field the note already had is no change at all
	expect(preview.ok && preview.value.changes.some(change => change.key === 'personalRating')).toBe(false);

	const result = await helper.recreateNoteInPlace(file, apiModel);
	expect(result.ok && result.value.changed).toBe(true);
	expect(written).toHaveLength(1);
	expect(written[0]).toContain('personalRating: 9');
	expect(written[0]).toContain('onlineRating: 8.4');
	expect(written[0]).toContain('## Template body');
	expect(written[0]).not.toContain('My own notes');
	expect(written[0]).not.toContain('myNotes');
});

test('recreateNoteInPlace keeps the times to beat of a note when the api has none', async () => {
	const apiModel = new GameModel({ id: '5', title: 'Starfield', year: '2023', dataSource: 'RAWGAPI', playtime: 12 });
	const { helper, setContent, written } = createRecreateHelper(apiModel);
	setContent(await helper.generateMediaDbNoteContents(new GameModel({ ...apiModel, playtime: 11, ttb_main: 20 }), { attachTemplate: true }));

	const result = await helper.recreateNoteInPlace({ path: 'Games/Starfield.md' } as TFile, apiModel);

	expect(result.ok && result.value.changes).toEqual([{ key: 'playtime', kind: 'updated', before: 11, after: 12 }]);
	expect(written[0]).toContain('ttb_main: 20');
	expect(written[0]).not.toContain('ttb_extra');
});
