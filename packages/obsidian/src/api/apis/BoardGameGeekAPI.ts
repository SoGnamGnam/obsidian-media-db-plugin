import { APIModel } from 'packages/obsidian/src/api/APIModel';
import type MediaDbPlugin from 'packages/obsidian/src/main';
import { BoardGameModel } from 'packages/obsidian/src/models/BoardGameModel';
import type { MediaTypeModel } from 'packages/obsidian/src/models/MediaTypeModel';
import type { BggPlay } from 'packages/obsidian/src/utils/BggPlays';
import { parsePlay } from 'packages/obsidian/src/utils/BggPlays';
import { Logger } from 'packages/obsidian/src/utils/Logger';
import type { MDBError } from 'packages/obsidian/src/utils/MDBError';
import { MDBErrorKind, toMdbError } from 'packages/obsidian/src/utils/MDBError';
import { MediaType } from 'packages/obsidian/src/utils/MediaType';
import { requestUrlWithRetry } from 'packages/obsidian/src/utils/requestWithRetry';
import type { Result } from 'packages/obsidian/src/utils/result';
import { err, fromPromise, ok } from 'packages/obsidian/src/utils/result';

// BGG XML API v2 documentation: https://boardgamegeek.com/wiki/page/BGG_XML_API2

export class BoardGameGeekAPI extends APIModel {
	plugin: MediaDbPlugin;

	constructor(plugin: MediaDbPlugin) {
		super();

		this.plugin = plugin;
		this.apiName = 'BoardGameGeekAPI';
		this.apiDescription = 'A free API for BoardGameGeek things.';
		this.apiUrl = 'https://boardgamegeek.com/xmlapi2';
		this.types = [MediaType.BoardGame];
	}

	/** The XML API2 only answers registered applications, so every request needs the application token as a bearer token. */
	private getAuthHeaders(): Result<Record<string, string>, MDBError> {
		const key = this.plugin.app.secretStorage.getSecret(this.plugin.settings.BoardgameGeekKeyId);
		if (!key) {
			return err({
				kind: MDBErrorKind.Validation,
				message: `MDB | API key for ${this.apiName} missing.`,
				userMessage: `API key for ${this.apiName} missing.`,
				context: { apiName: this.apiName },
			});
		}
		return ok({ Authorization: `Bearer ${key}` });
	}

	async searchByTitle(title: string): Promise<Result<MediaTypeModel[], MDBError>> {
		Logger.log(`MDB | api "${this.apiName}" queried by Title`);

		const headersResult = this.getAuthHeaders();
		if (!headersResult.ok) {
			return headersResult;
		}
		const headers = headersResult.value;

		const searchUrl = `${this.apiUrl}/search?query=${encodeURIComponent(title)}&type=boardgame`;
		const fetchDataResult = await fromPromise(
			requestUrlWithRetry({
				url: searchUrl,
				headers,
			}),
			cause =>
				toMdbError(cause, {
					kind: MDBErrorKind.Network,
					message: `MDB | Network error querying ${this.apiName}`,
					userMessage: `Network error querying ${this.apiName}`,
					context: { apiName: this.apiName, title },
				}),
		);

		if (!fetchDataResult.ok) {
			return err(fetchDataResult.error);
		}
		const fetchData = fetchDataResult.value;

		if (fetchData.status !== 200) {
			return err({
				kind: MDBErrorKind.Api,
				message: `MDB | Received status code ${fetchData.status} from ${this.apiName}.`,
				userMessage: `Received status code ${fetchData.status} from ${this.apiName}.`,
				context: { apiName: this.apiName, status: fetchData.status },
			});
		}

		const data = fetchData.text;
		const response = new window.DOMParser().parseFromString(data, 'text/xml');

		const ret: MediaTypeModel[] = [];

		// capped like every search, which also keeps the thumbnail lookup below within one `/thing` request
		for (const item of Array.from(response.querySelectorAll('item')).slice(0, this.maxIdsPerRequest)) {
			const id = item.getAttribute('id') ?? undefined;
			const itemTitle = item.querySelector('name[type="primary"]')?.getAttribute('value') ?? item.querySelector('name')?.getAttribute('value') ?? undefined;
			const year = item.querySelector('yearpublished')?.getAttribute('value') ?? '';

			ret.push(
				new BoardGameModel({
					dataSource: this.apiName,
					id,
					title: itemTitle,
					englishTitle: itemTitle,
					year,
				}),
			);
		}

		// Fetch thumbnails using the XML API2 batch "thing" request. Non-fatal on failure.
		if (ret.length > 0) {
			const ids = ret
				.map(r => r.id)
				.filter(Boolean)
				.join(',');
			const detailsUrl = `${this.apiUrl}/thing?id=${ids}`;
			const detailsResult = await fromPromise(requestUrlWithRetry({ url: detailsUrl, headers }), cause => cause);
			if (detailsResult.ok && detailsResult.value.status === 200) {
				const detailsResponse = new window.DOMParser().parseFromString(detailsResult.value.text, 'text/xml');
				for (const item of Array.from(detailsResponse.querySelectorAll('item'))) {
					const itemId = item.getAttribute('id');
					const thumbnail = item.querySelector('thumbnail')?.textContent;
					const model = ret.find(r => r.id === itemId);
					if (model && thumbnail) {
						(model as BoardGameModel).image = thumbnail;
					}
				}
			}
		}

		return ok(ret);
	}

