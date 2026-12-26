import type { Metadata } from 'packages/obsidian/src/utils/MediaDbFileHelper';
import { wrapManagedBlock } from 'packages/obsidian/src/utils/SyncProvider';
import { markdownTable } from 'packages/obsidian/src/utils/Utils';

export const PLAYS_BLOCK = 'bgg-plays';

export interface BggPlayer {
	name: string;
	username: string;
	score: string;
	win: boolean;
}

/** One logged play, as `/plays` returns it. */
export interface BggPlay {
	id: string;
	/** `YYYY-MM-DD`, empty when the play has no date. */
	date: string;
	/** Times played in this log entry. */
	quantity: number;
	/** Minutes, 0 when not logged. */
	length: number;
	incomplete: boolean;
	location: string;
	comment: string;
	gameId: string;
	gameName: string;
	players: BggPlayer[];
}

export function parsePlay(element: Element): BggPlay {
	const item = element.querySelector('item');
	return {
		id: element.getAttribute('id') ?? '',
		date: element.getAttribute('date') === '0000-00-00' ? '' : (element.getAttribute('date') ?? ''),
		quantity: Number.parseInt(element.getAttribute('quantity') ?? '1', 10) || 1,
		length: Number.parseInt(element.getAttribute('length') ?? '0', 10) || 0,
		incomplete: element.getAttribute('incomplete') === '1',
		location: element.getAttribute('location') ?? '',
		comment: element.querySelector('comments')?.textContent?.trim() ?? '',
		gameId: item?.getAttribute('objectid') ?? '',
		gameName: item?.getAttribute('name') ?? '',
		players: Array.from(element.querySelectorAll('players > player')).map(player => ({
			name: [player.getAttribute('name'), player.getAttribute('username')].find(name => name?.trim()) ?? '?',
			username: player.getAttribute('username') ?? '',
			score: player.getAttribute('score') ?? '',
			win: player.getAttribute('win') === '1',
		})),
	};
}

/** Plays by game id, newest first; a play id that comes twice (overlapping pages) is kept once. */
export function groupPlaysByGame(plays: BggPlay[]): Map<string, BggPlay[]> {
	const seen = new Set<string>();
	const byGame = new Map<string, BggPlay[]>();
	for (const play of plays) {
		if (seen.has(play.id)) {
			continue;
		}
		seen.add(play.id);
		byGame.set(play.gameId, [...(byGame.get(play.gameId) ?? []), play]);
	}
	for (const gamePlays of byGame.values()) {
		gamePlays.sort((a, b) => b.date.localeCompare(a.date) || Number(b.id) - Number(a.id));
	}
	return byGame;
}

const isUser = (player: BggPlayer, username: string): boolean => player.username.toLowerCase() === username.toLowerCase();

/** The play aggregates of one game. Without plays every field is null, so stale values from an earlier sync go away. */
export function playStats(plays: BggPlay[], username: string): Metadata {
	const dates = plays
		.map(play => play.date)
		.filter(Boolean)
		.sort();
	return {
		bgg_firstPlayed: dates[0] ?? null,
		bgg_lastPlayed: dates.at(-1) ?? null,
		bgg_wins: plays.length > 0 ? plays.filter(play => play.players.some(player => isUser(player, username) && player.win)).reduce((sum, play) => sum + play.quantity, 0) : null,
		bgg_totalPlayMinutes: plays.length > 0 ? plays.reduce((sum, play) => sum + play.length, 0) : null,
	};
}

/** The plays table of a game note, wrapped as a managed block; undefined when the game has no plays. */
export function renderPlaysBlock(plays: BggPlay[], username: string): string | undefined {
	if (plays.length === 0) {
		return undefined;
	}
	const cell = (value: string): string => value.replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|');
	const players = (play: BggPlay): string =>
		play.players
			.map(player => {
				const name = isUser(player, username) ? 'me' : player.name;
				const text = player.score ? `${name} ${player.score}` : name;
				return player.win ? `**${text}**` : text;
			})
			.join(', ');
	const rows = plays.map(play => [
		play.date || '?',
		cell(players(play)),
		play.length ? String(play.length) : '',
		cell(play.location),
		cell([play.quantity > 1 ? `×${play.quantity}` : '', play.incomplete ? 'incomplete' : '', play.comment].filter(Boolean).join(' · ')),
	]);
	const count = plays.reduce((sum, play) => sum + play.quantity, 0);
	const table = markdownTable([['date', 'players', 'minutes', 'location', 'notes'], ...rows]).trimEnd();
	return wrapManagedBlock(PLAYS_BLOCK, `## Plays\n\n${count} ${count === 1 ? 'play' : 'plays'} logged on BoardGameGeek, winners in bold.\n\n${table}`);
}
