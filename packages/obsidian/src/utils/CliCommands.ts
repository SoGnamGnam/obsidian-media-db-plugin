import type { CliData } from 'obsidian';
import { normalizePath, TFile, TFolder } from 'obsidian';
import type { APIModel } from 'packages/obsidian/src/api/APIModel';
import type MediaDbPlugin from 'packages/obsidian/src/main';
import type { BatchEntry } from 'packages/obsidian/src/utils/BatchRunner';
import type { BggImportGroup, BggMissingGame } from 'packages/obsidian/src/utils/BggMissingImport';
import { BGG_IMPORT_GROUPS, DEFAULT_BGG_IMPORT_GROUPS, filterMissingGames, formatBggImportReport } from 'packages/obsidian/src/utils/BggMissingImport';
import type { BulkUpdateFilters, BulkUpdateOptions, BulkUpdateTarget } from 'packages/obsidian/src/utils/BulkUpdateHelper';
import { describeNoteUpdate, formatBulkUpdateReport, formatChangesTable, parseOlderThanDays, selectBulkUpdateTargets } from 'packages/obsidian/src/utils/BulkUpdateHelper';
import { BulkUpdateMode } from 'packages/obsidian/src/utils/BulkUpdateMode';
import type { CliOutput } from 'packages/obsidian/src/utils/CliHelper';
import type { FolderImportOptions } from 'packages/obsidian/src/utils/FolderImport';
import { FolderImporter, formatFolderImportReport } from 'packages/obsidian/src/utils/FolderImport';
import type { FieldChange, NoteUpdateSummary } from 'packages/obsidian/src/utils/frontmatterMerge';
import { formatGameBacklog, GAME_BACKLOG_GROUPS, sumBacklog } from 'packages/obsidian/src/utils/GameBacklog';
import type { MDBError } from 'packages/obsidian/src/utils/MDBError';
import { MDBErrorKind } from 'packages/obsidian/src/utils/MDBError';
import type { MediaType } from 'packages/obsidian/src/utils/MediaType';
import { MEDIA_TYPES } from 'packages/obsidian/src/utils/MediaTypeManager';
import type { Result } from 'packages/obsidian/src/utils/result';
import { err, fromPromise, ok, OutcomeStatus } from 'packages/obsidian/src/utils/result';
import { dateTimeToString, markdownTable } from 'packages/obsidian/src/utils/Utils';

// MARK: flag parsing

const invalid = (message: string): Result<never, MDBError> => err({ kind: MDBErrorKind.Validation, message, userMessage: message });

/** A boolean flag: present on its own (the CLI passes `'true'`) or set to true / yes / 1. */
export function flagBool(params: CliData, name: string): boolean {
	const value = params[name];
	return value !== undefined && ['true', 'yes', '1', ''].includes(value.toLowerCase());
}

/** A comma separated flag, trimmed, empty items dropped. */
export function flagList(params: CliData, name: string): string[] {
	return (params[name] ?? '')
		.split(',')
		.map(item => item.trim())
		.filter(item => item.length > 0);
}

export function requireFlag(params: CliData, name: string): Result<string, MDBError> {
	const value = params[name]?.trim();
	return value ? ok(value) : invalid(`Missing ${name}=<value>.`);
}

/** Media types by name, case insensitive; `manga` is accepted for `comicManga`. */
export function parseMediaTypes(names: string[]): Result<MediaType[], MDBError> {
	const types: MediaType[] = [];
	for (const name of names) {
		const lower = name.toLowerCase() === 'manga' ? 'comicmanga' : name.toLowerCase();
		const type = MEDIA_TYPES.find(candidate => candidate.toLowerCase() === lower);
		if (!type) {
			return invalid(`Unknown media type "${name}". Use one of: ${MEDIA_TYPES.join(', ')}.`);
		}
		types.push(type);
	}
	return ok(types);
}

