import { afterAll, beforeAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { planBggSync } from 'packages/obsidian/src/utils/BggCollectionSync';
import type { BggPlay } from 'packages/obsidian/src/utils/BggPlays';
import { groupPlaysByGame, parsePlay, playStats, renderPlaysBlock } from 'packages/obsidian/src/utils/BggPlays';
import { extractManagedBlocks, replaceManagedBlock, wrapManagedBlock } from 'packages/obsidian/src/utils/SyncProvider';

beforeAll(() => GlobalRegistrator.register());
afterAll(async () => await GlobalRegistrator.unregister());

const play = (overrides: Partial<BggPlay> = {}): BggPlay => ({
	id: '1',
	date: '2025-03-01',
	quantity: 1,
	length: 60,
	incomplete: false,
	location: '',
	comment: '',
	gameId: '13',
	gameName: 'Catan',
	players: [
		{ name: 'Michele', username: 'MicheleGnam', score: '10', win: true },
		{ name: 'Anna', username: '', score: '8', win: false },
	],
	...overrides,
});

test('parsePlay reads the play, its game and its players', () => {
	const xml = `<plays username="MicheleGnam" total="1" page="1"><play id="9001" date="2025-03-01" quantity="2" length="90" incomplete="0" nowinstats="0" location="Casa">
		<item name="Catan" objecttype="thing" objectid="13"><subtypes><subtype value="boardgame"/></subtypes></item>
		<comments>Bella
partita</comments>
		<players><player username="MicheleGnam" userid="1" name="Michele" score="10" win="1"/><player username="" name="" score="" win="0"/></players>
	</play></plays>`;
	const element = new window.DOMParser().parseFromString(xml, 'text/xml').querySelector('play') as unknown as Element;

	expect(parsePlay(element)).toEqual({
		id: '9001',
		date: '2025-03-01',
		quantity: 2,
		length: 90,
		incomplete: false,
		location: 'Casa',
		comment: 'Bella\npartita',
		gameId: '13',
		gameName: 'Catan',
		players: [
			{ name: 'Michele', username: 'MicheleGnam', score: '10', win: true },
			{ name: '?', username: '', score: '', win: false },
		],
	});
});

test('plays are grouped by game, newest first, each play id once', () => {
	const byGame = groupPlaysByGame([
		play({ id: '1', date: '2024-01-01' }),
		play({ id: '2', date: '2025-01-01' }),
		play({ id: '1', date: '2024-01-01' }),
		play({ id: '3', gameId: '9' }),
	]);

	expect(byGame.get('13')?.map(p => p.id)).toEqual(['2', '1']);
	expect(byGame.get('9')?.map(p => p.id)).toEqual(['3']);
});

test('playStats counts the user wins and the minutes', () => {
	const plays = [
		play({ id: '1', date: '2025-03-01', quantity: 2 }),
		play({ id: '2', date: '2024-01-05', length: 0, players: [{ name: 'Anna', username: 'anna', score: '', win: true }] }),
	];

	expect(playStats(plays, 'michelegnam')).toEqual({ bgg_firstPlayed: '2024-01-05', bgg_lastPlayed: '2025-03-01', bgg_wins: 2, bgg_totalPlayMinutes: 60 });
	expect(playStats([], 'me')).toEqual({ bgg_firstPlayed: null, bgg_lastPlayed: null, bgg_wins: null, bgg_totalPlayMinutes: null });
});

test('the plays table marks the winners and keeps a row on one line', () => {
	const block = renderPlaysBlock([play({ quantity: 2, location: 'Casa', comment: 'a | b\nc' })], 'MicheleGnam');

	expect(block).toStartWith('<!-- mdb-sync:bgg-plays -->\n## Plays\n\n2 plays logged on BoardGameGeek, winners in bold.');
	expect(block).toContain('| 2025-03-01 | **me 10**, Anna 8 | 60      | Casa     | ×2 · a \\| b c |');
	expect(block).toEndWith('<!-- /mdb-sync:bgg-plays -->');
	expect(renderPlaysBlock([], 'me')).toBeUndefined();
});

test('a managed block is appended, replaced in place, or removed, and the rest of the note stays', () => {
	const note = '---\nid: 1\n---\n## Description\n\nText.\n';
	const first = replaceManagedBlock(note, 'x', wrapManagedBlock('x', 'one'));
	expect(first).toBe('---\nid: 1\n---\n## Description\n\nText.\n\n<!-- mdb-sync:x -->\none\n<!-- /mdb-sync:x -->\n');

	const edited = first.replace('Text.', 'Text, edited.') + '\nMy notes.\n';
	const second = replaceManagedBlock(edited, 'x', wrapManagedBlock('x', 'two'));
	expect(second).toBe('---\nid: 1\n---\n## Description\n\nText, edited.\n\n<!-- mdb-sync:x -->\ntwo\n<!-- /mdb-sync:x -->\n\nMy notes.\n');
	expect(replaceManagedBlock(second, 'x', wrapManagedBlock('x', 'two'))).toBe(second);

	expect(extractManagedBlocks(second)).toEqual([{ name: 'x', block: '<!-- mdb-sync:x -->\ntwo\n<!-- /mdb-sync:x -->' }]);
	expect(replaceManagedBlock(second, 'x', undefined)).toBe('---\nid: 1\n---\n## Description\n\nText, edited.\n\nMy notes.\n');
});

test('a sync with plays sets the stats and the table, and a rerun changes nothing', () => {
	const keys = { owned: 'owned', played: 'played', personalRating: 'personalRating' };
	const content = '---\nplayed: false\n---\nBody\n';
	const plays = { plays: [play()], username: 'MicheleGnam', content };

	const plan = planBggSync({ played: false }, undefined, keys, 'now', plays);
	expect(plan.write).toMatchObject({ played: true, bgg_firstPlayed: '2025-03-01', bgg_wins: 1, bgg_totalPlayMinutes: 60, bgg_syncedAt: 'now' });
	expect(plan.summary.changes.find(change => change.key === 'plays table')).toEqual({ key: 'plays table', kind: 'added', before: undefined, after: '1 row' });

	const synced = { ...plan.write, owned: false };
	const rerun = planBggSync(synced, undefined, keys, 'later', { ...plays, content: replaceManagedBlock(content, 'bgg-plays', plan.playsBlock ?? undefined) });
	expect(rerun.summary.changed).toBe(false);
	expect(rerun.playsBlock).toBeUndefined();

	// a note without plays gets no play fields at all
	expect(planBggSync({}, undefined, keys, 'now', { plays: [], username: 'me', content: 'x' }).write).toEqual({ owned: false, bgg_syncedAt: 'now' });
});
