import { afterAll, beforeAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { BggCollectionItem } from 'packages/obsidian/src/api/apis/BoardGameGeekAPI';
import { parseCollectionItem } from 'packages/obsidian/src/api/apis/BoardGameGeekAPI';
import { bggSyncValues, formatBggSyncReport, planBggSync } from 'packages/obsidian/src/utils/BggCollectionSync';
import { OutcomeStatus } from 'packages/obsidian/src/utils/result';
import { isSyncField } from 'packages/obsidian/src/utils/SyncProvider';

beforeAll(() => GlobalRegistrator.register());
afterAll(async () => await GlobalRegistrator.unregister());

const keys = { owned: 'owned', played: 'played', personalRating: 'personalRating' };
const item = (overrides: Partial<BggCollectionItem> = {}): BggCollectionItem => ({
	id: '13',
	subtype: 'boardgame',
	name: 'Catan',
	rating: 7.5,
	statuses: ['own'],
	numPlays: 4,
	comment: '',
	...overrides,
});

test('parseCollectionItem reads statuses, rating, plays and comment', () => {
	const xml = `<items><item objecttype="thing" objectid="174430" subtype="boardgame" collid="1">
		<name sortindex="1">Gloomhaven</name>
		<stats minplayers="1"><rating value="8.5"><average value="8.6"/></rating></stats>
		<status own="0" prevowned="0" fortrade="0" want="0" wanttoplay="1" wanttobuy="0" wishlist="1" wishlistpriority="2" preordered="0" lastmodified="2024-01-01"/>
		<numplays>0</numplays>
		<comment>too long</comment>
	</item><item objectid="13" subtype="boardgame"><name>Catan</name><stats><rating value="N/A"/></stats>
		<status own="1" wishlist="0" wishlistpriority="3"/><numplays>12</numplays></item></items>`;
	const items = Array.from(new window.DOMParser().parseFromString(xml, 'text/xml').querySelectorAll('items > item')).map(element =>
		parseCollectionItem(element as unknown as Element),
	);

	expect(items).toEqual([
		{ id: '174430', subtype: 'boardgame', name: 'Gloomhaven', rating: 8.5, statuses: ['wanttoplay', 'wishlist'], wishlistPriority: 2, numPlays: 0, comment: 'too long' },
		{ id: '13', subtype: 'boardgame', name: 'Catan', rating: undefined, statuses: ['own'], wishlistPriority: undefined, numPlays: 12, comment: '' },
	]);
});

test('BGG wins: owned, played and the rating ×10 follow the collection, wishlist is left alone', () => {
	expect(bggSyncValues(item(), {}, keys)).toEqual({
		bgg_rating: 7.5,
		bgg_status: ['own'],
		bgg_wishlistPriority: null,
		bgg_numPlays: 4,
		bgg_comment: '',
		owned: true,
		played: true,
		personalRating: 75,
	});
	const unrated = bggSyncValues(item({ rating: undefined, statuses: ['wishlist'], wishlistPriority: 1, numPlays: 0 }), { personalRating: 80 }, keys);
	expect(unrated).toMatchObject({ owned: false, played: false, bgg_rating: null, bgg_wishlistPriority: 1 });

	// rated without logged plays: still played
	expect(bggSyncValues(item({ numPlays: 0, rating: 8 }), {}, keys)).toMatchObject({ played: true, personalRating: 80 });
	expect('personalRating' in unrated).toBe(false);
	expect('wishlist' in unrated).toBe(false);
});

test('a game missing from the collection is no longer owned; plays are not touched', () => {
	expect(bggSyncValues(undefined, { owned: true, played: true }, keys)).toEqual({ owned: false });
	expect(bggSyncValues(undefined, { owned: true, bgg_status: ['own'] }, keys)).toEqual({ owned: false, bgg_status: [] });
});

test('a remapped or removed user property follows the property mapping', () => {
	const values = bggSyncValues(item(), {}, { owned: 'owned', played: 'giocato', personalRating: undefined });
	expect(values).toMatchObject({ giocato: true });
	expect('played' in values || 'personalRating' in values).toBe(false);
});

test('planBggSync writes only what changes, and bgg_syncedAt only along with a change', () => {
	const synced = {
		owned: true,
		played: true,
		personalRating: 75,
		bgg_rating: 7.5,
		bgg_status: ['own'],
		bgg_wishlistPriority: null,
		bgg_numPlays: 4,
		bgg_comment: '',
		bgg_syncedAt: 'earlier',
	};
	const unchanged = planBggSync(synced, item(), keys, 'now');
	expect([unchanged.summary.changed, unchanged.summary.changes, unchanged.write]).toEqual([false, [], {}]);

	const plan = planBggSync({ ...synced, personalRating: 70 }, item({ numPlays: 5 }), keys, 'now');
	expect(plan.write).toEqual({ personalRating: 75, bgg_numPlays: 5, bgg_syncedAt: 'now' });
	expect(plan.summary.changes.map(change => [change.key, change.before, change.after])).toEqual([
		['personalRating', 70, 75],
		['bgg_numPlays', 4, 5],
	]);
});

test('the report lists the changes and the collection games without a note', () => {
	const file = { path: 'Games/Catan (1995).md' };
	const plan = planBggSync({ owned: false }, item(), keys, 'now');
	const report = formatBggSyncReport(
		{
			total: 2,
			ok: 2,
			skipped: 0,
			errors: 0,
			cancelled: 0,
			entries: [
				{ item: { file, id: '13' }, status: OutcomeStatus.Ok, data: plan.summary },
				{ item: { file: { path: 'b.md' }, id: '2' }, status: OutcomeStatus.Ok, data: { ...plan.summary, changed: false, changes: [] } },
			],
		} as never,
		[item({ id: '9', name: 'Azul', numPlays: 0, rating: undefined, statuses: ['wishlist'] })],
		{ username: 'me', dryRun: true, collectionSize: 2 },
		new Date(2026, 11, 26, 9, 0, 0),
	);

	expect(report).toContain('- Notes: 1 would change, 1 up to date, 0 failed');
	expect(report).toContain('### [[Games/Catan (1995).md]]');
	expect(report).toContain('| Azul | 9  | wishlist | 0     |        |');
});

test('only bgg_ keys are sync fields', () => {
	expect(isSyncField('bgg_rating')).toBe(true);
	expect(isSyncField('bggRank')).toBe(false);
});