	/** BGG answers at most this many ids per `/thing` request. */
	readonly maxIdsPerRequest = 20;

	async getById(id: string): Promise<Result<MediaTypeModel, MDBError>> {
		Logger.log(`MDB | api "${this.apiName}" queried by ID`);

		const result = await this.getByIds([id]);
		if (!result.ok) {
			return result;
		}
		const model = result.value.get(id);
		if (!model) {
			return err({
				kind: MDBErrorKind.Api,
				message: `MDB | Received invalid data from ${this.apiName}.`,
				userMessage: `Received invalid data from ${this.apiName}.`,
				context: { apiName: this.apiName, id },
			});
		}
		return ok(model);
	}

	/**
	 * Looks up several games in one `/thing` request, at most {@link maxIdsPerRequest} ids. Ids BGG does not know are
	 * missing from the map; an error means the whole request failed.
	 */
	async getByIds(ids: string[]): Promise<Result<Map<string, MediaTypeModel>, MDBError>> {
		if (ids.length > this.maxIdsPerRequest) {
			return err({
				kind: MDBErrorKind.Validation,
				message: `MDB | ${this.apiName} takes at most ${this.maxIdsPerRequest} ids per request, got ${ids.length}.`,
				userMessage: `Too many ids for one ${this.apiName} request.`,
				context: { apiName: this.apiName, ids },
			});
		}

		const headersResult = this.getAuthHeaders();
		if (!headersResult.ok) {
			return headersResult;
		}
		const headers = headersResult.value;

		const thingUrl = `${this.apiUrl}/thing?id=${ids.map(id => encodeURIComponent(id)).join(',')}&stats=1`;
		const fetchDataResult = await fromPromise(
			requestUrlWithRetry({
				url: thingUrl,
				headers,
			}),
			cause =>
				toMdbError(cause, {
					kind: MDBErrorKind.Network,
					message: `MDB | Network error querying ${this.apiName}`,
					userMessage: `Network error querying ${this.apiName}`,
					context: { apiName: this.apiName, ids },
				}),
		);

		if (!fetchDataResult.ok) {
			return err(fetchDataResult.error);
		}
		const fetchData = fetchDataResult.value;

		if (fetchData.status !== 200) {
			return err({
				kind: MDBErrorKind.Api,
				message: `MDB | Received status code ${fetchData.status} from ${this.apiName}.`,
				userMessage: `Received status code ${fetchData.status} from ${this.apiName}.`,
				context: { apiName: this.apiName, status: fetchData.status, ids },
			});
		}

		const response = new window.DOMParser().parseFromString(fetchData.text, 'text/xml');
		const models = new Map<string, MediaTypeModel>();
		for (const item of Array.from(response.querySelectorAll('items > item'))) {
			const id = item.getAttribute('id');
			if (id) {
				models.set(id, this.parseThing(item, id));
			}
		}
		return ok(models);
	}

