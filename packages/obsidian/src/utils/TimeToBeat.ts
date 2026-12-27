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

/** Hours with one decimal; undefined for a missing or zero time. */
function toHours(seconds: number | undefined): number | undefined {
	return seconds && seconds > 0 ? Math.max(0.1, Math.round(seconds / 360) / 10) : undefined;
}

export function toTimeToBeat(row: IGDBTimeToBeat): TimeToBeat {
	return { ttb_main: toHours(row.hastily), ttb_extra: toHours(row.normally), ttb_complete: toHours(row.completely) };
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
 * Picks the IGDB game with the given title, or none when in doubt: a wrong match would put another game's times in the note.
 * The title must be the same (case, accents and punctuation aside) and the release years at most one apart, since regional
 * releases differ; that also tells a remake from the original. The same year and the main name beat a near year and an alternative name.
 */
export function pickIgdbGame(candidates: IGDBTitleCandidate[], title: string, year: string | undefined): IGDBTitleCandidate | undefined {
	const wanted = normalizeTitle(title);
	const wantedYear = Number(year);
	if (!wanted || !year || !Number.isInteger(wantedYear)) {
		return undefined;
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
	const winners = scored.filter(entry => entry.score === best);
	return winners.length === 1 ? winners[0].candidate : undefined;
}
