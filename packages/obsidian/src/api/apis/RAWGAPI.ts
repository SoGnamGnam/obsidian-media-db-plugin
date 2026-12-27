import { APIModel } from 'packages/obsidian/src/api/APIModel';
import { IGDBAPI } from 'packages/obsidian/src/api/apis/IGDBAPI';
import type MediaDbPlugin from 'packages/obsidian/src/main';
import { GameModel } from 'packages/obsidian/src/models/GameModel';
import type { MediaTypeModel } from 'packages/obsidian/src/models/MediaTypeModel';
import { Logger } from 'packages/obsidian/src/utils/Logger';
import type { MDBError } from 'packages/obsidian/src/utils/MDBError';
import { MDBErrorKind, toMdbError } from 'packages/obsidian/src/utils/MDBError';
import { MediaType } from 'packages/obsidian/src/utils/MediaType';
import { requestUrlWithRetry } from 'packages/obsidian/src/utils/requestWithRetry';
import type { Result } from 'packages/obsidian/src/utils/result';
import { err, fromPromise, ok } from 'packages/obsidian/src/utils/result';
import type { TimeToBeat } from 'packages/obsidian/src/utils/TimeToBeat';
import { findSteamAppId } from 'packages/obsidian/src/utils/TimeToBeat';

interface RAWGGame {
	id: number;
	name: string;
	released?: string;
	background_image?: string;
	name_original?: string;
	website?: string;
	slug?: string;
	metacritic?: number;
	developers?: { name: string }[];
	publishers?: { name: string }[];
	genres?: { name: string }[];
	platforms?: { platform?: { name?: string } }[];
	/** Average time to beat, in hours. */
	playtime?: number;
}

interface RAWGSearchResponse {
	results: RAWGGame[];
}

interface RAWGStoresResponse {
	results?: { url?: string }[];
}

export class RAWGAPI extends APIModel {
	plugin: MediaDbPlugin;
	apiDateFormat: string = 'YYYY-MM-DD';

	constructor(plugin: MediaDbPlugin) {
		super();
		this.plugin = plugin;
		this.apiName = 'RAWGAPI';
		this.apiDescription = 'A large open video game database.';
		this.apiUrl = 'https://api.rawg.io/api';
		this.types = [MediaType.Game];
	}

	async searchByTitle(title: string): Promise<Result<MediaTypeModel[], MDBError>> {
		const key = this.plugin.app.secretStorage.getSecret(this.plugin.settings.RAWGAPIKeyId);
		if (!key) {
			return err({
				kind: MDBErrorKind.Validation,
				message: `MDB | API key for ${this.apiName} missing.`,
				userMessage: `API key for ${this.apiName} missing.`,
				context: { apiName: this.apiName },
			});
		}

		const responseResult = await fromPromise(
			requestUrlWithRetry({
				url: `${this.apiUrl}/games?key=${key}&search=${encodeURIComponent(title)}&page_size=20`,
				method: 'GET',
			}),
			cause =>
				toMdbError(cause, {
					kind: MDBErrorKind.Network,
					message: `MDB | Network error querying ${this.apiName}`,
					userMessage: `Network error querying ${this.apiName}`,
					context: { apiName: this.apiName, title },
				}),
		);

		if (!responseResult.ok) {
			return err(responseResult.error);
		}
		const response = responseResult.value;
		if (response.status !== 200) {
			return err({
				kind: MDBErrorKind.Api,
				message: `MDB | Error ${response.status} from ${this.apiName}.`,
				userMessage: `Error ${response.status} from ${this.apiName}.`,
				context: { apiName: this.apiName, status: response.status },
			});
		}

		const data = response.json as RAWGSearchResponse;
		return ok(
			data.results.map(
				result =>
					new GameModel({
						type: MediaType.Game,
						title: result.name,
						englishTitle: result.name,
						year: result.released ? new Date(result.released).getFullYear().toString() : '',
						dataSource: this.apiName,
						id: result.id.toString(),
						image: result.background_image,
					}),
			),
		);
	}

