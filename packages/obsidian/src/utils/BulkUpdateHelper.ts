import type { TFile } from 'obsidian';
import { isBatchLookupAPIModel } from 'packages/obsidian/src/api/APIModel';
import type MediaDbPlugin from 'packages/obsidian/src/main';
import { BatchProgressModal } from 'packages/obsidian/src/modals/BatchProgressModal';
import { BulkUpdateModal } from 'packages/obsidian/src/modals/BulkUpdateModal';
import type { MediaTypeModel } from 'packages/obsidian/src/models/MediaTypeModel';
import { lockedPropertyMappings } from 'packages/obsidian/src/settings/PropertyMapping';
import type { BatchEntry, BatchProgress, BatchReportRow, BatchResult } from 'packages/obsidian/src/utils/BatchRunner';
import { formatBatchReport, runBatch } from 'packages/obsidian/src/utils/BatchRunner';
import { BULK_UPDATE_MODE_LABELS, BulkUpdateMode } from 'packages/obsidian/src/utils/BulkUpdateMode';
import { ChunkedLookup } from 'packages/obsidian/src/utils/ChunkedLookup';
import type { FieldChange, NoteUpdateSummary } from 'packages/obsidian/src/utils/frontmatterMerge';
import { Logger } from 'packages/obsidian/src/utils/Logger';
import type { MDBError } from 'packages/obsidian/src/utils/MDBError';
import { MDBErrorKind } from 'packages/obsidian/src/utils/MDBError';
import type { MediaType } from 'packages/obsidian/src/utils/MediaType';
import { MEDIA_TYPES } from 'packages/obsidian/src/utils/MediaTypeManager';
import type { Outcome, Result } from 'packages/obsidian/src/utils/result';
import { err, failure, ok, OutcomeStatus, skipped, success } from 'packages/obsidian/src/utils/result';
import { dateTimeToString, markdownTable } from 'packages/obsidian/src/utils/Utils';

/** Notes in flight per data source. Kept small: the rate limiter paces the requests, this only bounds the waiting ones. */
const BULK_UPDATE_CONCURRENCY = 3;

/** A note picked for a bulk update. `skipReason` is set when the note cannot be resolved back to its api entry. */
export interface BulkUpdateTarget {
	file: TFile;
	type: MediaType;
	id?: string;
	dataSource?: string;
	skipReason?: string;
}

/** Narrows a bulk update beyond the media types. An unset filter lets every note through. */
export interface BulkUpdateFilters {
	/** Vault path of a folder; notes in its subfolders match too. */
	folder?: string;
	/** Only notes whose `lastUpdate` is at least this many days old, or that carry no readable `lastUpdate`. */
	olderThanDays?: number;
}

export interface BulkUpdateOptions extends BulkUpdateFilters {
	mediaTypes: MediaType[];
	/** Compute and report the changes without writing anything. */
	dryRun: boolean;
	/** Defaults to {@link BulkUpdateMode.Merge}. */
	mode?: BulkUpdateMode;
	/** Model property names, for {@link BulkUpdateMode.Fields}. */
	fields?: string[];
}

export type BulkUpdateResult = BatchResult<BulkUpdateTarget, NoteUpdateSummary>;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Reads the "older than N days" input: blank means no filter, anything but a positive whole number is an error. */
export function parseOlderThanDays(text: string): Result<number | undefined, MDBError> {
	const trimmed = text.trim();
	if (!trimmed) {
		return ok(undefined);
	}
	const days = /^\d+$/.test(trimmed) ? Number(trimmed) : 0;
	if (days < 1 || !Number.isSafeInteger(days)) {
		const message = `"${trimmed}" is not a number of days. Use a whole number from 1 up.`;
		return err({ kind: MDBErrorKind.Validation, message, userMessage: message });
	}
	return ok(days);
}

function isInFolder(file: TFile, folder: string | undefined): boolean {
	return !folder || folder === '/' || file.path.startsWith(`${folder}/`);
}

function isStale(lastUpdate: unknown, days: number | undefined, now: Date): boolean {
	if (days === undefined) {
		return true;
	}
	const timestamp = typeof lastUpdate === 'string' ? Date.parse(lastUpdate) : Number.NaN;
	return Number.isNaN(timestamp) || now.getTime() - timestamp >= days * DAY_MS;
}

