import { expect, test } from 'bun:test';
import { TFile } from 'obsidian';
import type { GameBacklogEntry } from 'packages/obsidian/src/utils/GameBacklog';
import { formatGameBacklog, GAME_BACKLOG_PATH, GameBacklog, sumBacklog, toBacklogEntry } from 'packages/obsidian/src/utils/GameBacklog';

const notes: Record<string, Record<string, unknown>> = {
	'Games/Ico (2001).md': { owned: true, wishlist: true, ttb_main: 6.5 },
	'Games/Elden Ring (2022).md': { wishlist: true, ttb_main: 43.6, ttb_extra: 115 },
	'Games/A$& Game.md': { wishlist: true, ttb_main: '8.25' },
	'Games/No time.md': { wishlist: true, ttb_main: 0, ttb_complete: 30 },
	'Games/Neither.md': {},
	'Games/Done.md': { played: true, owned: true, ttb_main: 100 },
};
const entries = Object.entries(notes)
	.map(([path, metadata]) => toBacklogEntry(path, metadata))
	.filter((entry): entry is GameBacklogEntry => entry !== undefined);

test('the backlog leaves out played games, groups the rest and counts games without a time apart', () => {
	expect(entries.map(entry => [entry.title, entry.group, entry.main])).toEqual([
		['Ico (2001)', 'owned', 6.5],
		['Elden Ring (2022)', 'wishlist', 43.6],
		['A$& Game', 'wishlist', 8.25],
		['No time', 'wishlist', undefined],
		['Neither', 'other', undefined],
	]);
	expect(sumBacklog(entries)).toEqual({ games: 5, mainHours: 58.4, withoutMain: 2 });
});

test('the report lists the shortest games first and the ones without a time last', () => {
	const report = formatGameBacklog(entries, new Date(2026, 11, 27));
	const order = ['## Owned', 'Ico (2001)]]', '## Wishlist', 'A$& Game]]', 'Elden Ring (2022)]]', 'No time]]', '## Neither'].map(text => report.indexOf(text));
	expect(order).toEqual([...order].sort((a, b) => a - b));
	expect(order).not.toContain(-1);
	expect(report).toMatch(/\| Total +\| 5 +\| 58\.4 +\| 2 +\|/);
});

test('refreshing the note replaces only its own part', async () => {
	let content: string | undefined;
	const file = Object.assign(new TFile(), { path: GAME_BACKLOG_PATH });
	const backlog = new GameBacklog({
		app: {
			vault: {
				getAbstractFileByPath: () => (content === undefined ? null : file),
				create: async (_path: string, next: string) => {
					content = next;
					return file;
				},
				process: async (_file: TFile, change: (current: string) => string) => (content = change(content ?? '')),
			},
		},
	} as never);

	expect((await backlog.writeNote(entries)).ok).toBe(true);
	content = `My intro\n\n${content}\nMy notes\n`;
	expect((await backlog.writeNote(entries.slice(0, 3))).ok).toBe(true);

	expect(content).toStartWith('My intro\n\n<!-- mdb-sync:game-backlog -->\n# Game backlog');
	expect(content).toEndWith('<!-- /mdb-sync:game-backlog -->\n\nMy notes\n');
	expect(content).toContain('A$& Game');
	expect(content).not.toContain('Neither.md');
	expect(content.match(/# Game backlog/g)).toHaveLength(1);
});