	async getById(id: string): Promise<Result<MediaTypeModel, MDBError>> {
		const key = this.plugin.app.secretStorage.getSecret(this.plugin.settings.RAWGAPIKeyId);
		if (!key) {
			return err({
				kind: MDBErrorKind.Validation,
				message: `MDB | API key for ${this.apiName} missing.`,
				userMessage: `API key for ${this.apiName} missing.`,
				context: { apiName: this.apiName },
			});
		}

		const responseResult = await fromPromise(
			requestUrlWithRetry({
				url: `${this.apiUrl}/games/${id}?key=${key}`,
				method: 'GET',
			}),
			cause =>
				toMdbError(cause, {
					kind: MDBErrorKind.Network,
					message: `MDB | Network error querying ${this.apiName}`,
					userMessage: `Network error querying ${this.apiName}`,
					context: { apiName: this.apiName, id },
				}),
		);

		if (!responseResult.ok) {
			return err(responseResult.error);
		}
		const response = responseResult.value;
		if (response.status !== 200) {
			return err({
				kind: MDBErrorKind.Api,
				message: `MDB | Error ${response.status} from ${this.apiName}.`,
				userMessage: `Error ${response.status} from ${this.apiName}.`,
				context: { apiName: this.apiName, status: response.status, id },
			});
		}

		const result = response.json as RAWGGame;
		const year = result.released ? new Date(result.released).getFullYear().toString() : '';
		const timeToBeat = await this.getTimeToBeat(id, key, result.name, year);
		return ok(
			new GameModel({
				type: MediaType.Game,
				title: result.name,
				englishTitle: result.name_original ?? result.name,
				year,
				dataSource: this.apiName,
				url: result.website ?? `https://rawg.io/games/${result.slug}`,
				id: result.id.toString(),
				developers: result.developers?.map(d => d.name) ?? [],
				publishers: result.publishers?.map(p => p.name) ?? [],
				genres: result.genres?.map(g => g.name) ?? [],
				onlineRating: result.metacritic,
				image: result.background_image,
				platforms: result.platforms?.map(p => p.platform?.name).filter((name): name is string => typeof name === 'string' && name.length > 0) ?? [],
				playtime: result.playtime ?? 0,
				...timeToBeat,
				released: result.released != null,
				releaseDate: result.released,
				userData: { played: false, personalRating: 0 },
			}),
		);
	}

	/** The IGDB times of a RAWG game, matched by the Steam link RAWG has for it, else by title and year. Never fails the lookup. */
	private async getTimeToBeat(id: string, key: string, title: string, year: string): Promise<TimeToBeat | undefined> {
		const igdb = this.plugin.apiManager.getApiByName('IGDBAPI');
		if (!(igdb instanceof IGDBAPI) || !igdb.canLookUpTimeToBeat()) {
			return undefined;
		}

		const storesResult = await fromPromise(requestUrlWithRetry({ url: `${this.apiUrl}/games/${id}/stores?key=${key}`, method: 'GET' }), cause =>
			toMdbError(cause, {
				kind: MDBErrorKind.Network,
				message: `MDB | failed to load the store links of game ${id} from ${this.apiName}`,
				context: { apiName: this.apiName, id },
			}),
		);
		if (!storesResult.ok) {
			// the title match can still do
			Logger.warn(storesResult.error.message);
		}
		const stores = storesResult.ok ? (storesResult.value.json as RAWGStoresResponse | undefined)?.results : undefined;
		return await igdb.findTimeToBeat({ title, year, steamAppId: findSteamAppId(stores?.map(store => store.url) ?? []) });
	}

	getDisabledMediaTypes(): MediaType[] {
		return this.plugin.settings.RAWGAPI_disabledMediaTypes ?? [];
	}
}