/** The `status` flag of `import-missing`; empty means the default groups. */
export function parseImportGroups(names: string[]): Result<readonly BggImportGroup[], MDBError> {
	if (names.length === 0) {
		return ok(DEFAULT_BGG_IMPORT_GROUPS);
	}
	if (names.some(name => name.toLowerCase() === 'all')) {
		return ok(BGG_IMPORT_GROUPS);
	}
	const groups: BggImportGroup[] = [];
	for (const name of names) {
		const group = BGG_IMPORT_GROUPS.find(candidate => candidate === name.toLowerCase());
		if (!group) {
			return invalid(`Unknown status "${name}". Use one of: ${BGG_IMPORT_GROUPS.join(', ')}, all.`);
		}
		groups.push(group);
	}
	return ok(groups);
}

/** Apis by name, case insensitive. Disabled apis are found too; the caller decides whether that is fine. */
export function findApis(apis: APIModel[], names: string[]): Result<APIModel[], MDBError> {
	const found: APIModel[] = [];
	for (const name of names) {
		const api = apis.find(candidate => candidate.apiName.toLowerCase() === name.toLowerCase());
		if (!api) {
			return invalid(`Unknown api "${name}". Use one of: ${apis.map(candidate => candidate.apiName).join(', ')}.`);
		}
		found.push(api);
	}
	return ok(found);
}

/**
 * The update flags shared by `update` and `bulk`: `mode`, `fields`, `dry-run`, `overwrite`. A recreate replaces note bodies,
 * so outside a dry run it needs `overwrite`, the same rule as for `create` over an existing note.
 */
export function parseUpdateOptions(params: CliData, mediaTypes: MediaType[], selectableFields: string[]): Result<BulkUpdateOptions, MDBError> {
	const modeName = params.mode ?? BulkUpdateMode.Merge;
	const mode = Object.values(BulkUpdateMode).find(candidate => (candidate as string) === modeName);
	if (!mode) {
		return invalid(`Unknown mode "${modeName}". Use one of: ${Object.values(BulkUpdateMode).join(', ')}.`);
	}

	const dryRun = flagBool(params, 'dry-run');
	const fields = flagList(params, 'fields');
	if (mode === BulkUpdateMode.Fields) {
		if (fields.length === 0) {
			return invalid('mode=fields needs fields=<a,b,...>.');
		}
		const unknown = fields.filter(field => !selectableFields.includes(field));
		if (unknown.length > 0) {
			return invalid(`Unknown fields: ${unknown.join(', ')}. Available: ${selectableFields.join(', ')}.`);
		}
	}
	if (mode === BulkUpdateMode.Recreate && !dryRun && !flagBool(params, 'overwrite')) {
		return invalid('mode=recreate replaces the note body and every field the API does not write. Pass overwrite to confirm, or dry-run to preview.');
	}

	return ok({ mediaTypes, dryRun, mode, fields: mode === BulkUpdateMode.Fields ? fields : undefined });
}

// MARK: output helpers

interface ChangeJson {
	field: string;
	kind: FieldChange['kind'];
	before?: unknown;
	after?: unknown;
}

const toChangeJson = (changes: FieldChange[]): ChangeJson[] => changes.map(change => ({ field: change.key, kind: change.kind, before: change.before, after: change.after }));

interface EntryJson {
	path: string;
	status: OutcomeStatus;
	changed?: boolean;
	detail?: string;
	changes?: ChangeJson[];
}

function toEntryJson(entry: BatchEntry<BulkUpdateTarget, NoteUpdateSummary>): EntryJson {
	const path = entry.item.file.path;
	switch (entry.status) {
		case OutcomeStatus.Ok:
			return { path, status: entry.status, changed: entry.data.changed, detail: describeNoteUpdate(entry.data), changes: toChangeJson(entry.data.changes) };
		case OutcomeStatus.Error:
			return { path, status: entry.status, detail: entry.error.userMessage ?? entry.error.message };
		default:
			return { path, status: entry.status, detail: entry.item.skipReason };
	}
}

// MARK: commands

/**
 * The non-interactive side of the plugin, behind the CLI: explicit parameters in, a {@link Result} out, never a modal or a
 * notice. Whatever the UI would ask becomes a flag or an error, and an existing note is never replaced without `overwrite`.
 */
export class CliCommands {
	constructor(readonly plugin: MediaDbPlugin) {}

