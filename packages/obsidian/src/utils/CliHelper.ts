import type { CliData, CliFlags, CliHandler } from 'obsidian';
import { Platform } from 'obsidian';
import type MediaDbPlugin from 'packages/obsidian/src/main';
import { CliCommands } from 'packages/obsidian/src/utils/CliCommands';
import { Logger } from 'packages/obsidian/src/utils/Logger';
import type { MDBError } from 'packages/obsidian/src/utils/MDBError';
import { MDBErrorKind, toMdbError } from 'packages/obsidian/src/utils/MDBError';
import type { MediaType } from 'packages/obsidian/src/utils/MediaType';
import type { Result } from 'packages/obsidian/src/utils/result';
import { err, ok } from 'packages/obsidian/src/utils/result';
import { markdownTable } from 'packages/obsidian/src/utils/Utils';

export type CliFormat = 'text' | 'json';

/** What a command produced: data for `format=json`, and the same thing as plain text for the default output. */
export interface CliOutput {
	data: unknown;
	text: string;
}

export type CliCommand = (params: CliData) => Promise<Result<CliOutput, MDBError>> | Result<CliOutput, MDBError>;

const UPDATE_FLAGS: CliFlags = {
	mode: { value: '<merge|fields|recreate>', description: 'merge (default) keeps manual edits; fields refreshes only fields=; recreate rebuilds the note from the template.' },
	fields: { value: '<a,b,...>', description: 'For mode=fields: the model properties to refresh.' },
	'dry-run': { description: 'Report the changes without writing anything.' },
	overwrite: { description: 'Confirm mode=recreate, which replaces the note body.' },
};

const UPDATE_NOTE_FLAGS: CliFlags = {
	path: { value: '<path>', description: 'Vault path of the note, .md optional.', required: true },
	...UPDATE_FLAGS,
};

const SEARCH_FLAGS: CliFlags = {
	query: { value: '<text>', description: 'Title to search for.', required: true },
	type: { value: '<a,b,...>', description: 'Media types to search, e.g. movie,series. Default: all.' },
	api: { value: '<a,b,...>', description: 'APIs to search instead of every API serving the types.' },
};

const CREATE_FLAGS: CliFlags = {
	api: { value: '<name>', description: 'API name, as printed by search or apis.', required: true },
	id: { value: '<id>', description: 'Entry id in that API.', required: true },
	overwrite: { description: 'Replace the note if one already exists at the target path.' },
	merge: { description: 'Refresh the existing note instead, keeping manual edits.' },
	open: { description: 'Open the note in Obsidian.' },
};

const BULK_FLAGS: CliFlags = {
	type: { value: '<a,b,...>', description: 'Media types to update. Default: all.' },
	folder: { value: '<path>', description: 'Only notes in this folder and its subfolders.' },
	'older-than': { value: '<days>', description: 'Only notes whose lastUpdate is at least this many days old, or missing.' },
	...UPDATE_FLAGS,
	report: { description: 'Also write the report note to the vault root.' },
};

const BACKLOG_FLAGS: CliFlags = {
	report: { description: 'Also write the game backlog note, or refresh it.' },
};

const IMPORT_FLAGS: CliFlags = {
	folder: { value: '<path>', description: 'Folder whose notes to import (not its subfolders).', required: true },
	api: { value: '<name>', description: 'API to look the notes up in.', required: true },
	field: { value: '<property>', description: 'Frontmatter property holding the title or id.', required: true },
	lookup: { value: '<title|id>', description: 'title (default) takes only an exact title match; id looks the value up directly.' },
	append: { description: 'Carry the source note body and extra frontmatter into the new note.' },
	merge: { description: 'If the target note exists, refresh it keeping manual edits.' },
	overwrite: { description: 'If the target note exists, replace it.' },
	'dry-run': { description: 'Report what would be created without writing anything.' },
	report: { description: 'Also write the report note to the vault root.' },
};

const SYNC_FLAGS: CliFlags = {
	provider: { value: '<bgg>', description: 'What to sync: bgg, the BoardGameGeek collection.', required: true },
	user: { value: '<username>', description: 'Account to read instead of the one in the settings.' },
	'dry-run': { description: 'Report what would change without writing anything.' },
	report: { description: 'Also write the report note to the vault root.' },
};

const IMPORT_MISSING_FLAGS: CliFlags = {
	provider: { value: '<bgg>', description: 'Where to import from: bgg, the BoardGameGeek collection.', required: true },
	status: { value: '<owned,played,wanted,other|all>', description: 'Which games to import. Default: owned,played (played includes rated).' },
	expansions: { description: 'Import expansions too.' },
	ids: { value: '<a,b,...>', description: 'Import only these BGG ids; status and expansions are then ignored.' },
	user: { value: '<username>', description: 'Account to read instead of the one in the settings.' },
	'dry-run': { description: 'Report what would be created without writing anything.' },
	report: { description: 'Also write the report note to the vault root.' },
};

const FORMAT_FLAG: CliFlags = {
	format: { value: '<text|json>', description: 'Output format, text by default. json prints { ok, data } or { ok, error }.' },
};

