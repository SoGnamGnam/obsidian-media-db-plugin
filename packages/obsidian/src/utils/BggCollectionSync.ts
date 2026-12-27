import type { TFile } from 'obsidian';
import type { BggCollectionItem } from 'packages/obsidian/src/api/apis/BoardGameGeekAPI';
import { BoardGameGeekAPI } from 'packages/obsidian/src/api/apis/BoardGameGeekAPI';
import type MediaDbPlugin from 'packages/obsidian/src/main';
import type { BatchResult } from 'packages/obsidian/src/utils/BatchRunner';
import { runBatch } from 'packages/obsidian/src/utils/BatchRunner';
import type { BggPlay } from 'packages/obsidian/src/utils/BggPlays';
import { groupPlaysByGame, PLAYS_BLOCK, playStats, renderPlaysBlock } from 'packages/obsidian/src/utils/BggPlays';
import { describeNoteUpdate, formatChangesTable, formatReportValue } from 'packages/obsidian/src/utils/BulkUpdateHelper';
import type { FieldChange, NoteUpdateSummary } from 'packages/obsidian/src/utils/frontmatterMerge';
import { diffFrontmatter, getOwnedProperties, toNoteUpdateSummary } from 'packages/obsidian/src/utils/frontmatterMerge';
import type { MDBError } from 'packages/obsidian/src/utils/MDBError';
import { MDBErrorKind, toMdbError } from 'packages/obsidian/src/utils/MDBError';
import type { Metadata } from 'packages/obsidian/src/utils/MediaDbFileHelper';
import { MediaType } from 'packages/obsidian/src/utils/MediaType';
import type { Outcome, Result } from 'packages/obsidian/src/utils/result';
import { err, failure, ok, OutcomeStatus, success } from 'packages/obsidian/src/utils/result';
import type { SyncOptions, SyncOutcome, SyncProvider } from 'packages/obsidian/src/utils/SyncProvider';
import { extractManagedBlocks, replaceManagedBlock } from 'packages/obsidian/src/utils/SyncProvider';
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

