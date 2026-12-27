import type { TFile, TFolder } from 'obsidian';
import { TFile as TFileClass } from 'obsidian';
import type MediaDbPlugin from 'packages/obsidian/src/main';
import type { MediaTypeModel } from 'packages/obsidian/src/models/MediaTypeModel';
import type { BatchEntry, BatchProgress, BatchResult } from 'packages/obsidian/src/utils/BatchRunner';
import { formatBatchReport, runBatch } from 'packages/obsidian/src/utils/BatchRunner';
import { Logger } from 'packages/obsidian/src/utils/Logger';
import type { MDBError } from 'packages/obsidian/src/utils/MDBError';
import { MDBErrorKind } from 'packages/obsidian/src/utils/MDBError';
import type { Outcome, Result } from 'packages/obsidian/src/utils/result';
import { err, failure, ok, OutcomeStatus, skipped, success } from 'packages/obsidian/src/utils/result';
import { dateTimeToString } from 'packages/obsidian/src/utils/Utils';

export type ImportLookup = 'title' | 'id';

/** What to do when the note an entry belongs in already exists. */
export type ImportOnExisting = 'error' | 'merge' | 'overwrite';

export interface FolderImportOptions {
	api: string;
	lookup: ImportLookup;
	/** Frontmatter property holding the title or id to look up. */
	field: string;
	/** Carry the source note's body and extra frontmatter into the new note. */
	append: boolean;
	onExisting: ImportOnExisting;
	dryRun: boolean;
}

export interface FolderImportSource {
	file: TFile;
	lookupValue?: string;
	/** Frontmatter `year`, used to break a tie between results with the same title. */
	year?: string;
	skipReason?: string;
}

export interface FolderImportResult {
	action: 'created' | 'overwritten' | 'updated' | 'up to date';
	/** Note written (or, in a dry run, that would be). */
	path: string;
	match: { id: string; title: string; year: string };
}

export type FolderImportRun = BatchResult<FolderImportSource, FolderImportResult>;

const fail = (message: string, kind: MDBErrorKind = MDBErrorKind.Validation): Outcome<never, MDBError> => failure({ kind, message, userMessage: message });

/** Candidates listed when a title is ambiguous. */
const MAX_CANDIDATES = 5;

/** Title comparison key: case, accents, punctuation, trademark signs and spacing do not count. */
export function normalizeTitle(title: string): string {
	return title
		.replace(/[™®©]/g, '')
		.normalize('NFKD')
		.replace(/\p{M}/gu, '')
		.toLowerCase()
		.replace(/&/g, ' and ')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();
}

/**
 * The search result a title lookup may take without asking: the only one whose title (or English title) is exactly the
 * looked up one. Several exact matches are told apart by year when the note has one; anything else is an error that
 * names the candidates, so the user can rerun the note by id.
 */
export function pickExactTitleMatch<T extends Pick<MediaTypeModel, 'id' | 'title' | 'englishTitle' | 'year'>>(results: T[], title: string, year?: string): Result<T, string> {
	const wanted = normalizeTitle(title);
	const exact = results.filter(result => [result.title, result.englishTitle].some(candidate => candidate && normalizeTitle(candidate) === wanted));

	if (exact.length === 1) {
		return ok(exact[0]);
	}
	if (exact.length > 1) {
		const sameYear = year ? exact.filter(result => String(result.year) === year) : [];
		if (sameYear.length === 1) {
			return ok(sameYear[0]);
		}
		// the ones from the note's year first, since those are the likely ones; the list is cut so a report row stays readable
		const ordered = [...sameYear, ...exact.filter(result => !sameYear.includes(result))];
		const shown = ordered.slice(0, MAX_CANDIDATES).map(result => `${result.title} (${result.year || '?'}, id ${result.id})`);
		const more = ordered.length > MAX_CANDIDATES ? ` and ${ordered.length - MAX_CANDIDATES} more` : '';
		const candidates = `${shown.join('; ')}${more}`;
		return err(`${exact.length} results titled "${title}"${year ? ` (none or several from ${year})` : ''}: ${candidates}. Import it by id.`);
	}
	if (results.length === 0) {
		return err(`No results for "${title}".`);
	}
	const closest = results
		.slice(0, 3)
		.map(result => `${result.title} (${result.year || '?'})`)
		.join('; ');
	return err(`No result titled exactly "${title}" among ${results.length}. Closest: ${closest}.`);
}

/** The notes directly in `folder` that can be imported; Media DB notes and notes without the lookup field are kept with a skip reason. */
export function selectImportSources(folder: TFolder, getFrontmatter: (file: TFile) => Record<string, unknown> | undefined, field: string): FolderImportSource[] {
	const sources: FolderImportSource[] = [];
	for (const child of folder.children) {
		if (!(child instanceof TFileClass) || child.extension !== 'md') {
			continue;
		}
		const frontmatter = getFrontmatter(child) ?? {};
		const raw = frontmatter[field];
		const lookupValue = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' ? String(raw) : undefined;
		const year = typeof frontmatter.year === 'string' || typeof frontmatter.year === 'number' ? String(frontmatter.year) : undefined;
		const source: FolderImportSource = { file: child, lookupValue, year };
		if (frontmatter.type && frontmatter.id && frontmatter.dataSource) {
			source.skipReason = 'already a Media DB note';
		} else if (!lookupValue) {
			source.skipReason = `no ${field} in frontmatter`;
		}
		sources.push(source);
	}
	return sources.sort((a, b) => a.file.path.localeCompare(b.file.path));
}