export function parseFormat(params: CliData): Result<CliFormat, MDBError> {
	const format = params.format ?? 'text';
	if (format === 'text' || format === 'json') {
		return ok(format);
	}
	return err({ kind: MDBErrorKind.Validation, message: `Unknown format "${format}", use text or json.`, userMessage: `Unknown format "${format}", use text or json.` });
}

/**
 * Turns a command result into the string the CLI prints. Handlers cannot set an exit code, so a failure is only visible
 * in the output: `Error (<kind>): <message>` as text, `{ "ok": false, "error": … }` as json.
 */
export function renderCliResult(format: CliFormat, result: Result<CliOutput, MDBError>): string {
	if (result.ok) {
		return format === 'json' ? JSON.stringify({ ok: true, data: result.value.data }, null, 2) : result.value.text;
	}
	const message = result.error.userMessage ?? result.error.message;
	return format === 'json' ? JSON.stringify({ ok: false, error: { kind: result.error.kind, message } }, null, 2) : `Error (${result.error.kind}): ${message}`;
}

/** Runs a command and never lets it throw: a thrown error becomes an error output like any other failure. */
export function wrapCliCommand(command: CliCommand): CliHandler {
	return async (params: CliData): Promise<string> => {
		// json is the safe fallback for an invalid format: a script asking for a format expects something parseable
		const formatResult = parseFormat(params);
		const format = formatResult.ok ? formatResult.value : 'json';
		if (!formatResult.ok) {
			return renderCliResult(format, formatResult);
		}
		try {
			return renderCliResult(format, await command(params));
		} catch (cause) {
			Logger.warn('MDB | cli command failed', cause);
			const message = `Unexpected error: ${cause instanceof Error ? cause.message : String(cause)}`;
			return renderCliResult(format, err(toMdbError(cause, { kind: MDBErrorKind.Unexpected, message, userMessage: message })));
		}
	};
}

export interface ApiInfo {
	name: string;
	enabled: boolean;
	mediaTypes: MediaType[];
	disabledMediaTypes: MediaType[];
}

export function formatApiList(apis: ApiInfo[]): string {
	const rows = apis.map(api => [
		api.name,
		api.enabled ? 'enabled' : 'disabled',
		api.mediaTypes.map(type => (api.disabledMediaTypes.includes(type) ? `${type} (off)` : type)).join(', '),
	]);
	return markdownTable([['api', 'status', 'media types'], ...rows]);
}

/**
 * Registers the plugin's CLI commands (`obsidian <plugin-id>:<action>`). The CLI exists on desktop only and since
 * Obsidian 1.12.2, so on mobile or an older app this registers nothing.
 */
export class CliHelper {
	constructor(readonly plugin: MediaDbPlugin) {}

	register(): void {
		const plugin = this.plugin as MediaDbPlugin & { registerCliHandler?: unknown };
		if (Platform.isMobile || typeof plugin.registerCliHandler !== 'function') {
			Logger.debug('MDB | no cli on this platform, cli commands not registered');
			return;
		}

		const id = this.plugin.manifest.id;
		const commands = new CliCommands(this.plugin);
		const register = (action: string, description: string, flags: CliFlags, command: CliCommand): void =>
			this.plugin.registerCliHandler(`${id}:${action}`, description, { ...flags, ...FORMAT_FLAG }, wrapCliCommand(command));

		register('apis', 'List the APIs with their status and media types.', {}, () => ok(this.listApis()));
		register('search', 'Search the APIs. Prints the api and id that create takes.', SEARCH_FLAGS, params => commands.search(params));
		register('create', 'Create a note from an API entry. Never replaces an existing note without overwrite.', CREATE_FLAGS, params => commands.create(params));
		register('update', 'Refresh one Media DB note from its API.', UPDATE_NOTE_FLAGS, params => commands.update(params));
		register('import', 'Turn the notes of a folder into Media DB notes. A title only matches exactly.', IMPORT_FLAGS, params => commands.import(params));
		register('sync', 'Mirror an account into the vault notes; for now only the BoardGameGeek collection (provider=bgg).', SYNC_FLAGS, params => commands.sync(params));
		register('import-missing', 'Create notes for the BoardGameGeek collection games not in the vault. Never touches an existing note.', IMPORT_MISSING_FLAGS, params =>
			commands.importMissing(params),
		);
		register('bulk', 'Refresh every Media DB note of the given types, like the Bulk update notes command.', BULK_FLAGS, params => commands.bulk(params));
		register('backlog', 'Hours to beat the unplayed games, from their ttb_main.', BACKLOG_FLAGS, params => commands.backlog(params));
	}

	listApis(): CliOutput {
		const apis: ApiInfo[] = this.plugin.apiManager.apis.map(api => ({
			name: api.apiName,
			enabled: api.isEnabled(),
			mediaTypes: api.types,
			disabledMediaTypes: api.getDisabledMediaTypes(),
		}));
		return { data: apis, text: formatApiList(apis) };
	}
}
