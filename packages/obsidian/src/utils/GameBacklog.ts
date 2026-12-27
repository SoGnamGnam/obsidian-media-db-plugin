import { TFile } from 'obsidian';
import type MediaDbPlugin from 'packages/obsidian/src/main';
import type { MDBError } from 'packages/obsidian/src/utils/MDBError';
import { MDBErrorKind, toMdbError } from 'packages/obsidian/src/utils/MDBError';
import { MediaType } from 'packages/obsidian/src/utils/MediaType';
import type { Result } from 'packages/obsidian/src/utils/result';
import { fromPromise } from 'packages/obsidian/src/utils/result';
import { replaceManagedBlock, wrapManagedBlock } from 'packages/obsidian/src/utils/SyncProvider';
import { dateTimeToString, markdownTable } from 'packages/obsidian/src/utils/Utils';

export const GAME_BACKLOG_PATH = 'MDB - game backlog.md';
const BLOCK_NAME = 'game-backlog';

/** Where an unplayed game stands: a game that is both owned and on the wishlist counts as owned. */
export const GAME_BACKLOG_GROUPS = ['owned', 'wishlist', 'other'] as const;
export type GameBacklogGroup = (typeof GAME_BACKLOG_GROUPS)[number];

const GROUP_LABELS: Record<GameBacklogGroup, string> = { owned: 'Owned', wishlist: 'Wishlist', other: 'Neither owned nor on the wishlist' };

export interface GameBacklogEntry {
	path: string;
	title: string;
	group: GameBacklogGroup;
	main?: number;
	extra?: number;
	complete?: number;
}

export interface GameBacklogTotal {
	games: number;
	/** Sum of the known main story times, in hours. */
	mainHours: number;
	/** Games left out of the sum, because their main story time is not known. */
	withoutMain: number;
}

const isTrue = (value: unknown): boolean => value === true || value === 'true';

function toHours(value: unknown): number | undefined {
	const hours = typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : Number.NaN;
	return Number.isFinite(hours) && hours > 0 ? hours : undefined;
}

/** The backlog entry of a game note, or undefined when the game was played. `metadata` uses the model property names. */
export function toBacklogEntry(path: string, metadata: Record<string, unknown>): GameBacklogEntry | undefined {
	if (isTrue(metadata.played)) {
		return undefined;
	}
	return {
		path,
		title: path.replace(/^.*\//, '').replace(/\.md$/, ''),
		group: isTrue(metadata.owned) ? 'owned' : isTrue(metadata.wishlist) ? 'wishlist' : 'other',
		main: toHours(metadata.ttb_main),
		extra: toHours(metadata.ttb_extra),
		complete: toHours(metadata.ttb_complete),
	};
}

export function sumBacklog(entries: GameBacklogEntry[]): GameBacklogTotal {
	const known = entries.filter(entry => entry.main !== undefined);
	const sum = known.reduce((total, entry) => total + (entry.main ?? 0), 0);
	return { games: entries.length, mainHours: Math.round(sum * 10) / 10, withoutMain: entries.length - known.length };
}

/** Shortest main story first, games without one last. */
function byLength(a: GameBacklogEntry, b: GameBacklogEntry): number {
	return (a.main ?? Number.POSITIVE_INFINITY) - (b.main ?? Number.POSITIVE_INFINITY) || a.title.localeCompare(b.title);
}

/** The body of the backlog note: a table of totals, then the games of each group. */
export function formatGameBacklog(entries: GameBacklogEntry[], date: Date): string {
	const groups = GAME_BACKLOG_GROUPS.map(group => ({ label: GROUP_LABELS[group], entries: entries.filter(entry => entry.group === group).sort(byLength) })).filter(
		group => group.entries.length > 0,
	);
	const row = (label: string, total: GameBacklogTotal): string[] => [label, String(total.games), String(total.mainHours), String(total.withoutMain)];
	const totals = markdownTable([
		['unplayed games', 'games', 'main story hours', 'without a time'],
		...groups.map(group => row(group.label, sumBacklog(group.entries))),
		row('Total', sumBacklog(entries)),
	]);
	const hours = (value: number | undefined): string => (value === undefined ? '–' : String(value));
	const sections = groups.map(group => {
		const table = markdownTable([
			['game', 'main', 'extra', '100%'],
			...group.entries.map(entry => [`[[${entry.path}\\|${entry.title}]]`, hours(entry.main), hours(entry.extra), hours(entry.complete)]),
		]);
		return `## ${group.label}\n\n${table.trimEnd()}`;
	});
	return [
		'# Game backlog',
		`Updated ${dateTimeToString(date)}. Hours to beat the games not played yet, from \`ttb_main\`; games without a time are not in the sum.`,
		totals.trimEnd(),
		...sections,
	].join('\n\n');
}

/** Hours of play in the game notes not marked as played. */
export class GameBacklog {
	constructor(readonly plugin: MediaDbPlugin) {}

	collect(): GameBacklogEntry[] {
		const { metadataCache } = this.plugin.app;
		return this.plugin.bulkUpdateHelper
			.findTargets([MediaType.Game])
			.filter(target => !target.skipReason) // templates and other notes without an id
			.map(target => toBacklogEntry(target.file.path, this.plugin.modelPropertyMapper.convertObjectBack({ ...metadataCache.getFileCache(target.file)?.frontmatter })))
			.filter(entry => entry !== undefined);
	}

	/** Creates or refreshes the backlog note. Only the part between the markers is replaced, text around it stays. */
	async writeNote(entries: GameBacklogEntry[]): Promise<Result<TFile, MDBError>> {
		const { vault } = this.plugin.app;
		const block = wrapManagedBlock(BLOCK_NAME, formatGameBacklog(entries, new Date()));
		const write = async (): Promise<TFile> => {
			const existing = vault.getAbstractFileByPath(GAME_BACKLOG_PATH);
			if (existing instanceof TFile) {
				await vault.process(existing, content => replaceManagedBlock(content, BLOCK_NAME, block));
				return existing;
			}
			return await vault.create(GAME_BACKLOG_PATH, `${block}\n`);
		};
		return await fromPromise(write(), cause =>
			toMdbError(cause, { kind: MDBErrorKind.Vault, message: `MDB | failed to write ${GAME_BACKLOG_PATH}`, userMessage: 'Failed to write the game backlog note.' }),
		);
	}

	/** Refreshes the note and opens it. */
	async open(): Promise<void> {
		const result = await this.writeNote(this.collect());
		if (!result.ok) {
			this.plugin.errorReporter.report(result.error);
			return;
		}
		await this.plugin.app.workspace.getLeaf('tab').openFile(result.value);
	}
}
