import type { GameModel } from 'packages/obsidian/src/models/GameModel';
import { normalizeTitle } from 'packages/obsidian/src/utils/FolderImport';

/** Hours to beat a game. A missing value means nobody submitted one, or no matching game was found: never "0 hours". */
export type TimeToBeat = Partial<Pick<GameModel, 'ttb_main' | 'ttb_extra' | 'ttb_complete'>>;

/** A row of IGDB's `game_time_to_beats`; the times are averages in seconds. */
export interface IGDBTimeToBeat {
	game_id: number;
	/** Credits only. */
	hastily?: number;
	/** With some extras. */
	normally?: number;
	/** 100% completion. */
	completely?: number;
	/** Submissions behind the averages. */
	count?: number;
}

/** The fields of an IGDB game the title match looks at. */
export interface IGDBTitleCandidate {
	id: number;
	name: string;
	alternative_names?: { name: string }[];
	/** Unix time in seconds. */
	first_release_date?: number;
}

/** What is known about a game of another source, to find it on IGDB. */
export interface GameIdentity {
	title: string;
	year?: string;
	steamAppId?: string;
}

/** Above this a time is a typo or the hours played of an endless multiplayer game. */
const MAX_HOURS = 1000;

/** How far a shorter playthrough may exceed a longer one: with few submissions the averages cross a little. */
const ORDER_TOLERANCE = 1.25;

/** Hours with one decimal; undefined for a missing, zero or absurd time. */
function toHours(seconds: number | undefined): number | undefined {
	return seconds && seconds > 0 && seconds <= MAX_HOURS * 3600 ? Math.max(0.1, Math.round(seconds / 360) / 10) : undefined;
}

/**
 * The hours of a row. IGDB averages whatever was submitted, so a few games have a main story far longer than a full completion
 * or the other way round; the time that does not fit is dropped, since no value is better than a wrong one.
 */
export function toTimeToBeat(row: IGDBTimeToBeat): TimeToBeat {
	const extra = toHours(row.normally);
	let main = toHours(row.hastily);
	let complete = toHours(row.completely);
	if (extra !== undefined && complete !== undefined && extra > complete * ORDER_TOLERANCE) {
		complete = undefined;
	}
	const longer = extra ?? complete;
	if (main !== undefined && longer !== undefined && main > longer * ORDER_TOLERANCE) {
		main = undefined;
	}
	return { ttb_main: main, ttb_extra: extra, ttb_complete: complete };
}

/** The times with the most submissions among rows of the same game: an edition often has one or two where the base game has dozens. */
export function pickTimeToBeat(rows: IGDBTimeToBeat[]): TimeToBeat | undefined {
	return [...rows]
		.sort((a, b) => (b.count ?? 0) - (a.count ?? 0))
		.map(toTimeToBeat)
		.find(hasTimes);
}

/** RAWG tells games of the same name apart with the year, as in "Resident Evil (2002)"; IGDB does not. */
export function stripTitleYear(title: string): string {
	return title.replace(/\s*\((19|20)\d{2}\)\s*$/, '');
}

export function hasTimes(times: TimeToBeat | undefined): times is TimeToBeat {
	return times !== undefined && Object.values(times).some(value => value !== undefined);
}

/** The app id in the first Steam store link of a list of store links. */
export function findSteamAppId(urls: (string | undefined)[]): string | undefined {
	for (const url of urls) {
		const match = /store\.steampowered\.com\/app\/(\d+)/i.exec(url ?? '');
		if (match) {
			return match[1];
		}
	}
	return undefined;
}

/**
 * Finds the IGDB entries of the game with the given title, or none when in doubt: a wrong match would put another game's times in the note.
 * The title must be the same (case, accents and punctuation aside) and the release years at most one apart, since regional
 * releases differ; that also tells a remake from the original. The same year and the main name beat a near year and an alternative name.
 * Several entries are equally good only with the same name and year: IGDB lists some releases of one game (GameCube, Wii) apart.
 */
export function matchIgdbGames(candidates: IGDBTitleCandidate[], title: string, year: string | undefined): IGDBTitleCandidate[] {
	const wanted = normalizeTitle(title);
	const wantedYear = Number(year);
	if (!wanted || !year || !Number.isInteger(wantedYear)) {
		return [];
	}

	const scored: { candidate: IGDBTitleCandidate; score: number }[] = [];
	for (const candidate of candidates) {
		const isMainName = normalizeTitle(candidate.name) === wanted;
		if (!isMainName && !candidate.alternative_names?.some(alternative => normalizeTitle(alternative.name) === wanted)) {
			continue;
		}
		if (candidate.first_release_date === undefined) {
			continue;
		}
		const distance = Math.abs(new Date(candidate.first_release_date * 1000).getUTCFullYear() - wantedYear);
		if (distance <= 1) {
			scored.push({ candidate, score: distance * 2 + (isMainName ? 0 : 1) });
		}
	}

	const best = Math.min(...scored.map(entry => entry.score));
	const winners = scored.filter(entry => entry.score === best).map(entry => entry.candidate);
	// a near year or an alternative name is a weaker hint, only good enough for a single game
	return best === 0 || winners.length === 1 ? winners : [];
}