/**
 * Picks the Media DB notes of the given types that pass the filters. `id`, `dataSource`, `type` and
 * `lastUpdate` are locked against remapping, so they are read straight from the frontmatter, whatever property mapping the note was written with.
 */
export function selectBulkUpdateTargets(
	files: TFile[],
	getFrontmatter: (file: TFile) => Record<string, unknown> | undefined,
	mediaTypes: MediaType[],
	filters: BulkUpdateFilters = {},
	now: Date = new Date(),
): BulkUpdateTarget[] {
	const wanted = new Set<string>(mediaTypes);
	const targets: BulkUpdateTarget[] = [];

	for (const file of files) {
		if (!isInFolder(file, filters.folder)) {
			continue;
		}
		const frontmatter = getFrontmatter(file);
		const type = normalizeType(frontmatter?.type);
		if (!frontmatter || !type || !wanted.has(type) || !isStale(frontmatter.lastUpdate, filters.olderThanDays, now)) {
			continue;
		}

		const id = identityValue(frontmatter.id);
		const dataSource = identityValue(frontmatter.dataSource);
		const target: BulkUpdateTarget = { file, type: type as MediaType, id, dataSource };
		if (!id) {
			target.skipReason = 'no id in frontmatter';
		} else if (!dataSource) {
			target.skipReason = 'no dataSource in frontmatter';
		}
		targets.push(target);
	}

	return targets.sort((a, b) => a.file.path.localeCompare(b.file.path));
}

const CHANGE_LABELS: Record<FieldChange['kind'], string> = { updated: 'updated', added: 'added', removed: 'removed' };

/** Longest value shown in a report cell; longer ones (plots, descriptions) are cut. */
const MAX_REPORT_VALUE_LENGTH = 80;

/**
 * The fields a "selected fields" update can refresh for the given types: every property the apis write, minus the locked
 * identity and stamp properties and the userData fields, which a merge never overwrites anyway.
 */
export function getSelectableFields(
	mediaTypes: MediaType[],
	getProperties: (type: MediaType) => { property: string; locked?: boolean }[],
	getUserDataKeys: (type: MediaType) => string[],
): string[] {
	const fields = new Set<string>();
	for (const type of mediaTypes) {
		const userData = new Set(getUserDataKeys(type));
		for (const { property, locked } of getProperties(type)) {
			// settings saved by older versions may lack the flag, hence the list as well
			if (!locked && !lockedPropertyMappings.includes(property) && !userData.has(property)) {
				fields.add(property);
			}
		}
	}
	return [...fields].sort((a, b) => a.localeCompare(b));
}

/** One line describing what an update did (or would do) to a note. The `lastUpdate` stamp is not listed. */
export function describeNoteUpdate(summary: NoteUpdateSummary): string {
	if (!summary.changed) {
		return 'up to date';
	}
	const parts: string[] = [];
	for (const kind of ['updated', 'added', 'removed'] as const) {
		const keys = summary.changes.filter(change => change.kind === kind).map(change => change.key);
		if (keys.length > 0) {
			parts.push(`${CHANGE_LABELS[kind]}: ${keys.join(', ')}`);
		}
	}
	return parts.join('; ');
}

/** Renders a frontmatter value for a report cell: lists inline, empty values as a dash, long text cut, table syntax escaped. */
export function formatReportValue(value: unknown): string {
	let text: string;
	if (value === undefined || value === null || value === '') {
		return '–';
	} else if (Array.isArray(value)) {
		text = value.length > 0 ? value.map(item => (typeof item === 'string' ? item : JSON.stringify(item))).join(', ') : '–';
	} else if (typeof value === 'string') {
		text = value;
	} else if (typeof value === 'number' || typeof value === 'boolean') {
		text = String(value);
	} else {
		text = JSON.stringify(value) ?? '';
	}

	text = text.replace(/\r?\n/g, ' ');
	if (text.length > MAX_REPORT_VALUE_LENGTH) {
		text = `${text.slice(0, MAX_REPORT_VALUE_LENGTH - 1)}…`;
	}
	return text.replace(/\|/g, '\\|');
}

/** A field | before | after table for the changes of one note. */
export function formatChangesTable(changes: FieldChange[]): string {
	const rows = changes.map(change => [
		change.kind === 'removed' ? `${change.key} (removed)` : change.kind === 'added' ? `${change.key} (new)` : change.key,
		change.kind === 'added' ? '–' : formatReportValue(change.before),
		change.kind === 'removed' ? '–' : formatReportValue(change.after),
	]);
	return markdownTable([['field', 'before', 'after'], ...rows]);
}