	/** `search query=<text> [type=<a,b>] [api=<a,b>]` */
	async search(params: CliData): Promise<Result<CliOutput, MDBError>> {
		const queryResult = requireFlag(params, 'query');
		if (!queryResult.ok) {
			return queryResult;
		}
		const typesResult = parseMediaTypes(flagList(params, 'type'));
		if (!typesResult.ok) {
			return typesResult;
		}
		const types = typesResult.value;

		const { apiManager } = this.plugin;
		let apis: APIModel[];
		const apiNames = flagList(params, 'api');
		if (apiNames.length > 0) {
			const apisResult = findApis(apiManager.apis, apiNames);
			if (!apisResult.ok) {
				return apisResult;
			}
			const disabled = apisResult.value.filter(api => !api.isEnabled());
			if (disabled.length > 0) {
				return invalid(`Disabled in the settings: ${disabled.map(api => api.apiName).join(', ')}.`);
			}
			apis = apisResult.value;
		} else {
			apis = apiManager.getEnabledApis().filter(api => types.length === 0 || api.hasTypeOverlap(types));
		}
		if (apis.length === 0) {
			return invalid('No enabled api serves the requested types.');
		}

		const queryOutcome = await apiManager.query(
			queryResult.value,
			apis.map(api => api.apiName),
		);
		if (!queryOutcome.ok) {
			return queryOutcome;
		}

		const index = this.plugin.vaultMediaIndex;
		index.build();
		const items = queryOutcome.value.items
			.filter(item => types.length === 0 || types.includes(item.getMediaType()))
			.map(item => ({
				api: item.dataSource,
				id: item.id,
				type: item.getMediaType(),
				title: item.title,
				year: item.year,
				note: index.find(item)?.file.path ?? null,
			}));
		const warnings = queryOutcome.value.warnings.map(warning => warning.userMessage ?? warning.message);

		const table =
			items.length > 0
				? markdownTable([['api', 'id', 'type', 'title', 'year', 'in vault'], ...items.map(i => [i.api, i.id, i.type, i.title, i.year, i.note ?? ''])])
				: 'No results.';
		const text = [table.trimEnd(), ...warnings.map(warning => `Warning: ${warning}`)].join('\n');
		return ok({ data: { items, warnings }, text });
	}

	/** `create api=<name> id=<id> [overwrite | merge] [open]` */
	async create(params: CliData): Promise<Result<CliOutput, MDBError>> {
		const apiResult = requireFlag(params, 'api');
		if (!apiResult.ok) {
			return apiResult;
		}
		const idResult = requireFlag(params, 'id');
		if (!idResult.ok) {
			return idResult;
		}
		const apisResult = findApis(this.plugin.apiManager.apis, [apiResult.value]);
		if (!apisResult.ok) {
			return apisResult;
		}
		const overwrite = flagBool(params, 'overwrite');
		const merge = flagBool(params, 'merge');
		if (overwrite && merge) {
			return invalid('Pass either overwrite or merge, not both.');
		}

		const apiName = apisResult.value[0].apiName;
		const modelResult = await this.plugin.apiManager.queryDetailedInfoById(idResult.value, apiName);
		if (!modelResult.ok) {
			return modelResult;
		}
		const model = modelResult.value;
		if (!model) {
			return err({
				kind: MDBErrorKind.Api,
				message: `${apiName} returned nothing for id ${idResult.value}.`,
				userMessage: `${apiName} returned nothing for id ${idResult.value}.`,
			});
		}

		const { fileHelper } = this.plugin;
		const targetResult = await fileHelper.resolveNoteTarget(model);
		if (!targetResult.ok) {
			return targetResult;
		}
		const { existing, path } = targetResult.value;

		if (existing && merge) {
			const updateResult = await fileHelper.updateNoteMerging(existing, model);
			if (!updateResult.ok) {
				return updateResult;
			}
			const summary = updateResult.value;
			return ok({
				data: { action: 'updated', path: existing.path, changed: summary.changed, changes: toChangeJson(summary.changes) },
				text: `Updated ${existing.path}: ${describeNoteUpdate(summary)}`,
			});
		}
		if (existing && !overwrite) {
			return invalid(`A note already exists at ${path}. Pass merge to refresh it, keeping your edits, or overwrite to replace it.`);
		}

		const createResult = await fileHelper.createMediaDbNoteFromModel(model, { attachTemplate: true, openNote: flagBool(params, 'open'), overwriteConfirmed: overwrite });
		if (!createResult.ok) {
			return createResult;
		}
		const action = existing ? 'overwritten' : 'created';
		return ok({ data: { action, path: createResult.value.path }, text: `${action === 'created' ? 'Created' : 'Overwrote'} ${createResult.value.path}` });
	}

