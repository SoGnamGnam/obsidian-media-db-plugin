import type { TFile } from 'obsidian';
import type { BggCollectionItem } from 'packages/obsidian/src/api/apis/BoardGameGeekAPI';
import { BoardGameGeekAPI } from 'packages/obsidian/src/api/apis/BoardGameGeekAPI';
import type MediaDbPlugin from 'packages/obsidian/src/main';
import type { BatchResult } from 'packages/obsidian/src/utils/BatchRunner';
import { runBatch } from 'packages/obsidian/src/utils/BatchRunner';
import { describeNoteUpdate, formatChangesTable, formatReportValue } from 'packages/obsidian/src/utils/BulkUpdateHelper';
import type { NoteUpdateSummary } from 'packages/obsidian/src/utils/frontmatterMerge';
import { diffFrontmatter, getOwnedProperties, toNoteUpdateSummary } from 'packages/obsidian/src/utils/frontmatterMerge';
import type { MDBError } from 'packages/obsidian/src/utils/MDBError';
import { MDBErrorKind, toMdbError } from 'packages/obsidian/src/utils/MDBError';
import type { Metadata } from 'packages/obsidian/src/utils/MediaDbFileHelper';
import { MediaType } from 'packages/obsidian/src/utils/MediaType';
import type { Outcome, Result } from 'packages/obsidian/src/utils/result';
import { err, failure, ok, OutcomeStatus, success } from 'packages/obsidian/src/utils/result';
import type { SyncOptions, SyncOutcome, SyncProvider } from 'packages/obsidian/src/utils/SyncProvider';
import { dateTimeToString, markdownTable } from 'packages/obsidian/src/utils/Utils';

/** Written along with any other change, never on its own, so an unchanged note stays untouched. */
const SYNCED_AT_KEY = 'bgg_syncedAt';

/** The note keys the sync writes besides its own `bgg_*` ones; played and personalRating may be remapped. */
export interface BggNoteKeys {
	owned: string;
	played?: string;
	personalRating?: string;
}

export interface BggSyncTarget {
	file: TFile;
	id: string;
	item?: BggCollectionItem;
}

export type BggSyncResult = BatchResult<BggSyncTarget, NoteUpdateSummary>;

/**
 * What BGG says a note should hold. BGG wins: `owned` and `played` follow the collection, `personalRating` follows the
 * BGG rating (1-10, stored ×10 like the vault's 0-100 ratings) when there is one. A game that is not in the collection is
 * no longer owned; its `bgg_status` is cleared if an earlier sync wrote one. `wishlist` stays the user's.
 */
export function bggSyncValues(item: BggCollectionItem | undefined, current: Metadata, keys: BggNoteKeys): Metadata {
	const values: Metadata = {};
	if (!item) {
		// not owned any more (BGG-6); played is left alone, since a missing game says nothing about plays
		values[keys.owned] = false;
		if ('bgg_status' in current) {
			values.bgg_status = [];
		}
		return values;
	}

	values.bgg_rating = item.rating ?? null;
	values.bgg_status = item.statuses;
	values.bgg_wishlistPriority = item.wishlistPriority ?? null;
	values.bgg_numPlays = item.numPlays;
	values.bgg_comment = item.comment;
	values[keys.owned] = item.statuses.includes('own');
	if (keys.played) {
		// a rating counts as played: many games get rated on BGG without logging their plays
		values[keys.played] = item.numPlays > 0 || item.rating !== undefined;
	}
	if (keys.personalRating && item.rating !== undefined) {
		values[keys.personalRating] = Math.round(item.rating * 10);
	}
	return values;
}

/** The changes a sync makes to one note. `bgg_syncedAt` is not listed and only comes along with a real change. */
export function planBggSync(current: Metadata, item: BggCollectionItem | undefined, keys: BggNoteKeys, now: string): { summary: NoteUpdateSummary; write: Metadata } {
	const values = bggSyncValues(item, current, keys);
	const summary = toNoteUpdateSummary(diffFrontmatter(current, { ...current, ...values }), SYNCED_AT_KEY);
	const write: Metadata = {};
	for (const change of summary.changes) {
		write[change.key] = values[change.key];
	}
	if (summary.changed) {
		write[SYNCED_AT_KEY] = now;
	}
	return { summary, write };
}

