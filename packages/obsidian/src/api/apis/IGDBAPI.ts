import { APIModel } from 'packages/obsidian/src/api/APIModel';
import type MediaDbPlugin from 'packages/obsidian/src/main';
import { GameModel } from 'packages/obsidian/src/models/GameModel';
import type { MediaTypeModel } from 'packages/obsidian/src/models/MediaTypeModel';
import { normalizeTitle } from 'packages/obsidian/src/utils/FolderImport';
import { Logger } from 'packages/obsidian/src/utils/Logger';
import type { MDBError } from 'packages/obsidian/src/utils/MDBError';
import { MDBErrorKind, toMdbError } from 'packages/obsidian/src/utils/MDBError';
import { MediaType } from 'packages/obsidian/src/utils/MediaType';
import { requestUrlWithRetry } from 'packages/obsidian/src/utils/requestWithRetry';
import type { Result } from 'packages/obsidian/src/utils/result';
import { err, fromPromise, ok } from 'packages/obsidian/src/utils/result';
import type { GameIdentity, IGDBTimeToBeat, IGDBTitleCandidate, TimeToBeat } from 'packages/obsidian/src/utils/TimeToBeat';
import { matchIgdbGames, pickTimeToBeat, stripTitleYear } from 'packages/obsidian/src/utils/TimeToBeat';

interface IGDBCover {
	url: string;
}

interface IGDBGenre {
	name: string;
}

interface IGDBCompany {
	name: string;
}

interface IGDBInvolvedCompany {
	company: IGDBCompany;
	developer: boolean;
	publisher: boolean;
}

interface IGDBGame {
	id: number;
	name: string;
	cover?: IGDBCover;
	first_release_date?: number;
	summary?: string;
	total_rating?: number;
	url?: string;
	genres?: IGDBGenre[];
	platforms?: { name: string }[];
	involved_companies?: IGDBInvolvedCompany[];
}

interface IGDBExternalGame {
	game?: { id: number; name: string; game_type?: number; version_parent?: number; parent_game?: number };
}

/** `game_types` that are the parent game again: bundle, remaster, expanded game, port. A remake or an expansion is another game. */
const IGDB_EDITION_TYPES = new Set([3, 9, 10, 11]);

/** Steam in `external_games`, as listed by the `external_game_sources` endpoint. */
const IGDB_STEAM_SOURCE = 1;

