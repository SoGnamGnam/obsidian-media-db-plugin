import { expect, test } from 'bun:test';
import { TFile } from 'obsidian';
import type { BggCollectionItem } from 'packages/obsidian/src/api/apis/BoardGameGeekAPI';
import type { Metadata } from 'packages/obsidian/src/utils/MediaDbFileHelper';
import type { BggAccount, BggSyncPlan } from 'packages/obsidian/src/utils/BggCollectionSync';
import type { BggMissingGame } from 'packages/obsidian/src/utils/BggMissingImport';
import { BggMissingImporter, bggImportGroups, filterMissingGames, findMissingGames, formatBggImportReport } from 'packages/obsidian/src/utils/BggMissingImport';
import type { BggPlay } from 'packages/obsidian/src/utils/BggPlays';
import { parseImportGroups } from 'packages/obsidian/src/utils/CliCommands';
import { ok, OutcomeStatus } from 'packages/obsidian/src/utils/result';

const item = (id: string, overrides: Partial<BggCollectionItem> = {}): BggCollectionItem => ({
	id,
	subtype: 'boardgame',
	name: `Game ${id}`,
	statuses: ['own'],
	numPlays: 0,
	comment: '',
	...overrides,
});
const ids = (games: BggMissingGame[]): string[] => games.map(game => game.item.id);

test('findMissingGames leaves out noted games, lists copies once and flags expansions BGG calls board games', () => {
	const collection = [item('3', { name: 'Zoo' }), item('1'), item('2', { name: 'Azul' }), item('2', { name: 'Azul' })];

	const missing = findMissingGames(collection, new Set(['1']), new Set(['3']));

	expect(missing.map(game => [game.item.name, game.isExpansion])).toEqual([
		['Azul', false],
		['Zoo', true],
	]);
});

test('the filters keep a game that is in any picked group, and expansions only when asked', () => {
	expect(bggImportGroups(item('1', { rating: 7, statuses: ['own', 'wishlist'] }))).toEqual(['owned', 'played', 'wanted']);
	expect(bggImportGroups(item('1', { statuses: ['prevowned'] }))).toEqual(['other']);

	const games = [
		{ item: item('1'), isExpansion: false },
		{ item: item('2'), isExpansion: true },
		{ item: item('3', { statuses: ['wishlist'] }), isExpansion: false },
		{ item: item('4', { statuses: [], numPlays: 2 }), isExpansion: false },
	];
	expect(ids(filterMissingGames(games, { groups: ['owned', 'played'], expansions: false }))).toEqual(['1', '4']);
	expect(ids(filterMissingGames(games, { groups: ['owned'], expansions: true }))).toEqual(['1', '2']);
	expect(ids(filterMissingGames(games, { groups: ['wanted'], expansions: false }))).toEqual(['3']);
});

test('the status flag defaults to owned and played, and rejects unknown names', () => {
	expect(parseImportGroups([])).toEqual(ok(['owned', 'played']));
	expect(parseImportGroups(['ALL'])).toEqual(ok(['owned', 'played', 'wanted', 'other']));
	expect(parseImportGroups(['Wanted'])).toEqual(ok(['wanted']));
	expect(parseImportGroups(['nope']).ok).toBe(false);
});

interface Mocks {
	requests: string[][];
	created: string[];
	written: { path: string; plan: BggSyncPlan }[];
}

function setup(existing: string[] = [], names: Record<string, string> = {}): { importer: BggMissingImporter; account: BggAccount; mocks: Mocks } {
	const mocks: Mocks = { requests: [], created: [], written: [] };
	const path = (model: { title: string }): string => `Games/${model.title}.md`;
	const plugin = {
		app: { vault: { read: async (): Promise<string> => 'content' } },
		bggSync: {
			noteKeys: () => ({ owned: 'owned', played: 'played', personalRating: 'personalRating' }),
			writePlan: async (file: TFile, plan: BggSyncPlan) => void mocks.written.push({ path: file.path, plan }),
		},
		fileHelper: {
			getMetaDataFromFileContent: (): Metadata => ({ owned: false, played: false, personalRating: 0, wishlist: false }),
			resolveNoteTarget: async (model: { title: string }) => ok({ path: path(model), existing: existing.includes(path(model)) ? new TFile() : undefined }),
			createMediaDbNoteFromModel: async (model: { title: string }) => {
				mocks.created.push(path(model));
				return ok(Object.assign(new TFile(), { path: path(model) }));
			},
		},
	};
	const api = {
		maxIdsPerRequest: 20,
		getByIds: async (requested: string[]) => {
			mocks.requests.push(requested);
			return ok(new Map(requested.filter(id => id !== '404').map(id => [id, { id, title: names[id] ?? `Game ${id}` }])));
		},
	};
	const play = { id: 'p1', date: '2026-01-02', quantity: 1, length: 60, gameId: '1', players: [], comment: '', location: '' } as unknown as BggPlay;
	return { importer: new BggMissingImporter(plugin as never), account: { api, username: 'me', collection: [], plays: [play] } as never, mocks };
}

const games = (...items: BggCollectionItem[]): BggMissingGame[] => items.map(game => ({ item: game, isExpansion: false }));

test('an import looks games up in chunks and fills the new notes with their BGG data, plays and wishlist included', async () => {
	const { importer, account, mocks } = setup();
	const many = Array.from({ length: 25 }, (_, i) => item(String(i + 1), i === 0 ? { rating: 8, statuses: ['wishlist'] } : {}));

	const run = await importer.run(games(...many), account, { dryRun: false });

	expect(run).toMatchObject({ ok: 25, errors: 0 });
	expect(mocks.requests.map(request => request.length)).toEqual([20, 5]);
	expect(mocks.created).toHaveLength(25);
	const first = mocks.written.find(write => write.path === 'Games/Game 1.md')?.plan;
	expect(first?.write).toMatchObject({ played: true, personalRating: 80, wishlist: true, bgg_rating: 8, bgg_lastPlayed: '2026-01-02' });
	expect(first?.playsBlock).toContain('## Plays');
	const second = mocks.written.find(write => write.path === 'Games/Game 2.md')?.plan;
	expect(second?.write).toMatchObject({ owned: true });
	expect(second && 'wishlist' in second.write).toBe(false);
});

test('an import never touches an existing note, not even one created by the same run', async () => {
	const { importer, account, mocks } = setup(['Games/Game 1.md'], { '3': 'Game 2' });

	const run = await importer.run(games(item('1'), item('2'), item('3'), item('404')), account, { dryRun: false });

	expect(run).toMatchObject({ ok: 1, errors: 3 });
	expect(mocks.created).toEqual(['Games/Game 2.md']);
	const report = formatBggImportReport(run, { username: 'me', dryRun: false }, new Date(2026, 11, 27, 9, 0, 0));
	expect(report).toContain('created: [[Games/Game 2.md]]');
	expect(report).toContain('already exists at Games/Game 1.md');
	expect(report).toContain('BGG returned nothing for id 404.');
});

test('a dry run reports the paths and writes nothing', async () => {
	const { importer, account, mocks } = setup();

	const run = await importer.run(games(item('1')), account, { dryRun: true });

	expect(run.entries[0].status === OutcomeStatus.Ok && run.entries[0].data.path).toBe('Games/Game 1.md');
	expect([mocks.created, mocks.written]).toEqual([[], []]);
});
