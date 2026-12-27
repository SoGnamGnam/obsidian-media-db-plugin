import type { TFile } from 'obsidian';
import { Notice } from 'obsidian';
import type { BggCollectionItem } from 'packages/obsidian/src/api/apis/BoardGameGeekAPI';
import type MediaDbPlugin from 'packages/obsidian/src/main';
import { BatchProgressModal } from 'packages/obsidian/src/modals/BatchProgressModal';
import { BggImportModal } from 'packages/obsidian/src/modals/BggImportModal';
import type { MediaTypeModel } from 'packages/obsidian/src/models/MediaTypeModel';
import type { BatchProgress, BatchResult } from 'packages/obsidian/src/utils/BatchRunner';
import { formatBatchReport, runBatch } from 'packages/obsidian/src/utils/BatchRunner';
import type { BggAccount } from 'packages/obsidian/src/utils/BggCollectionSync';
import { planBggSync } from 'packages/obsidian/src/utils/BggCollectionSync';
import { groupPlaysByGame } from 'packages/obsidian/src/utils/BggPlays';
import { ChunkedLookup } from 'packages/obsidian/src/utils/ChunkedLookup';
import { Logger } from 'packages/obsidian/src/utils/Logger';
import type { MDBError } from 'packages/obsidian/src/utils/MDBError';
import { MDBErrorKind, toMdbError } from 'packages/obsidian/src/utils/MDBError';
import type { Outcome, Result } from 'packages/obsidian/src/utils/result';
import { failure, ok, OutcomeStatus, success } from 'packages/obsidian/src/utils/result';
import { dateTimeToString } from 'packages/obsidian/src/utils/Utils';

/** Why a game is in the collection. A game can be in several groups; `other` is only for those in none of the rest. */
export const BGG_IMPORT_GROUPS = ['owned', 'played', 'wanted', 'other'] as const;
export type BggImportGroup = (typeof BGG_IMPORT_GROUPS)[number];
export const DEFAULT_BGG_IMPORT_GROUPS: readonly BggImportGroup[] = ['owned', 'played'];

const WANTED_STATUSES = ['want', 'wanttoplay', 'wanttobuy', 'wishlist', 'preordered'];

/** A collection game without a note. */
export interface BggMissingGame {
	item: BggCollectionItem;
	isExpansion: boolean;
}

export interface BggImportFilter {
	groups: readonly BggImportGroup[];
	expansions: boolean;
}

export interface BggMissingGames {
	account: BggAccount;
	games: BggMissingGame[];
}

export interface BggImportResult {
	/** The note created, or in a dry run the one that would be. */
	path: string;
}

export type BggImportRun = BatchResult<BggMissingGame, BggImportResult>;

export function bggImportGroups(item: BggCollectionItem): BggImportGroup[] {
	const groups: BggImportGroup[] = [];
	if (item.statuses.includes('own')) {
		groups.push('owned');
	}
	// the same rule the sync uses for `played`
	if (item.numPlays > 0 || item.rating !== undefined) {
		groups.push('played');
	}
	if (item.statuses.some(status => WANTED_STATUSES.includes(status))) {
		groups.push('wanted');
	}
	return groups.length > 0 ? groups : ['other'];
}

export function filterMissingGames(games: BggMissingGame[], filter: BggImportFilter): BggMissingGame[] {
	return games.filter(game => (filter.expansions || !game.isExpansion) && bggImportGroups(game.item).some(group => filter.groups.includes(group)));
}

/** The collection games no note has, by name. A game with several copies in the collection is listed once. */
export function findMissingGames(collection: BggCollectionItem[], notedIds: Set<string>, expansionIds: Set<string>): BggMissingGame[] {
	const byId = new Map(collection.map(item => [item.id, item]));
	return [...byId.values()]
		.filter(item => !notedIds.has(item.id))
		.map(item => ({ item, isExpansion: expansionIds.has(item.id) || item.subtype === 'boardgameexpansion' }))
		.sort((a, b) => a.item.name.localeCompare(b.item.name));
}

export function formatBggImportReport(run: BggImportRun, meta: { username: string; dryRun: boolean }, date: Date): string {
	const title = `${meta.dryRun ? 'BGG import preview' : 'BGG import'} ${dateTimeToString(date)}`;
	const [heading, ...rest] = formatBatchReport(title, run, entry => ({
		label: `${entry.item.item.name.replace(/\|/g, '\\|')} (${entry.item.item.id})`,
		detail: entry.status === OutcomeStatus.Ok ? `${meta.dryRun ? 'would be created' : 'created'}: [[${entry.data.path}]]` : undefined,
	})).split('\n\n');
	const header = [`- User: ${meta.username}`, ...(meta.dryRun ? ['- Dry run: nothing was written'] : [])].join('\n');
	return [heading, header, ...rest].join('\n\n');
}

const fail = (message: string, kind: MDBErrorKind): Outcome<never, MDBError> => failure({ kind, message, userMessage: message });

/**
 * Creates the notes of the BGG collection games the vault does not have yet, already synced: the `bgg_*` fields, the
 * user's fields and the plays table are filled in like {@link BggCollectionSync} would. An existing note is never touched.
 */
export class BggMissingImporter {
	constructor(readonly plugin: MediaDbPlugin) {}

