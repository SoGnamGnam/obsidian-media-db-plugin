import { expect, test } from 'bun:test';
import type { TFile } from 'obsidian';
import { TFolder } from 'obsidian';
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