	/** `update path=<note> [mode=merge|fields|recreate] [fields=<a,b>] [dry-run] [overwrite]` */
	async update(params: CliData): Promise<Result<CliOutput, MDBError>> {
		const pathResult = requireFlag(params, 'path');
		if (!pathResult.ok) {
			return pathResult;
		}
		const file = this.findNote(pathResult.value);
		if (!file) {
			return invalid(`No note at ${pathResult.value}.`);
		}

		const target = selectBulkUpdateTargets([file], f => this.plugin.app.metadataCache.getFileCache(f)?.frontmatter, MEDIA_TYPES)[0];
		if (!target) {
			return invalid(`${file.path} is not a Media DB note (no known type in its frontmatter).`);
		}
		if (target.skipReason) {
			return invalid(`${file.path} cannot be updated: ${target.skipReason}.`);
		}

		const optionsResult = parseUpdateOptions(params, [target.type], this.plugin.bulkUpdateHelper.getSelectableFields([target.type]));
		if (!optionsResult.ok) {
			return optionsResult;
		}

		const result = await this.plugin.bulkUpdateHelper.run([target], optionsResult.value);
		const entry = result.entries[0];
		if (entry.status === OutcomeStatus.Error) {
			return err(entry.error);
		}
		if (entry.status !== OutcomeStatus.Ok) {
			return invalid(`${file.path} was not updated.`);
		}

		const summary = entry.data;
		const verb = optionsResult.value.dryRun ? 'Would update' : 'Updated';
		const changes = summary.changed && summary.changes.length > 0 ? `\n\n${formatChangesTable(summary.changes)}` : '';
		return ok({
			data: { ...toEntryJson(entry), dryRun: optionsResult.value.dryRun },
			text: summary.changed ? `${verb} ${file.path}: ${describeNoteUpdate(summary)}${changes}` : `${file.path} is up to date.`,
		});
	}

	/** `bulk [type=<a,b>] [folder=<path>] [older-than=<days>] [mode=…] [fields=…] [dry-run] [overwrite] [report]` */
	async bulk(params: CliData): Promise<Result<CliOutput, MDBError>> {
		const typeNames = flagList(params, 'type');
		const typesResult = typeNames.length > 0 ? parseMediaTypes(typeNames) : ok(MEDIA_TYPES);
		if (!typesResult.ok) {
			return typesResult;
		}
		const optionsResult = parseUpdateOptions(params, typesResult.value, this.plugin.bulkUpdateHelper.getSelectableFields(typesResult.value));
		if (!optionsResult.ok) {
			return optionsResult;
		}
		const filtersResult = this.parseBulkFilters(params);
		if (!filtersResult.ok) {
			return filtersResult;
		}
		const options: BulkUpdateOptions = { ...optionsResult.value, ...filtersResult.value };

		const helper = this.plugin.bulkUpdateHelper;
		const result = await helper.run(helper.findTargets(options.mediaTypes, options), options);
		const reportFile = flagBool(params, 'report') ? await helper.writeReport(result, options) : undefined;

		const changed = result.entries.filter(entry => entry.status === OutcomeStatus.Ok && entry.data.changed).length;
		const reportLine = reportFile ? `\nReport written to ${reportFile.path}` : '';
		return ok({
			data: {
				dryRun: options.dryRun,
				mode: options.mode,
				folder: options.folder ?? null,
				olderThanDays: options.olderThanDays ?? null,
				total: result.total,
				ok: result.ok,
				changed,
				skipped: result.skipped,
				errors: result.errors,
				report: reportFile?.path ?? null,
				entries: result.entries.map(toEntryJson),
			},
			text: `${formatBulkUpdateReport(result, options, new Date()).trimEnd()}${reportLine}`,
		});
	}