/** What an account holds on BGG, as the sync and the import of missing games read it. */
export interface BggAccount {
	api: BoardGameGeekAPI;
	username: string;
	collection: BggCollectionItem[];
	plays: BggPlay[];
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

export interface BggPlaysInput {
	/** This game's plays, newest first. */
	plays: BggPlay[];
	username: string;
	/** The whole note, to place the plays table in. */
	content: string;
}

export interface BggSyncPlan {
	summary: NoteUpdateSummary;
	/** Frontmatter keys to set. */
	write: Metadata;
	/** The plays block to put in the body, when it changes; `null` removes it. */
	playsBlock?: string | null;
}

const PLAY_STAT_KEYS = ['bgg_firstPlayed', 'bgg_lastPlayed', 'bgg_wins', 'bgg_totalPlayMinutes'];

const rowsLabel = (rows: number): string => `${rows} ${rows === 1 ? 'row' : 'rows'}`;

const tableRows = (content: string): number => {
	const block = extractManagedBlocks(content).find(candidate => candidate.name === PLAYS_BLOCK)?.block ?? '';
	// header and separator rows do not count
	return Math.max(0, block.split('\n').filter(line => line.startsWith('|')).length - 2);
};

/**
 * The changes a sync makes to one note. `bgg_syncedAt` is not listed and only comes along with a real change. With
 * `plays`, the play aggregates and the plays table follow the logged plays; a logged play also makes the game played.
 */
export function planBggSync(current: Metadata, item: BggCollectionItem | undefined, keys: BggNoteKeys, now: string, plays?: BggPlaysInput): BggSyncPlan {
	const values = bggSyncValues(item, current, keys);
	let playsBlock: string | null | undefined;
	const extraChanges: FieldChange[] = [];

	if (plays) {
		if (plays.plays.length > 0 || PLAY_STAT_KEYS.some(key => key in current)) {
			Object.assign(values, playStats(plays.plays, plays.username));
		}
		if (plays.plays.length > 0 && keys.played) {
			values[keys.played] = true;
		}
		const block = renderPlaysBlock(plays.plays, plays.username);
		if (replaceManagedBlock(plays.content, PLAYS_BLOCK, block) !== plays.content) {
			playsBlock = block ?? null;
			const before = tableRows(plays.content);
			const after = block ? tableRows(block) : 0;
			extraChanges.push({
				key: 'plays table',
				kind: before === 0 ? 'added' : block ? 'updated' : 'removed',
				before: before ? rowsLabel(before) : undefined,
				after: block ? rowsLabel(after) : undefined,
			});
		}
	}

	const diff = diffFrontmatter(current, { ...current, ...values });
	for (const change of extraChanges) {
		diff.changes.push(change);
		(change.kind === 'added' ? diff.added : change.kind === 'removed' ? diff.removed : diff.updated).push(change.key);
	}
	const summary = toNoteUpdateSummary(diff, SYNCED_AT_KEY);
	const write: Metadata = {};
	for (const change of summary.changes) {
		if (change.key in values) {
			write[change.key] = values[change.key];
		}
	}
	if (summary.changed) {
		write[SYNCED_AT_KEY] = now;
	}
	return { summary, write, playsBlock };
}

export function formatBggSyncReport(
	result: BggSyncResult,
	missing: BggCollectionItem[],
	meta: { username: string; dryRun: boolean; collectionSize: number; plays?: number; unnotedPlays?: number },
	date: Date,
): string {
	const changed = result.entries.filter(entry => entry.status === OutcomeStatus.Ok && entry.data.changed);
	const errors = result.entries.filter(entry => entry.status === OutcomeStatus.Error);
	const lines = [
		`# ${meta.dryRun ? 'BGG sync preview' : 'BGG sync'} ${dateTimeToString(date)}`,
		'',
		`- User: ${meta.username}`,
		`- Collection: ${meta.collectionSize} games, ${meta.collectionSize - missing.length} with a note, ${missing.length} not in the vault`,
		...(meta.plays === undefined ? [] : [`- Plays: ${meta.plays} logged${meta.unnotedPlays ? `, ${meta.unnotedPlays} of games without a note` : ''}`]),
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
 * written back to BGG. Games without a note are only listed; `BggMissingImporter` creates them.
 */
export class BggCollectionSync implements SyncProvider {
	readonly id = 'bgg';
	readonly name = 'BoardGameGeek collection';

	constructor(readonly plugin: MediaDbPlugin) {}

	/** Reads the collection and every play of `account`, by default the one in the settings. */
	async fetchAccount(account?: string): Promise<Result<BggAccount, MDBError>> {
		const username = (account ?? this.plugin.settings.BoardgameGeekUsername ?? '').trim();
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
		const playsResult = await api.getPlays(username);
		if (!playsResult.ok) {
			return playsResult;
		}
		return ok({ api, username, collection: collectionResult.value, plays: playsResult.value });
	}

	async sync(options: SyncOptions): Promise<Result<SyncOutcome, MDBError>> {
		const accountResult = await this.fetchAccount(options.account);
		if (!accountResult.ok) {
			return accountResult;
		}
		const { username, collection, plays } = accountResult.value;

		const date = new Date();
		const { result, missing, unnotedPlays } = await this.apply(collection, options.dryRun, date.toISOString(), { plays, username });
		const report = formatBggSyncReport(result, missing, { username, dryRun: options.dryRun, collectionSize: collection.length, plays: plays.length, unnotedPlays }, date);
		const changed = result.entries.filter(entry => entry.status === OutcomeStatus.Ok && entry.data.changed).length;

		return ok({
			summary: `BGG sync${options.dryRun ? ' preview' : ''}: ${changed} notes ${options.dryRun ? 'would change' : 'changed'}, ${result.errors} failed, ${missing.length} collection games not in the vault.`,
			report,
			data: {
				username,
				dryRun: options.dryRun,
				collection: collection.length,
				plays: plays.length,
				unnotedPlays,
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
	async apply(
		collection: BggCollectionItem[],
		dryRun: boolean,
		now: string,
		playData?: { plays: BggPlay[]; username: string },
	): Promise<{ result: BggSyncResult; missing: BggCollectionItem[]; unnotedPlays: number }> {
		const byId = new Map(collection.map(item => [item.id, item]));
		const targets = this.findNotes().map(target => ({ ...target, item: byId.get(target.id) }));
		const noted = new Set(targets.map(target => target.id));
		const missing = collection.filter(item => !noted.has(item.id));
		const keys = this.noteKeys();
		const playsByGame = groupPlaysByGame(playData?.plays ?? []);
		const unnotedPlays = [...playsByGame.entries()].filter(([id]) => !noted.has(id)).reduce((sum, [, plays]) => sum + plays.length, 0);

		const result = await runBatch({
			items: targets,
			// no network here, only the vault: a few at once keeps the writes quick without flooding the metadata cache
			concurrency: 8,
			process: async (target): Promise<Outcome<NoteUpdateSummary, MDBError>> => {
				const current = this.plugin.fileHelper.getMetadataFromFileCache(target.file);
				const plays = playData
					? { plays: playsByGame.get(target.id) ?? [], username: playData.username, content: await this.plugin.app.vault.cachedRead(target.file) }
					: undefined;
				const plan = planBggSync(current, target.item, keys, now, plays);
				if (dryRun || !plan.summary.changed) {
					return success(plan.summary);
				}
				try {
					await this.writePlan(target.file, plan);
					return success(plan.summary);
				} catch (cause) {
					return failure(toMdbError(cause, { kind: MDBErrorKind.Vault, message: `MDB | failed to write ${target.file.path}`, userMessage: 'Failed to write the note.' }));
				}
			},
		});
		return { result, missing, unnotedPlays };
	}

	/** Writes a plan's frontmatter and plays table. Throws when the vault does. */
	async writePlan(file: TFile, { write, playsBlock }: BggSyncPlan): Promise<void> {
		await this.plugin.app.fileManager.processFrontMatter(file, (frontmatter: Metadata) => Object.assign(frontmatter, write));
		if (playsBlock !== undefined) {
			await this.plugin.app.vault.process(file, content => replaceManagedBlock(content, PLAYS_BLOCK, playsBlock ?? undefined));
		}
	}

	/** The board game notes that come from BGG, by BGG id. */
	findNotes(): { file: TFile; id: string }[] {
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

	noteKeys(): BggNoteKeys {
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