export function formatBggSyncReport(result: BggSyncResult, missing: BggCollectionItem[], meta: { username: string; dryRun: boolean; collectionSize: number }, date: Date): string {
	const changed = result.entries.filter(entry => entry.status === OutcomeStatus.Ok && entry.data.changed);
	const errors = result.entries.filter(entry => entry.status === OutcomeStatus.Error);
	const lines = [
		`# ${meta.dryRun ? 'BGG sync preview' : 'BGG sync'} ${dateTimeToString(date)}`,
		'',
		`- User: ${meta.username}`,
		`- Collection: ${meta.collectionSize} games, ${meta.collectionSize - missing.length} with a note, ${missing.length} not in the vault`,
		`- Notes: ${changed.length} ${meta.dryRun ? 'would change' : 'changed'}, ${result.ok - changed.length} up to date, ${errors.length} failed`,
		...(meta.dryRun ? ['- Dry run: nothing was written'] : []),
	];

	if (errors.length > 0) {
		lines.push(
			'',
			'## Errors',
			'',
			markdownTable([
				['note', 'error'],
				...errors.map(entry => [
					`[[${entry.item.file.path}]]`,
					entry.status === OutcomeStatus.Error ? formatReportValue(entry.error.userMessage ?? entry.error.message) : '',
				]),
			]).trimEnd(),
		);
	}
	if (changed.length > 0) {
		lines.push('', '## Changes');
		for (const entry of changed) {
			if (entry.status === OutcomeStatus.Ok) {
				lines.push('', `### [[${entry.item.file.path}]]`, '', formatChangesTable(entry.data.changes).trimEnd());
			}
		}
	}
	if (missing.length > 0) {
		lines.push(
			'',
			'## In the collection, not in the vault',
			'',
			markdownTable([
				['game', 'id', 'status', 'plays', 'rating'],
				...missing.map(item => [
					formatReportValue(item.name),
					item.id,
					item.statuses.join(', '),
					String(item.numPlays),
					item.rating === undefined ? '' : String(item.rating),
				]),
			]).trimEnd(),
		);
	}
	return `${lines.join('\n')}\n`;
}

/**
 * Mirrors a BGG collection into the board game notes already in the vault, matched by BGG id. One way: nothing is
 * written back to BGG. Games without a note are only listed (importing them is BGG-4).
 */
export class BggCollectionSync implements SyncProvider {
	readonly id = 'bgg';
	readonly name = 'BoardGameGeek collection';

	constructor(readonly plugin: MediaDbPlugin) {}