	async findMissing(accountName?: string): Promise<Result<BggMissingGames, MDBError>> {
		const { bggSync } = this.plugin;
		const accountResult = await bggSync.fetchAccount(accountName);
		if (!accountResult.ok) {
			return accountResult;
		}
		const account = accountResult.value;
		// asked for separately: in the full collection BGG lists expansions as plain board games
		const expansionsResult = await account.api.getCollection(account.username, 'boardgameexpansion');
		if (!expansionsResult.ok) {
			return expansionsResult;
		}
		const notedIds = new Set(bggSync.findNotes().map(note => note.id));
		const expansionIds = new Set(expansionsResult.value.map(item => item.id));
		return ok({ account, games: findMissingGames(account.collection, notedIds, expansionIds) });
	}

	async run(
		games: BggMissingGame[],
		account: BggAccount,
		options: { dryRun: boolean; signal?: AbortSignal; onProgress?: (progress: BatchProgress<BggMissingGame>) => void },
	): Promise<BggImportRun> {
		const { api } = account;
		const lookup = new ChunkedLookup(
			games.map(game => game.item.id),
			api.maxIdsPerRequest,
			ids => api.getByIds(ids),
		);
		const playsByGame = groupPlaysByGame(account.plays);
		// two games can share title and year; the second must fail here instead of prompting for an overwrite
		const claimedPaths = new Set<string>();

		return await runBatch({
			items: games,
			concurrency: 3,
			signal: options.signal,
			onProgress: options.onProgress,
			process: async ({ item }): Promise<Outcome<BggImportResult, MDBError>> => {
				const modelResult = await lookup.load(item.id);
				if (!modelResult.ok) {
					return failure(modelResult.error);
				}
				const model = modelResult.value;
				if (!model) {
					return fail(`BGG returned nothing for id ${item.id}.`, MDBErrorKind.Api);
				}

				const targetResult = await this.plugin.fileHelper.resolveNoteTarget(model);
				if (!targetResult.ok) {
					return failure(targetResult.error);
				}
				const { path, existing } = targetResult.value;
				if (existing || claimedPaths.has(path.toLowerCase())) {
					return fail(`A note that is not this BGG game already exists at ${path}.`, MDBErrorKind.Validation);
				}
				claimedPaths.add(path.toLowerCase());
				if (options.dryRun) {
					return success({ path });
				}
				return await this.createNote(model, item, { plays: playsByGame.get(item.id) ?? [], username: account.username });
			},
		});
	}

	private async createNote(
		model: MediaTypeModel,
		item: BggCollectionItem,
		playData: { plays: BggAccount['plays']; username: string },
	): Promise<Outcome<BggImportResult, MDBError>> {
		const { app, bggSync, fileHelper } = this.plugin;
		const createResult = await fileHelper.createMediaDbNoteFromModel(model, { attachTemplate: true, openNote: false });
		if (!createResult.ok) {
			return failure(createResult.error);
		}
		const file = createResult.value;
		try {
			// read from the file: the metadata cache has not caught up with a note this new
			const content = await app.vault.read(file);
			const current = fileHelper.getMetaDataFromFileContent(content);
			const plan = planBggSync(current, item, bggSync.noteKeys(), new Date().toISOString(), { ...playData, content });
			// the sync leaves `wishlist` to the user; a new note has no choice of theirs to respect yet
			if ('wishlist' in current && item.statuses.includes('wishlist')) {
				plan.write.wishlist = true;
			}
			await bggSync.writePlan(file, plan);
			return success({ path: file.path });
		} catch (cause) {
			const message = `${file.path} was created, but its BGG data could not be written. Run the BGG sync to fill it in.`;
			return failure(toMdbError(cause, { kind: MDBErrorKind.Vault, message, userMessage: message }));
		}
	}

	/** The command: reads the collection, asks which games to import, runs behind a progress modal and writes the report. */
	async open(): Promise<void> {
		const notice = new Notice('MDB | Reading the BoardGameGeek collection…', 0);
		const missingResult = await this.findMissing();
		notice.hide();
		if (!missingResult.ok) {
			new Notice(`MDB | ${missingResult.error.userMessage ?? missingResult.error.message}`, 10000);
			return;
		}
		const { account, games } = missingResult.value;
		if (games.length === 0) {
			new Notice('MDB | Every game of the BoardGameGeek collection already has a note.');
			return;
		}

		const selected = await new Promise<BggMissingGame[] | undefined>(resolve => new BggImportModal(this.plugin.app, games, resolve).open());
		if (!selected) {
			return;
		}
		const controller = new AbortController();
		const progressModal = new BatchProgressModal<BggMissingGame>(
			this.plugin.app,
			'BoardGameGeek import',
			selected.length,
			game => game.item.name,
			() => controller.abort(),
		);
		progressModal.open();
		const run = await this.run(selected, account, { dryRun: false, signal: controller.signal, onProgress: progress => progressModal.setProgress(progress) });
		progressModal.finish(run, await this.writeReport(run, { username: account.username, dryRun: false }));
	}

	/** Writes the report note to the vault root. Undefined when it could not be written; the failure is logged. */
	async writeReport(run: BggImportRun, meta: { username: string; dryRun: boolean }): Promise<TFile | undefined> {
		const date = new Date();
		const path = `MDB - bgg import${meta.dryRun ? ' preview' : ''} ${dateTimeToString(date)}.md`;
		try {
			return await this.plugin.app.vault.create(path, formatBggImportReport(run, meta, date));
		} catch (cause) {
			Logger.warn('MDB | failed to write the BGG import report', cause);
			return undefined;
		}
	}
}