/** A string literal of the query language. */
function quote(text: string): string {
	return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** The first release as `YYYY-MM-DD`. IGDB stores days as midnight UTC, so local time would shift them west of Greenwich. */
function releaseDay(game: IGDBGame): string | undefined {
	return game.first_release_date === undefined ? undefined : new Date(game.first_release_date * 1000).toISOString().slice(0, 10);
}

interface TwitchAuthResponse {
	access_token: string;
	expires_in: number;
}

export class IGDBAPI extends APIModel {
	plugin: MediaDbPlugin;
	apiDateFormat: string = 'YYYY-MM-DD';
	private accessToken: string = '';
	private tokenExpiry: number = 0;

	constructor(plugin: MediaDbPlugin) {
		super();
		this.plugin = plugin;
		this.apiName = 'IGDBAPI';
		this.apiDescription = 'A free API for games (Requires Twitch Client ID & Secret).';
		this.apiUrl = 'https://api.igdb.com/v4';
		this.types = [MediaType.Game];
	}

	private async getAuthToken(): Promise<Result<string, MDBError>> {
		const currentTime = Date.now();
		if (this.accessToken && currentTime < this.tokenExpiry) return ok(this.accessToken);

		const clientId = this.plugin.app.secretStorage.getSecret(this.plugin.settings.IGDBClientId);
		const clientSecret = this.plugin.app.secretStorage.getSecret(this.plugin.settings.IGDBClientSecret);

		if (!clientId || !clientSecret) {
			return err({
				kind: MDBErrorKind.Validation,
				message: `MDB | Client ID or Client Secret for ${this.apiName} missing.`,
				userMessage: `Client ID or Client Secret for ${this.apiName} missing.`,
				context: { apiName: this.apiName },
			});
		}
		Logger.log(`MDB | Refreshing Twitch Auth Token for ${this.apiName}`);
		const responseResult = await fromPromise(
			requestUrlWithRetry({
				url: `https://id.twitch.tv/oauth2/token?client_id=${clientId}&client_secret=${clientSecret}&grant_type=client_credentials`,
				method: 'POST',
			}),
			cause =>
				toMdbError(cause, {
					kind: MDBErrorKind.Network,
					message: `MDB | Network error querying Twitch auth for ${this.apiName}`,
					userMessage: `Network error querying Twitch auth for ${this.apiName}`,
					context: { apiName: this.apiName },
				}),
		);

		if (!responseResult.ok) {
			return err(responseResult.error);
		}
		const response = responseResult.value;
		if (response.status !== 200) {
			return err({
				kind: MDBErrorKind.Api,
				message: `MDB | Auth failed for ${this.apiName}. Check Credentials.`,
				userMessage: `Auth failed for ${this.apiName}. Check Credentials.`,
				context: { apiName: this.apiName, status: response.status },
			});
		}

		const data = response.json as TwitchAuthResponse;
		this.accessToken = data.access_token;
		this.tokenExpiry = currentTime + data.expires_in * 1000 - 60000;
		return ok(this.accessToken);
	}

	/** Runs an apicalypse query against an endpoint. */
	private async query<T>(endpoint: string, body: string, context: Record<string, unknown> = {}): Promise<Result<T[], MDBError>> {
		const clientId = this.plugin.app.secretStorage.getSecret(this.plugin.settings.IGDBClientId);
		if (!clientId) {
			return err({
				kind: MDBErrorKind.Validation,
				message: `MDB | Client ID for ${this.apiName} missing.`,
				userMessage: `Client ID for ${this.apiName} missing.`,
				context: { apiName: this.apiName, ...context },
			});
		}
		const tokenResult = await this.getAuthToken();
		if (!tokenResult.ok) {
			return tokenResult;
		}
		const responseResult = await fromPromise(
			requestUrlWithRetry({
				url: `${this.apiUrl}/${endpoint}`,
				method: 'POST',
				headers: { 'Client-ID': clientId, Authorization: `Bearer ${tokenResult.value}`, Accept: 'application/json' },
				body,
			}),
			cause =>
				toMdbError(cause, {
					kind: MDBErrorKind.Network,
					message: `MDB | Network error querying ${this.apiName}`,
					userMessage: `Network error querying ${this.apiName}`,
					context: { apiName: this.apiName, ...context },
				}),
		);
		if (!responseResult.ok) {
			return responseResult;
		}
		const response = responseResult.value;
		if (response.status !== 200) {
			return err({
				kind: MDBErrorKind.Api,
				message: `MDB | Received status code ${response.status} from ${this.apiName}.`,
				userMessage: `Received status code ${response.status} from ${this.apiName}.`,
				context: { apiName: this.apiName, status: response.status, ...context },
			});
		}
		return ok((response.json as T[] | undefined) ?? []);
	}

	async searchByTitle(title: string): Promise<Result<MediaTypeModel[], MDBError>> {
		Logger.log(`MDB | api "${this.apiName}" queried by Title`);
		const dataResult = await this.query<IGDBGame>('games', `search ${quote(title)}; fields name, cover.url, first_release_date, summary, total_rating; limit 20;`, { title });
		if (!dataResult.ok) {
			return dataResult;
		}
		const data = dataResult.value;
		return ok(
			data.map(result => {
				const year = releaseDay(result)?.slice(0, 4) ?? '';
				const image = result.cover?.url ? 'https:' + result.cover.url.replace('t_thumb', 't_cover_big') : '';
				return new GameModel({
					type: MediaType.Game,
					title: result.name,
					englishTitle: result.name,
					year: year,
					dataSource: this.apiName,
					id: result.id.toString(),
					image: image,
				});
			}),
		);
	}

	async getById(id: string): Promise<Result<MediaTypeModel, MDBError>> {
		Logger.log(`MDB | api "${this.apiName}" queried by ID`);
		const dataResult = await this.query<IGDBGame>(
			'games',
			`fields name, cover.url, first_release_date, summary, total_rating, url, genres.name, platforms.name, involved_companies.company.name, involved_companies.developer, involved_companies.publisher; where id = ${id};`,
			{ id },
		);
		if (!dataResult.ok) {
			return dataResult;
		}
		const data = dataResult.value;
		if (data.length === 0) {
			return err({
				kind: MDBErrorKind.Api,
				message: `MDB | No result found for ID ${id}`,
				userMessage: `No result found for ID ${id}`,
				context: { apiName: this.apiName, id },
			});
		}
		const result = data[0];

		const developers: string[] = [];
		const publishers: string[] = [];
		result.involved_companies?.forEach(c => {
			if (c.developer) developers.push(c.company.name);
			if (c.publisher) publishers.push(c.company.name);
		});
		const releaseDate = releaseDay(result);
		const image = result.cover?.url ? 'https:' + result.cover.url.replace('t_thumb', 't_cover_big') : '';

		const timeToBeat = this.canLookUpTimeToBeat() ? await this.loadTimeToBeat([result.id]) : undefined;

		return ok(
			new GameModel({
				type: MediaType.Game,
				title: result.name,
				englishTitle: result.name,
				year: releaseDate?.slice(0, 4) ?? '',
				dataSource: this.apiName,
				url: result.url,
				id: result.id.toString(),
				developers: developers,
				publishers: publishers,
				genres: result.genres?.map(g => g.name) ?? [],
				onlineRating: result.total_rating === undefined ? undefined : Math.round(result.total_rating),
				platforms: result.platforms?.map(p => p.name) ?? [],
				image: image,
				...timeToBeat,
				// ISO days compare as text; a game without a date is not out yet as far as IGDB knows
				released: releaseDate !== undefined && releaseDate <= new Date().toISOString().slice(0, 10),
				releaseDate: releaseDate ? this.plugin.dateFormatter.format(releaseDate, this.apiDateFormat) : '',
				userData: { played: false, personalRating: 0 },
			}),
		);
	}

	/** Whether the user wants times to beat and has set up the credentials they need. */
	canLookUpTimeToBeat(): boolean {
		const { settings, app } = this.plugin;
		return settings.timeToBeat && !!app.secretStorage.getSecret(settings.IGDBClientId) && !!app.secretStorage.getSecret(settings.IGDBClientSecret);
	}

	/**
	 * The times to beat of a game from another source: matched by Steam app id when there is one, else by title and year.
	 * Undefined when there is no sure match or no data. An IGDB failure is only logged: the times are an extra, the game's own data still counts.
	 */
	async findTimeToBeat(game: GameIdentity): Promise<TimeToBeat | undefined> {
		const title = stripTitleYear(game.title);
		const steamGame = game.steamAppId ? await this.findBySteamAppId(game.steamAppId) : undefined;
		const ids = new Set<number>();
		if (steamGame) {
			ids.add(steamGame.id);
			if (steamGame.version_parent) {
				ids.add(steamGame.version_parent);
			}
			if (steamGame.parent_game && steamGame.game_type !== undefined && IGDB_EDITION_TYPES.has(steamGame.game_type)) {
				ids.add(steamGame.parent_game);
			}
		}

		// Steam often sells a later edition ("… Enhanced") that IGDB does not link to the game the note is about
		if (!steamGame || normalizeTitle(steamGame.name) !== normalizeTitle(title)) {
			const candidates = await this.queryOrLog<IGDBTitleCandidate>(
				'games',
				`search ${quote(title)}; fields name, alternative_names.name, first_release_date; where version_parent = null; limit 50;`,
			);
			matchIgdbGames(candidates, title, game.year).forEach(match => ids.add(match.id));
		}
		return await this.loadTimeToBeat([...ids]);
	}

	/** The game sold under a Steam app id, or undefined when the id is shared by different games. */
	private async findBySteamAppId(steamAppId: string): Promise<IGDBExternalGame['game']> {
		const links = await this.queryOrLog<IGDBExternalGame>(
			'external_games',
			`fields game.name, game.game_type, game.version_parent, game.parent_game; where external_game_source = ${IGDB_STEAM_SOURCE} & uid = ${quote(steamAppId)}; limit 10;`,
		);
		const games = new Map(links.flatMap(link => (link.game ? [[link.game.id, link.game] as const] : [])));
		return games.size === 1 ? [...games.values()][0] : undefined;
	}

	/** The best supported times among entries of the same game; on a tie the first id wins. */
	private async loadTimeToBeat(gameIds: number[]): Promise<TimeToBeat | undefined> {
		if (gameIds.length === 0) {
			return undefined;
		}
		const rows = await this.queryOrLog<IGDBTimeToBeat>('game_time_to_beats', `fields game_id, hastily, normally, completely, count; where game_id = (${gameIds.join(',')});`);
		return pickTimeToBeat(rows.sort((a, b) => gameIds.indexOf(a.game_id) - gameIds.indexOf(b.game_id)));
	}

	private async queryOrLog<T>(endpoint: string, body: string): Promise<T[]> {
		const result = await this.query<T>(endpoint, body);
		if (!result.ok) {
			Logger.warn(`${result.error.message} (time to beat)`);
			return [];
		}
		return result.value;
	}

	getDisabledMediaTypes(): MediaType[] {
		return this.plugin.settings.IGDBAPI_disabledMediaTypes ?? [];
	}
}