/** A section per changed note with a field | before | after table, below the summary table of the report. */
function formatChangesSection(result: BulkUpdateResult): string | undefined {
	const sections: string[] = [];
	for (const entry of result.entries) {
		if (entry.status !== OutcomeStatus.Ok || !entry.data.changed || entry.data.changes.length === 0) {
			continue;
		}
		sections.push(`### [[${entry.item.file.path}]]\n\n${formatChangesTable(entry.data.changes)}`);
	}
	return sections.length > 0 ? `## Changes\n\n${sections.join('\n')}` : undefined;
}

export function formatBulkUpdateReport(result: BulkUpdateResult, options: BulkUpdateOptions, date: Date): string {
	const title = `${options.dryRun ? 'Bulk update preview' : 'Bulk update'} ${dateTimeToString(date)}`;
	const describe = (entry: BatchEntry<BulkUpdateTarget, NoteUpdateSummary>): BatchReportRow => ({
		label: `[[${entry.item.file.path}]]`,
		detail: entry.status === OutcomeStatus.Ok ? describeNoteUpdate(entry.data) : entry.item.skipReason,
	});

	const changed = result.entries.filter(entry => entry.status === OutcomeStatus.Ok && entry.data.changed).length;
	const header = [
		`- Media types: ${options.mediaTypes.join(', ')}`,
		...(options.folder ? [`- Folder: ${options.folder}`] : []),
		...(options.olderThanDays !== undefined ? [`- Last update: at least ${options.olderThanDays} days ago, or unknown`] : []),
		`- Mode: ${BULK_UPDATE_MODE_LABELS[options.mode ?? BulkUpdateMode.Merge]}${options.mode === BulkUpdateMode.Fields ? ` (${(options.fields ?? []).join(', ')})` : ''}`,
		...(options.dryRun ? ['- Dry run: nothing was written'] : []),
		`- ${options.dryRun ? 'Would change' : 'Changed'}: ${changed}, up to date: ${result.ok - changed}`,
	].join('\n');

	// the generic report starts with its own heading; the header goes right below it
	const report = formatBatchReport(title, result, describe);
	const [heading, ...rest] = report.split('\n\n');
	const changes = formatChangesSection(result);
	return `${[heading, header, ...rest].join('\n\n').trimEnd()}\n${changes ? `\n${changes}` : ''}`;
}

export class BulkUpdateHelper {
	readonly plugin: MediaDbPlugin;

	constructor(plugin: MediaDbPlugin) {
		this.plugin = plugin;
	}

	/** Asks for the options, runs the update behind a progress modal and writes the report. */
	async open(preselectedTypes: MediaType[] = MEDIA_TYPES): Promise<void> {
		const options = await new Promise<BulkUpdateOptions | undefined>(resolve => {
			new BulkUpdateModal(
				this.plugin,
				preselectedTypes,
				{ countMatches: (types, filters): number => this.findTargets(types, filters).length, getFields: (types): string[] => this.getSelectableFields(types) },
				resolve,
			).open();
		});
		if (!options) {
			return;
		}

		const targets = this.findTargets(options.mediaTypes, options);
		const controller = new AbortController();
		const progressModal = new BatchProgressModal<BulkUpdateTarget>(
			this.plugin.app,
			options.dryRun ? 'Bulk update preview' : 'Bulk update',
			targets.length,
			target => target.file.path,
			() => controller.abort(),
		);
		progressModal.open();

		const result = await this.run(targets, options, { signal: controller.signal, onProgress: progress => progressModal.setProgress(progress) });
		const reportFile = await this.writeReport(result, options);
		progressModal.finish(result, reportFile);
	}

	getSelectableFields(mediaTypes: MediaType[]): string[] {
		const { settings, mediaTypeManager } = this.plugin;
		return getSelectableFields(
			mediaTypes,
			type => settings.propertyMappingModels.find(model => model.type === type)?.properties ?? [],
			type => Object.keys(mediaTypeManager.createMediaTypeModelFromMediaType({}, type).userData),
		);
	}

	findTargets(mediaTypes: MediaType[], filters: BulkUpdateFilters = {}): BulkUpdateTarget[] {
		const { vault, metadataCache } = this.plugin.app;
		return selectBulkUpdateTargets(vault.getMarkdownFiles(), file => metadataCache.getFileCache(file)?.frontmatter, mediaTypes, filters);
	}