	/** The `folder` and `older-than` flags of `bulk`. One given without a usable value is an error, never "no filter". */
	private parseBulkFilters(params: CliData): Result<BulkUpdateFilters, MDBError> {
		const filters: BulkUpdateFilters = {};
		if (params.folder !== undefined) {
			const folderResult = requireFlag(params, 'folder');
			if (!folderResult.ok) {
				return folderResult;
			}
			const folder = this.plugin.app.vault.getAbstractFileByPath(normalizePath(folderResult.value));
			if (!(folder instanceof TFolder)) {
				return invalid(`No folder at ${folderResult.value}.`);
			}
			filters.folder = folder.path;
		}
		if (params['older-than'] !== undefined) {
			const textResult = requireFlag(params, 'older-than');
			if (!textResult.ok) {
				return textResult;
			}
			const daysResult = parseOlderThanDays(textResult.value);
			if (!daysResult.ok) {
				return daysResult;
			}
			filters.olderThanDays = daysResult.value;
		}
		return ok(filters);
	}

	/** `import folder=<path> api=<name> field=<property> [lookup=title|id] [append] [merge | overwrite] [dry-run] [report]` */
	async import(params: CliData): Promise<Result<CliOutput, MDBError>> {
		const folderResult = requireFlag(params, 'folder');
		if (!folderResult.ok) {
			return folderResult;
		}
		const folder = this.plugin.app.vault.getAbstractFileByPath(normalizePath(folderResult.value));
		if (!(folder instanceof TFolder)) {
			return invalid(`No folder at ${folderResult.value}.`);
		}
		const apiResult = requireFlag(params, 'api');
		if (!apiResult.ok) {
			return apiResult;
		}
		const apisResult = findApis(this.plugin.apiManager.apis, [apiResult.value]);
		if (!apisResult.ok) {
			return apisResult;
		}
		const fieldResult = requireFlag(params, 'field');
		if (!fieldResult.ok) {
			return fieldResult;
		}
		const lookup = params.lookup ?? 'title';
		if (lookup !== 'title' && lookup !== 'id') {
			return invalid(`Unknown lookup "${lookup}". Use title or id.`);
		}
		const overwrite = flagBool(params, 'overwrite');
		const merge = flagBool(params, 'merge');
		if (overwrite && merge) {
			return invalid('Pass either overwrite or merge, not both.');
		}

		const options: FolderImportOptions = {
			api: apisResult.value[0].apiName,
			lookup,
			field: fieldResult.value,
			append: flagBool(params, 'append'),
			onExisting: merge ? 'merge' : overwrite ? 'overwrite' : 'error',
			dryRun: flagBool(params, 'dry-run'),
		};
		const importer = new FolderImporter(this.plugin);
		const run = await importer.run(importer.findSources(folder, options.field), options);
		const reportFile = flagBool(params, 'report') ? await importer.writeReport(run, folder.path, options) : undefined;

		const entries = run.entries.map(entry => ({
			source: entry.item.file.path,
			status: entry.status,
			...(entry.status === OutcomeStatus.Ok ? entry.data : {}),
			detail: entry.status === OutcomeStatus.Error ? (entry.error.userMessage ?? entry.error.message) : entry.status === OutcomeStatus.Ok ? undefined : entry.item.skipReason,
		}));
		const reportLine = reportFile ? `\nReport written to ${reportFile.path}` : '';
		return ok({
			data: { dryRun: options.dryRun, total: run.total, ok: run.ok, skipped: run.skipped, errors: run.errors, report: reportFile?.path ?? null, entries },
			text: `${formatFolderImportReport(run, folder.path, options, new Date()).trimEnd()}${reportLine}`,
		});
	}

	/** `sync provider=bgg [user=<name>] [dry-run] [report]` */
	async sync(params: CliData): Promise<Result<CliOutput, MDBError>> {
		const providerResult = requireFlag(params, 'provider');
		if (!providerResult.ok) {
			return providerResult;
		}
		const providers = [this.plugin.bggSync];
		const provider = providers.find(candidate => candidate.id === providerResult.value.toLowerCase());
		if (!provider) {
			return invalid(`Unknown provider "${providerResult.value}". Available: ${providers.map(candidate => candidate.id).join(', ')}.`);
		}
		const dryRun = flagBool(params, 'dry-run');
		const result = await provider.sync({ dryRun, account: params.user });
		if (!result.ok) {
			return result;
		}
		let reportPath: string | undefined;
		if (flagBool(params, 'report')) {
			const path = `MDB - ${provider.id} sync${dryRun ? ' preview' : ''} ${dateTimeToString(new Date())}.md`;
			reportPath = (await fromPromise(this.plugin.app.vault.create(path, result.value.report), () => undefined)).ok ? path : undefined;
		}
		return ok({
			data: { ...(result.value.data as object), report: reportPath ?? null },
			text: `${result.value.summary}\n\n${result.value.report.trimEnd()}${reportPath ? `\n\nReport written to ${reportPath}` : ''}`,
		});
	}