	async sync(options: SyncOptions): Promise<Result<SyncOutcome, MDBError>> {
		const username = (options.account ?? this.plugin.settings.BoardgameGeekUsername ?? '').trim();
		if (!username) {
			const message = 'Set your BoardGameGeek username in the settings (BoardGameGeek sync) first.';
			return err({ kind: MDBErrorKind.Validation, message, userMessage: message });
		}
		const api = this.plugin.apiManager.getApiByName('BoardGameGeekAPI');
		if (!(api instanceof BoardGameGeekAPI)) {
			return err({ kind: MDBErrorKind.Validation, message: 'MDB | BoardGameGeekAPI not registered', userMessage: 'The BoardGameGeek API is not available.' });
		}

		const collectionResult = await api.getCollection(username);
		if (!collectionResult.ok) {
			return collectionResult;
		}
		const collection = collectionResult.value;

		const date = new Date();
		const { result, missing } = await this.apply(collection, options.dryRun, date.toISOString());
		const report = formatBggSyncReport(result, missing, { username, dryRun: options.dryRun, collectionSize: collection.length }, date);
		const changed = result.entries.filter(entry => entry.status === OutcomeStatus.Ok && entry.data.changed).length;

		return ok({
			summary: `BGG sync${options.dryRun ? ' preview' : ''}: ${changed} notes ${options.dryRun ? 'would change' : 'changed'}, ${result.errors} failed, ${missing.length} collection games not in the vault.`,
			report,
			data: {
				username,
				dryRun: options.dryRun,
				collection: collection.length,
				notes: result.total,
				changed,
				errors: result.errors,
				entries: result.entries
					.filter(entry => entry.status !== OutcomeStatus.Ok || entry.data.changed)
					.map(entry => ({
						path: entry.item.file.path,
						status: entry.status,
						detail:
							entry.status === OutcomeStatus.Ok
								? describeNoteUpdate(entry.data)
								: entry.status === OutcomeStatus.Error
									? (entry.error.userMessage ?? entry.error.message)
									: undefined,
						changes:
							entry.status === OutcomeStatus.Ok
								? entry.data.changes.map(change => ({ field: change.key, kind: change.kind, before: change.before, after: change.after }))
								: undefined,
					})),
				missing,
			},
		});
	}

	/** Plans and (unless `dryRun`) writes the changes for every BGG board game note. */
	async apply(collection: BggCollectionItem[], dryRun: boolean, now: string): Promise<{ result: BggSyncResult; missing: BggCollectionItem[] }> {
		const byId = new Map(collection.map(item => [item.id, item]));
		const targets = this.findNotes().map(target => ({ ...target, item: byId.get(target.id) }));
		const noted = new Set(targets.map(target => target.id));
		const missing = collection.filter(item => !noted.has(item.id));
		const keys = this.noteKeys();

		const result = await runBatch({
			items: targets,
			// no network here, only the vault: a few at once keeps the writes quick without flooding the metadata cache
			concurrency: 8,
			process: async (target): Promise<Outcome<NoteUpdateSummary, MDBError>> => {
				const current = this.plugin.fileHelper.getMetadataFromFileCache(target.file);
				const { summary, write } = planBggSync(current, target.item, keys, now);
				if (dryRun || !summary.changed) {
					return success(summary);
				}
				try {
					await this.plugin.app.fileManager.processFrontMatter(target.file, (frontmatter: Metadata) => Object.assign(frontmatter, write));
					return success(summary);
				} catch (cause) {
					return failure(toMdbError(cause, { kind: MDBErrorKind.Vault, message: `MDB | failed to write ${target.file.path}`, userMessage: 'Failed to write the note.' }));
				}
			},
		});
		return { result, missing };
	}

	/** The board game notes that come from BGG, by BGG id. */
	private findNotes(): { file: TFile; id: string }[] {
		const { vault, metadataCache } = this.plugin.app;
		const notes: { file: TFile; id: string }[] = [];
		for (const file of vault.getMarkdownFiles()) {
			const frontmatter = metadataCache.getFileCache(file)?.frontmatter;
			const id: unknown = frontmatter?.id;
			if (
				frontmatter?.type === MediaType.BoardGame &&
				frontmatter.dataSource === 'BoardGameGeekAPI' &&
				(typeof id === 'string' || typeof id === 'number') &&
				String(id).trim()
			) {
				notes.push({ file, id: String(id).trim() });
			}
		}
		return notes.sort((a, b) => a.file.path.localeCompare(b.file.path));
	}

	private noteKeys(): BggNoteKeys {
		const mappings = this.plugin.settings.propertyMappingModels.find(model => model.type === MediaType.BoardGame)?.properties ?? [];
		const owned = getOwnedProperties(mappings);
		// a property mapped to Remove has no key, and the sync then leaves it out
		const keyOf = (property: string): string | undefined => {
			const match = owned.find(candidate => candidate.property === property);
			return match ? (match.targetKey ?? undefined) : property;
		};
		return { owned: 'owned', played: keyOf('played'), personalRating: keyOf('personalRating') };
	}
}