	/**
	 * Refreshes every target through {@link MediaDbFileHelper.updateNoteMerging}. Data sources run in parallel, so a slow api
	 * never holds back the others; within one source a few notes run at once and the host's rate limiter sets the actual pace.
	 */
	async run(
		targets: BulkUpdateTarget[],
		options: BulkUpdateOptions,
		hooks: { signal?: AbortSignal; onProgress?: (progress: BatchProgress<BulkUpdateTarget>) => void } = {},
	): Promise<BulkUpdateResult> {
		const lookups = this.createLookups(targets);
		return await runBatch({
			items: targets,
			process: target => this.updateTarget(target, options, lookups),
			groupBy: target => target.dataSource ?? '',
			concurrency: BULK_UPDATE_CONCURRENCY,
			signal: hooks.signal,
			onProgress: hooks.onProgress,
		});
	}

	/**
	 * One chunked lookup per data source whose api can fetch several entries per request (BGG: 20 games per `/thing`).
	 * Ids are chunked in the order the batch processes them, so each request covers the notes that are about to run.
	 */
	private createLookups(targets: BulkUpdateTarget[]): Map<string, ChunkedLookup<MediaTypeModel, MDBError>> {
		const idsBySource = new Map<string, string[]>();
		for (const target of targets) {
			if (!target.skipReason && target.id && target.dataSource) {
				idsBySource.set(target.dataSource, [...(idsBySource.get(target.dataSource) ?? []), target.id]);
			}
		}

		const lookups = new Map<string, ChunkedLookup<MediaTypeModel, MDBError>>();
		for (const [dataSource, ids] of idsBySource) {
			const api = this.plugin.apiManager.getApiByName(dataSource);
			if (isBatchLookupAPIModel(api) && ids.length > 1) {
				lookups.set(dataSource, new ChunkedLookup(ids, api.maxIdsPerRequest, chunk => api.getByIds(chunk)));
			}
		}
		return lookups;
	}

	private async updateTarget(
		target: BulkUpdateTarget,
		options: BulkUpdateOptions,
		lookups: Map<string, ChunkedLookup<MediaTypeModel, MDBError>>,
	): Promise<Outcome<NoteUpdateSummary, MDBError>> {
		if (target.skipReason || !target.id || !target.dataSource) {
			return skipped();
		}

		const lookup = lookups.get(target.dataSource);
		const modelResult = lookup ? await lookup.load(target.id) : await this.plugin.apiManager.queryDetailedInfoById(target.id, target.dataSource);
		if (!modelResult.ok) {
			return failure(modelResult.error);
		}
		if (!modelResult.value) {
			return failure({
				kind: MDBErrorKind.Api,
				message: `MDB | ${target.dataSource} returned nothing for id ${target.id}`,
				userMessage: `No entry found for id ${target.id}.`,
			});
		}

		const { dryRun } = options;
		const fileHelper = this.plugin.fileHelper;
		const updateResult =
			options.mode === BulkUpdateMode.Recreate
				? await fileHelper.recreateNoteInPlace(target.file, modelResult.value, { dryRun })
				: await fileHelper.updateNoteMerging(target.file, modelResult.value, {
						dryRun,
						onlyProperties: options.mode === BulkUpdateMode.Fields ? (options.fields ?? []) : undefined,
					});
		return updateResult.ok ? success(updateResult.value) : failure(updateResult.error);
	}

	/** Writes the report note to the vault root. Undefined when it could not be written; the failure is logged. */
	async writeReport(result: BulkUpdateResult, options: BulkUpdateOptions): Promise<TFile | undefined> {
		const date = new Date();
		const path = `MDB - ${options.dryRun ? 'bulk update preview' : 'bulk update'} ${dateTimeToString(date)}.md`;
		try {
			return await this.plugin.app.vault.create(path, formatBulkUpdateReport(result, options, date));
		} catch (cause) {
			Logger.warn('MDB | failed to write the bulk update report', cause);
			return undefined;
		}
	}
}

function identityValue(value: unknown): string | undefined {
	if (typeof value === 'number' && Number.isFinite(value)) {
		return String(value);
	}
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Mirrors the `manga` -> `comicManga` migration of `PropertyMapper.convertObjectBack`. */
function normalizeType(value: unknown): string | undefined {
	return value === 'manga' ? 'comicManga' : typeof value === 'string' ? value : undefined;
}