	/** `import-missing provider=bgg [status=<a,b>|all] [expansions] [ids=<a,b>] [user=<name>] [dry-run] [report]` */
	async importMissing(params: CliData): Promise<Result<CliOutput, MDBError>> {
		const providerResult = requireFlag(params, 'provider');
		if (!providerResult.ok) {
			return providerResult;
		}
		if (providerResult.value.toLowerCase() !== 'bgg') {
			return invalid(`Unknown provider "${providerResult.value}". Available: bgg.`);
		}
		const groupsResult = parseImportGroups(flagList(params, 'status'));
		if (!groupsResult.ok) {
			return groupsResult;
		}

		const importer = this.plugin.bggImporter;
		const missingResult = await importer.findMissing(params.user);
		if (!missingResult.ok) {
			return missingResult;
		}
		const { account, games } = missingResult.value;
		const ids = flagList(params, 'ids');
		let selected: BggMissingGame[];
		if (ids.length > 0) {
			const unknown = ids.filter(id => !games.some(game => game.item.id === id));
			if (unknown.length > 0) {
				return invalid(`Not in the collection, or already in the vault: ${unknown.join(', ')}.`);
			}
			selected = games.filter(game => ids.includes(game.item.id));
		} else {
			selected = filterMissingGames(games, { groups: groupsResult.value, expansions: flagBool(params, 'expansions') });
		}

		const meta = { username: account.username, dryRun: flagBool(params, 'dry-run') };
		const run = await importer.run(selected, account, { dryRun: meta.dryRun });
		const reportFile = flagBool(params, 'report') ? await importer.writeReport(run, meta) : undefined;
		const entries = run.entries.map(entry => ({
			id: entry.item.item.id,
			name: entry.item.item.name,
			expansion: entry.item.isExpansion,
			status: entry.status,
			path: entry.status === OutcomeStatus.Ok ? entry.data.path : undefined,
			detail: entry.status === OutcomeStatus.Error ? (entry.error.userMessage ?? entry.error.message) : undefined,
		}));
		const reportLine = reportFile ? `\nReport written to ${reportFile.path}` : '';
		return ok({
			data: { ...meta, missing: games.length, total: run.total, ok: run.ok, errors: run.errors, report: reportFile?.path ?? null, entries },
			text: `${formatBggImportReport(run, meta, new Date()).trimEnd()}${reportLine}`,
		});
	}

	/** `backlog [report]` */
	async backlog(params: CliData): Promise<Result<CliOutput, MDBError>> {
		const { gameBacklog } = this.plugin;
		const entries = gameBacklog.collect();
		let report: string | null = null;
		if (flagBool(params, 'report')) {
			const noteResult = await gameBacklog.writeNote(entries);
			if (!noteResult.ok) {
				return noteResult;
			}
			report = noteResult.value.path;
		}
		const groups = Object.fromEntries(GAME_BACKLOG_GROUPS.map(group => [group, sumBacklog(entries.filter(entry => entry.group === group))]));
		return ok({
			data: { total: sumBacklog(entries), groups, report, entries },
			text: `${formatGameBacklog(entries, new Date())}${report ? `\n\nReport written to ${report}` : ''}`,
		});
	}

	/** A note by vault path, with or without the `.md` extension. */
	private findNote(path: string): TFile | undefined {
		const normalized = normalizePath(path);
		for (const candidate of [normalized, `${normalized}.md`]) {
			const file = this.plugin.app.vault.getAbstractFileByPath(candidate);
			if (file instanceof TFile) {
				return file;
			}
		}
		return undefined;
	}
}
