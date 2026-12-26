import type { TFile } from 'obsidian';
import type MediaDbPlugin from 'packages/obsidian/src/main';
import { BulkUpdateModal } from 'packages/obsidian/src/modals/BulkUpdateModal';
import { BulkUpdateProgressModal } from 'packages/obsidian/src/modals/BulkUpdateProgressModal';
import type { BatchEntry, BatchProgress, BatchReportRow, BatchResult } from 'packages/obsidian/src/utils/BatchRunner';
import { formatBatchReport, runBatch } from 'packages/obsidian/src/utils/BatchRunner';
import type { NoteUpdateSummary } from 'packages/obsidian/src/utils/frontmatterMerge';
import { Logger } from 'packages/obsidian/src/utils/Logger';
import type { MDBError } from 'packages/obsidian/src/utils/MDBError';
import { MDBErrorKind } from 'packages/obsidian/src/utils/MDBError';
import type { MediaType } from 'packages/obsidian/src/utils/MediaType';
import { MEDIA_TYPES } from 'packages/obsidian/src/utils/MediaTypeManager';
import type { Outcome } from 'packages/obsidian/src/utils/result';
import { failure, OutcomeStatus, skipped, success } from 'packages/obsidian/src/utils/result';
import { dateTimeToString } from 'packages/obsidian/src/utils/Utils';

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

export interface BulkUpdateOptions {
	mediaTypes: MediaType[];
	/** Compute and report the changes without writing anything. */
	dryRun: boolean;
}

export type BulkUpdateResult = BatchResult<BulkUpdateTarget, NoteUpdateSummary>;

/**
 * Picks the Media DB notes of the given types. `id`, `dataSource` and `type` are locked against remapping,
 * so they are read straight from the frontmatter, whatever property mapping the note was written with.
 */
export function selectBulkUpdateTargets(files: TFile[], getFrontmatter: (file: TFile) => Record<string, unknown> | undefined, mediaTypes: MediaType[]): BulkUpdateTarget[] {
	const wanted = new Set<string>(mediaTypes);
	const targets: BulkUpdateTarget[] = [];

	for (const file of files) {
		const frontmatter = getFrontmatter(file);
		const type = normalizeType(frontmatter?.type);
		if (!frontmatter || !type || !wanted.has(type)) {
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

/** One line describing what an update did (or would do) to a note. */
export function describeNoteUpdate(summary: NoteUpdateSummary): string {
	if (!summary.changed) {
		return 'up to date';
	}
	const parts: string[] = [];
	if (summary.updated.length > 0) {
		parts.push(`updated: ${summary.updated.join(', ')}`);
	}
	if (summary.added.length > 0) {
		parts.push(`added: ${summary.added.join(', ')}`);
	}
	if (summary.removed.length > 0) {
		parts.push(`migrated: ${summary.removed.join(', ')}`);
	}
	return parts.join('; ');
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
		`- Mode: ${options.dryRun ? 'dry run, nothing was written' : 'merge, manual edits kept'}`,
		`- ${options.dryRun ? 'Would change' : 'Changed'}: ${changed}, up to date: ${result.ok - changed}`,
	].join('\n');

	// the generic report starts with its own heading; the header goes right below it
	const report = formatBatchReport(title, result, describe);
	const [heading, ...rest] = report.split('\n\n');
	return [heading, header, ...rest].join('\n\n');
}

export class BulkUpdateHelper {
	readonly plugin: MediaDbPlugin;

	constructor(plugin: MediaDbPlugin) {
		this.plugin = plugin;
	}

	/** Asks for the options, runs the update behind a progress modal and writes the report. */
	async open(preselectedTypes: MediaType[] = MEDIA_TYPES): Promise<void> {
		const options = await new Promise<BulkUpdateOptions | undefined>(resolve => {
			new BulkUpdateModal(this.plugin, preselectedTypes, types => this.findTargets(types).length, resolve).open();
		});
		if (!options) {
			return;
		}

		const targets = this.findTargets(options.mediaTypes);
		const controller = new AbortController();
		const progressModal = new BulkUpdateProgressModal(this.plugin.app, options.dryRun, targets.length, () => controller.abort());
		progressModal.open();

		const result = await this.run(targets, options, { signal: controller.signal, onProgress: progress => progressModal.setProgress(progress) });
		const reportFile = await this.writeReport(result, options);
		progressModal.finish(result, reportFile);
	}

	findTargets(mediaTypes: MediaType[]): BulkUpdateTarget[] {
		const { vault, metadataCache } = this.plugin.app;
		return selectBulkUpdateTargets(vault.getMarkdownFiles(), file => metadataCache.getFileCache(file)?.frontmatter, mediaTypes);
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
		return await runBatch({
			items: targets,
			process: target => this.updateTarget(target, options.dryRun),
			groupBy: target => target.dataSource ?? '',
			concurrency: BULK_UPDATE_CONCURRENCY,
			signal: hooks.signal,
			onProgress: hooks.onProgress,
		});
	}

	private async updateTarget(target: BulkUpdateTarget, dryRun: boolean): Promise<Outcome<NoteUpdateSummary, MDBError>> {
		if (target.skipReason || !target.id || !target.dataSource) {
			return skipped();
		}

		const modelResult = await this.plugin.apiManager.queryDetailedInfoById(target.id, target.dataSource);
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

		const updateResult = await this.plugin.fileHelper.updateNoteMerging(target.file, modelResult.value, { dryRun });
		return updateResult.ok ? success(updateResult.value) : failure(updateResult.error);
	}

	private async writeReport(result: BulkUpdateResult, options: BulkUpdateOptions): Promise<TFile | undefined> {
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
