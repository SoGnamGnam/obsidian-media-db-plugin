import { expect, test } from 'bun:test';
import { CliHelper, formatApiList, parseFormat, renderCliResult, wrapCliCommand } from 'packages/obsidian/src/utils/CliHelper';
import { MDBErrorKind } from 'packages/obsidian/src/utils/MDBError';
import { MediaType } from 'packages/obsidian/src/utils/MediaType';
import { err, ok } from 'packages/obsidian/src/utils/result';

const apiError = err({ kind: MDBErrorKind.Api, message: 'internal detail', userMessage: 'BGG is down.' });

test('parseFormat defaults to text and rejects unknown formats', () => {
	expect(parseFormat({})).toEqual(ok('text'));
	expect(parseFormat({ format: 'json' })).toEqual(ok('json'));
	expect(parseFormat({ format: 'yaml' }).ok).toBe(false);
});

test('renderCliResult prints text, or an { ok, data } / { ok, error } json envelope with the user message', () => {
	const output = ok({ data: [1, 2], text: 'two items' });

	expect(renderCliResult('text', output)).toBe('two items');
	expect(JSON.parse(renderCliResult('json', output))).toEqual({ ok: true, data: [1, 2] });
	expect(renderCliResult('text', apiError)).toBe('Error (Api): BGG is down.');
	expect(JSON.parse(renderCliResult('json', apiError))).toEqual({ ok: false, error: { kind: 'Api', message: 'BGG is down.' } });
});

test('wrapCliCommand turns a throwing command into an error output instead of a rejected promise', async () => {
	const handler = wrapCliCommand(() => {
		throw new Error('kaput');
	});

	expect(await handler({})).toBe('Error (Unexpected): Unexpected error: kaput');
	expect(JSON.parse(await handler({ format: 'json' }))).toMatchObject({ ok: false, error: { kind: 'Unexpected' } });
});

test('wrapCliCommand answers an invalid format with a json error, without running the command', async () => {
	let ran = false;
	const handler = wrapCliCommand(() => {
		ran = true;
		return ok({ data: null, text: '' });
	});

	expect(JSON.parse(await handler({ format: 'xml' }))).toMatchObject({ ok: false, error: { kind: 'Validation' } });
	expect(ran).toBe(false);
});

test('formatApiList shows the status and marks the media types turned off', () => {
	const table = formatApiList([
		{ name: 'TMDBMovieAPI', enabled: true, mediaTypes: [MediaType.Movie], disabledMediaTypes: [] },
		{ name: 'OpenLibraryAPI', enabled: false, mediaTypes: [MediaType.Book, MediaType.ComicManga], disabledMediaTypes: [MediaType.ComicManga] },
	]);

	expect(table).toMatch(/\| TMDBMovieAPI +\| enabled +\| movie +\|/);
	expect(table).toMatch(/\| OpenLibraryAPI +\| disabled +\| book, comicManga \(off\) +\|/);
});

test('CliHelper registers the commands under the plugin id, and nothing where the app has no cli', () => {
	const registered: string[] = [];
	const plugin = {
		manifest: { id: 'obsidian-media-db-plugin' },
		apiManager: { apis: [] },
		registerCliHandler: (command: string) => void registered.push(command),
	};

	new CliHelper(plugin as never).register();
	expect(registered).toEqual(['apis', 'search', 'create', 'update', 'import', 'sync', 'import-missing', 'bulk', 'backlog'].map(action => `obsidian-media-db-plugin:${action}`));

	// an app older than 1.12.2 has no registerCliHandler
	expect(() => new CliHelper({ manifest: { id: 'x' } } as never).register()).not.toThrow();
});

test('the apis command lists every api, disabled ones included, and never their keys', () => {
	const plugin = {
		apiManager: {
			apis: [
				{ apiName: 'BoardGameGeekAPI', types: [MediaType.BoardGame], isEnabled: () => true, getDisabledMediaTypes: () => [] },
				{ apiName: 'OMDbAPI', types: [MediaType.Movie, MediaType.Series], isEnabled: () => false, getDisabledMediaTypes: () => [MediaType.Series] },
			],
		},
	};

	const { data } = new CliHelper(plugin as never).listApis();

	expect(data).toEqual([
		{ name: 'BoardGameGeekAPI', enabled: true, mediaTypes: ['boardgame'], disabledMediaTypes: [] },
		{ name: 'OMDbAPI', enabled: false, mediaTypes: ['movie', 'series'], disabledMediaTypes: ['series'] },
	]);
});