export function formatFolderImportReport(run: FolderImportRun, folder: string, options: FolderImportOptions, date: Date): string {
	const title = `${options.dryRun ? 'Import preview' : 'Import'} ${dateTimeToString(date)}`;
	const describe = (entry: BatchEntry<FolderImportSource, FolderImportResult>): { label: string; detail?: string } => ({
		label: `[[${entry.item.file.path}]]`,
		detail:
			entry.status === OutcomeStatus.Ok
				? `${options.dryRun ? `would be ${entry.data.action}` : entry.data.action}: [[${entry.data.path}]] (${entry.data.match.title}, ${entry.data.match.year || '?'}, id ${entry.data.match.id})`
				: entry.item.skipReason,
	});
	const header = [
		`- Folder: ${folder}`,
		`- API: ${options.api}, by ${options.lookup} from \`${options.field}\``,
		`- Existing notes: ${options.onExisting === 'error' ? 'left alone, reported as errors' : options.onExisting}`,
		...(options.dryRun ? ['- Dry run: nothing was written'] : []),
	].join('\n');
	const [heading, ...rest] = formatBatchReport(title, run, describe).split('\n\n');
	return [heading, header, ...rest].join('\n\n');
}

/**
 * Turns the notes of a folder into Media DB notes without asking anything: the CLI side of the bulk import modal.
 * A title lookup only takes an exact match ({@link pickExactTitleMatch}); an existing target note is only touched
 * with `merge` or `overwrite`. The source notes are never modified.
 */
export class FolderImporter {
	constructor(readonly plugin: MediaDbPlugin) {}

	findSources(folder: TFolder, field: string): FolderImportSource[] {
		return selectImportSources(folder, file => this.plugin.app.metadataCache.getFileCache(file)?.frontmatter, field);
	}

	async run(
		sources: FolderImportSource[],
		options: FolderImportOptions,
		hooks: { signal?: AbortSignal; onProgress?: (progress: BatchProgress<FolderImportSource>) => void } = {},
	): Promise<FolderImportRun> {
		return await runBatch({
			items: sources,
			process: source => this.importSource(source, options),
			// one api, so one group: the api's rate limiter paces the requests
			concurrency: 3,
			signal: hooks.signal,
			onProgress: hooks.onProgress,
		});
	}

	private async importSource(source: FolderImportSource, options: FolderImportOptions): Promise<Outcome<FolderImportResult, MDBError>> {
		if (source.skipReason || !source.lookupValue) {
			return skipped();
		}

		const modelOutcome = await this.lookUp(source.lookupValue, source.year, options);
		if (modelOutcome.status !== OutcomeStatus.Ok) {
			return modelOutcome;
		}
		const model = modelOutcome.data;
		const match = { id: model.id, title: model.title, year: model.year };

		const { fileHelper } = this.plugin;
		const targetResult = await fileHelper.resolveNoteTarget(model);
		if (!targetResult.ok) {
			return failure(targetResult.error);
		}
		const { existing, path } = targetResult.value;

		if (existing && options.onExisting === 'error') {
			return fail(`A note already exists at ${path}. Pass merge or overwrite.`);
		}
		if (existing && options.onExisting === 'overwrite' && existing.path === source.file.path) {
			return fail(`${path} is the source note itself; overwrite would replace it. Use merge.`);
		}

		if (existing && options.onExisting === 'merge') {
			const updateResult = await fileHelper.updateNoteMerging(existing, model, { dryRun: options.dryRun });
			if (!updateResult.ok) {
				return failure(updateResult.error);
			}
			return success({ action: updateResult.value.changed ? 'updated' : 'up to date', path: existing.path, match });
		}

		const action = existing ? 'overwritten' : 'created';
		if (options.dryRun) {
			return success({ action, path, match });
		}
		const createResult = await fileHelper.createMediaDbNoteFromModel(model, {
			attachTemplate: true,
			attachFile: options.append ? source.file : undefined,
			openNote: false,
			overwriteConfirmed: Boolean(existing),
		});
		return createResult.ok ? success({ action, path: createResult.value.path, match }) : failure(createResult.error);
	}

	private async lookUp(value: string, year: string | undefined, options: FolderImportOptions): Promise<Outcome<MediaTypeModel, MDBError>> {
		const { apiManager } = this.plugin;
		let id = value;
		if (options.lookup === 'title') {
			const searchResult = await apiManager.query(value, [options.api]);
			if (!searchResult.ok) {
				return failure(searchResult.error);
			}
			const picked = pickExactTitleMatch(searchResult.value.items, value, year);
			if (!picked.ok) {
				return fail(picked.error, MDBErrorKind.Api);
			}
			id = picked.value.id;
		}

		const detailResult = await apiManager.queryDetailedInfoById(id, options.api);
		if (!detailResult.ok) {
			return failure(detailResult.error);
		}
		return detailResult.value ? success(detailResult.value) : fail(`${options.api} returned nothing for id ${id}.`, MDBErrorKind.Api);
	}

	async writeReport(run: FolderImportRun, folder: string, options: FolderImportOptions): Promise<TFile | undefined> {
		const date = new Date();
		const path = `MDB - ${options.dryRun ? 'import preview' : 'import'} ${dateTimeToString(date)}.md`;
		try {
			return await this.plugin.app.vault.create(path, formatFolderImportReport(run, folder, options, date));
		} catch (cause) {
			Logger.warn('MDB | failed to write the import report', cause);
			return undefined;
		}
	}
}