	/** Builds the model from one `<item>` of a `/thing?stats=1` response. */
	private parseThing(item: Element, id: string): BoardGameModel {
		const title = item.querySelector('name[type="primary"]')?.getAttribute('value') ?? undefined;
		const year = item.querySelector('yearpublished')?.getAttribute('value') ?? '';
		const image = item.querySelector('image')?.textContent ?? undefined;
		const onlineRating = Number.parseFloat(item.querySelector('statistics ratings average')?.getAttribute('value') ?? '0');

		// Categories (genres)
		const genres = Array.from(item.querySelectorAll('link[type="boardgamecategory"]'))
			.map(n => n.getAttribute('value'))
			.filter((n): n is string => n !== null);

		// Complexity rating (weight)
		const complexityRating = Number.parseFloat(item.querySelector('statistics ratings averageweight')?.getAttribute('value') ?? '0');

		// Player count
		const minPlayers = Number.parseInt(item.querySelector('minplayers')?.getAttribute('value') ?? '0', 10);
		const maxPlayers = Number.parseInt(item.querySelector('maxplayers')?.getAttribute('value') ?? '0', 10);

		// Minimum age
		const minAge = Number.parseInt(item.querySelector('minage')?.getAttribute('value') ?? '0', 10);

		// Playtime
		const playtime = (item.querySelector('playingtime')?.getAttribute('value') ?? 'unknown') + ' minutes';

		// Publishers
		const publishers = Array.from(item.querySelectorAll('link[type="boardgamepublisher"]'))
			.map(n => n.getAttribute('value'))
			.filter((n): n is string => n !== null);

		// BGG Rank - get the "Board Game Rank" specifically
		const bggRankElement = item.querySelector('statistics ratings ranks rank[name="boardgame"]');
		const bggRankValue = bggRankElement?.getAttribute('value');
		const bggRank = bggRankValue && bggRankValue !== 'Not Ranked' ? Number.parseInt(bggRankValue, 10) : null;

		// Mechanics
		const mechanics = Array.from(item.querySelectorAll('link[type="boardgamemechanic"]'))
			.map(n => n.getAttribute('value'))
			.filter((n): n is string => n !== null);

		// Expansions
		const expansions = Array.from(item.querySelectorAll('link[type="boardgameexpansion"]'))
			.map(n => n.getAttribute('value'))
			.filter((n): n is string => n !== null);

		// Designers
		const designers = Array.from(item.querySelectorAll('link[type="boardgamedesigner"]'))
			.map(n => n.getAttribute('value'))
			.filter((n): n is string => n !== null);

		// Artists
		const artists = Array.from(item.querySelectorAll('link[type="boardgameartist"]'))
			.map(n => n.getAttribute('value'))
			.filter((n): n is string => n !== null);

		// Description - decode common HTML entities
		let description = item.querySelector('description')?.textContent ?? '';
		description = description
			.replace(/&#10;/g, '\n') // newline
			.replace(/&amp;/g, '&') // ampersand
			.replace(/&lt;/g, '<') // less than
			.replace(/&gt;/g, '>') // greater than
			.replace(/&quot;/g, '"') // quote
			.replace(/&rsquo;/g, "'") // right single quote
			.replace(/&lsquo;/g, "'") // left single quote
			.replace(/&rdquo;/g, '"') // right double quote
			.replace(/&ldquo;/g, '"') // left double quote
			.replace(/&mdash;/g, '—') // em dash
			.replace(/&ndash;/g, '–') // en dash
			.replace(/&hellip;/g, '...') // ellipsis
			.trim();

		return new BoardGameModel({
			title: title ?? undefined,
			englishTitle: title ?? undefined,
			year: year === '0' ? '' : year,
			dataSource: this.apiName,
			url: `https://boardgamegeek.com/boardgame/${id}`,
			id: id,

			genres: genres,
			onlineRating: onlineRating,
			complexityRating: complexityRating,
			minPlayers: minPlayers,
			maxPlayers: maxPlayers,
			minAge: minAge,
			playtime: playtime,
			publishers: publishers,
			image: image,
			description: description,

			bggRank: bggRank,
			mechanics: mechanics,
			expansions: expansions,
			designers: designers,
			artists: artists,

			released: true,

			userData: {
				played: false,
				personalRating: 0,
			},
		});
	}

	/**
	 * Reads a user's collection with their ratings and statuses. BGG answers 202 while it builds the export, so the
	 * request is polled until the data is ready; a large collection can take several polls. `subtype` narrows it, which is
	 * the only reliable way to tell the expansions: the full collection can list them as `boardgame` too.
	 */
	async getCollection(username: string, subtype?: 'boardgameexpansion'): Promise<Result<BggCollectionItem[], MDBError>> {
		const headersResult = this.getAuthHeaders();
		if (!headersResult.ok) {
			return headersResult;
		}

		const url = `${this.apiUrl}/collection?username=${encodeURIComponent(username)}&stats=1${subtype ? `&subtype=${subtype}` : ''}`;
		const fetchResult = await fromPromise(
			requestUrlWithRetry({ url, headers: headersResult.value }, { retryOnAccepted: true, maxRetries: 8, acceptedDelayMs: 4000, maxDelayMs: 15000 }),
			cause =>
				toMdbError(cause, {
					kind: MDBErrorKind.Network,
					message: `MDB | Network error reading the ${this.apiName} collection`,
					userMessage: `Network error reading the BGG collection of ${username}`,
					context: { apiName: this.apiName, username },
				}),
		);
		if (!fetchResult.ok) {
			return fetchResult;
		}
		const response = fetchResult.value;
		if (response.status === 202) {
			return err({
				kind: MDBErrorKind.Api,
				message: `MDB | ${this.apiName} is still preparing the collection of ${username}`,
				userMessage: 'BGG is still preparing the collection, try again in a minute.',
			});
		}
		if (response.status !== 200) {
			return err({
				kind: MDBErrorKind.Api,
				message: `MDB | Received status code ${response.status} from ${this.apiName}.`,
				userMessage: `Received status code ${response.status} from ${this.apiName}.`,
				context: { apiName: this.apiName, status: response.status, username },
			});
		}

		const document = new window.DOMParser().parseFromString(response.text, 'text/xml');
		// an unknown user comes back as 200 with an <errors> document
		const error = document.querySelector('errors error message')?.textContent ?? document.querySelector('error message')?.textContent;
		if (error) {
			return err({ kind: MDBErrorKind.Api, message: `MDB | ${this.apiName}: ${error}`, userMessage: `BGG: ${error}` });
		}
		return ok(Array.from(document.querySelectorAll('items > item')).map(item => parseCollectionItem(item)));
	}

	/** Every play a user logged, all pages (100 plays each). */
	async getPlays(username: string): Promise<Result<BggPlay[], MDBError>> {
		const headersResult = this.getAuthHeaders();
		if (!headersResult.ok) {
			return headersResult;
		}

		const plays: BggPlay[] = [];
		for (let page = 1; ; page++) {
			const url = `${this.apiUrl}/plays?username=${encodeURIComponent(username)}&page=${page}`;
			const fetchResult = await fromPromise(requestUrlWithRetry({ url, headers: headersResult.value }), cause =>
				toMdbError(cause, {
					kind: MDBErrorKind.Network,
					message: `MDB | Network error reading the ${this.apiName} plays`,
					userMessage: `Network error reading the BGG plays of ${username}`,
					context: { apiName: this.apiName, username, page },
				}),
			);
			if (!fetchResult.ok) {
				return fetchResult;
			}
			if (fetchResult.value.status !== 200) {
				const message = `Received status code ${fetchResult.value.status} from ${this.apiName} reading the plays.`;
				return err({ kind: MDBErrorKind.Api, message: `MDB | ${message}`, userMessage: message, context: { apiName: this.apiName, username, page } });
			}

			const document = new window.DOMParser().parseFromString(fetchResult.value.text, 'text/xml');
			const error = document.querySelector('error message')?.textContent ?? document.querySelector('div.messagebox')?.textContent;
			if (error) {
				return err({ kind: MDBErrorKind.Api, message: `MDB | ${this.apiName}: ${error}`, userMessage: `BGG: ${error.trim()}` });
			}
			const pagePlays = Array.from(document.querySelectorAll('plays > play')).map(play => parsePlay(play));
			plays.push(...pagePlays);
			const total = Number.parseInt(document.querySelector('plays')?.getAttribute('total') ?? '0', 10) || 0;
			if (pagePlays.length === 0 || plays.length >= total) {
				return ok(plays);
			}
		}
	}

	getDisabledMediaTypes(): MediaType[] {
		return this.plugin.settings.BoardgameGeekAPI_disabledMediaTypes;
	}
}

/** One game of a BGG collection, as the sync needs it. */
export interface BggCollectionItem {
	id: string;
	subtype: string;
	name: string;
	/** 1-10, undefined when the user has not rated it. */
	rating?: number;
	/** The statuses that are set, e.g. `own`, `wishlist`, `wanttoplay`. */
	statuses: string[];
	/** 1 (must have) to 5 (don't buy), only for wishlist items. */
	wishlistPriority?: number;
	numPlays: number;
	comment: string;
}

const COLLECTION_STATUSES = ['own', 'prevowned', 'fortrade', 'want', 'wanttoplay', 'wanttobuy', 'wishlist', 'preordered'];

export function parseCollectionItem(item: Element): BggCollectionItem {
	const status = item.querySelector('status');
	const statuses = COLLECTION_STATUSES.filter(name => status?.getAttribute(name) === '1');
	const rating = Number.parseFloat(item.querySelector('stats rating')?.getAttribute('value') ?? '');
	const priority = Number.parseInt(status?.getAttribute('wishlistpriority') ?? '', 10);
	return {
		id: item.getAttribute('objectid') ?? '',
		subtype: item.getAttribute('subtype') ?? '',
		name: item.querySelector('name')?.textContent?.trim() ?? '',
		rating: Number.isFinite(rating) ? rating : undefined,
		statuses,
		wishlistPriority: statuses.includes('wishlist') && Number.isFinite(priority) ? priority : undefined,
		numPlays: Number.parseInt(item.querySelector('numplays')?.textContent ?? '0', 10) || 0,
		comment: item.querySelector('comment')?.textContent?.trim() ?? '',
	};
}
