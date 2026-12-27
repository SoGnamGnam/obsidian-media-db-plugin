import { afterEach, beforeEach, expect, test } from 'bun:test';
import { IGDBAPI } from 'packages/obsidian/src/api/apis/IGDBAPI';
import { RAWGAPI } from 'packages/obsidian/src/api/apis/RAWGAPI';
import { PropertyMapper } from 'packages/obsidian/src/settings/PropertyMapper';
import { rateLimits } from 'packages/obsidian/src/utils/RateLimitRegistry';
import { findSteamAppId, pickIgdbGame, toTimeToBeat } from 'packages/obsidian/src/utils/TimeToBeat';

interface TestRequest {
	url: string;
	body?: string;
}
const testGlobal = globalThis as { mdbTestRequestUrl?: (request: TestRequest) => unknown };

// the default bursts are smaller than what these tests send, and waiting needs a window
beforeEach(() => rateLimits.configure({ igdb: { burst: 1000 }, rawg: { burst: 1000 } }));

afterEach(() => {
	rateLimits.configure({});
	delete testGlobal.mdbTestRequestUrl;
});

/** Answers by endpoint; `undefined` stands for a 400. Returns the requests seen, auth left out. */
function answer(responses: Record<string, unknown>): string[] {
	const seen: string[] = [];
	testGlobal.mdbTestRequestUrl = (request): unknown => {
		if (request.url.includes('oauth2')) {
			return { status: 200, headers: {}, json: { access_token: 'token', expires_in: 5000 } };
		}
		const endpoint = new URL(request.url).pathname.replace(/^\/(v4|api)\//, '');
		seen.push(request.body ? `${endpoint}: ${request.body}` : endpoint);
		return endpoint in responses ? { status: 200, headers: {}, json: responses[endpoint] } : { status: 400, headers: {}, json: {} };
	};
	return seen;
}

function createApis(options: { credentials?: boolean; timeToBeat?: boolean } = {}): { rawg: RAWGAPI; igdb: IGDBAPI } {
	const apis: Record<string, unknown> = {};
	const plugin = {
		app: { secretStorage: { getSecret: (id: string) => (id === 'rawg' || options.credentials !== false ? id : null) } },
		settings: { RAWGAPIKeyId: 'rawg', IGDBClientId: 'client', IGDBClientSecret: 'secret', timeToBeat: options.timeToBeat ?? true },
		apiManager: { getApiByName: (name: string) => apis[name] },
		dateFormatter: { format: (date: string) => date },
	} as never;
	const igdb = new IGDBAPI(plugin);
	apis.IGDBAPI = igdb;
	return { rawg: new RAWGAPI(plugin), igdb };
}

const starfield = { id: 5, name: 'Starfield', released: '2023-09-06', playtime: 12 };
const seconds = (hours: number): number => hours * 3600;
const released = (date: string): number => Date.parse(date) / 1000;

test('toTimeToBeat converts seconds to hours and leaves out missing and zero times', () => {
	expect(toTimeToBeat({ game_id: 1, hastily: 81000, normally: 5000, completely: 0 })).toEqual({ ttb_main: 22.5, ttb_extra: 1.4, ttb_complete: undefined });
});

test('findSteamAppId reads the app id from a store link', () => {
	expect(findSteamAppId(['https://www.gog.com/en/game/x', 'http://store.steampowered.com/app/200510/'])).toBe('200510');
	expect(findSteamAppId([undefined, 'https://www.nintendo.com/x'])).toBeUndefined();
});

test('pickIgdbGame tells a remake from the original and gives up when in doubt', () => {
	const original = { id: 1, name: 'Resident Evil 4', first_release_date: released('2005-01-11') };
	const remake = { id: 2, name: 'Resident Evil 4', first_release_date: released('2023-03-24') };
	const undated = { id: 3, name: 'Resident Evil 4' };
	const candidates = [original, remake, undated];

	expect(pickIgdbGame(candidates, 'Resident Evil 4', '2023')?.id).toBe(2);
	expect(pickIgdbGame(candidates, 'RESIDENT EVIL™ 4', '2004')?.id).toBe(1);
	expect(pickIgdbGame(candidates, 'Resident Evil 4', '2015')).toBeUndefined();
	expect(pickIgdbGame(candidates, 'Resident Evil 4', '')).toBeUndefined();
	expect(pickIgdbGame(candidates, 'Resident Evil', '2023')).toBeUndefined();
	expect(pickIgdbGame([remake, { ...remake, id: 9 }], 'Resident Evil 4', '2023')).toBeUndefined();
	expect(pickIgdbGame([{ ...remake, name: 'Biohazard RE:4', alternative_names: [{ name: 'Resident Evil 4' }] }], 'Resident Evil 4', '2023')?.id).toBe(2);
});

test('a RAWG game is matched by its Steam link', async () => {
	const seen = answer({
		'games/5': starfield,
		'games/5/stores': { results: [{ url: 'https://store.steampowered.com/app/1716740/' }] },
		external_games: [{ id: 1, game: { id: 96437 } }],
		game_time_to_beats: [{ game_id: 96437, hastily: seconds(20), completely: seconds(150) }],
	});

	const result = await createApis().rawg.getById('5');

	expect(result.ok && result.value).toMatchObject({ title: 'Starfield', playtime: 12, ttb_main: 20, ttb_extra: undefined, ttb_complete: 150 });
	expect(seen).toEqual([
		'games/5',
		'games/5/stores',
		'external_games: fields game.version_parent; where external_game_source = 1 & uid = "1716740"; limit 10;',
		'game_time_to_beats: fields game_id, hastily, normally, completely; where game_id = (96437);',
	]);
});

test('an edition without times falls back to its main game', async () => {
	answer({
		external_games: [{ id: 1, game: { id: 20, version_parent: 10 } }],
		game_time_to_beats: [{ game_id: 20 }, { game_id: 10, hastily: seconds(8) }],
	});
	expect(await createApis().igdb.findTimeToBeat({ title: 'X', year: '2020', steamAppId: '1' })).toMatchObject({ ttb_main: 8 });
});

test('without a Steam link the title and year decide, quotes escaped', async () => {
	const seen = answer({ games: [{ id: 7, name: 'The "Game"', first_release_date: released('2025-07-17') }], game_time_to_beats: [{ game_id: 7, normally: seconds(30) }] });

	expect(await createApis().igdb.findTimeToBeat({ title: 'The "Game"', year: '2025' })).toMatchObject({ ttb_extra: 30 });
	expect(seen[0]).toStartWith('games: search "The \\"Game\\""; ');
});

test('an IGDB failure never fails the RAWG lookup', async () => {
	answer({ 'games/5': starfield });
	const result = await createApis().rawg.getById('5');
	expect(result.ok && result.value).toMatchObject({ title: 'Starfield', ttb_main: undefined });
});

test('no extra request without credentials or with the setting off', async () => {
	for (const options of [{ credentials: false }, { timeToBeat: false }]) {
		const seen = answer({ 'games/5': starfield });
		expect((await createApis(options).rawg.getById('5')).ok).toBe(true);
		expect(seen).toEqual(['games/5']);
	}
});

test('unknown times are not written, so they cannot clear the ones in a note', async () => {
	answer({ 'games/5': starfield });
	const result = await createApis({ timeToBeat: false }).rawg.getById('5');
	const mapper = new PropertyMapper({
		settings: { propertyMappingModels: [{ type: 'game', properties: [{ property: 'ttb_main', newProperty: '', mapping: 'default' }] }] },
	} as never);

	const written = mapper.convertObject(result.ok && result.value ? result.value.toMetaDataObject() : {});
	expect(written.title).toBe('Starfield');
	expect(Object.keys(written).filter(key => key.startsWith('ttb_'))).toEqual([]);
});

test('an IGDB game carries platforms, a whole rating and its real release state', async () => {
	const { igdb } = createApis({ timeToBeat: false });
	const load = async (game: object): Promise<unknown> => {
		answer({ games: [{ id: 1, name: 'Game', ...game }] });
		const result = await igdb.getById('1');
		return result.ok && result.value;
	};

	expect(await load({ first_release_date: released('2023-01-01'), total_rating: 91.6789, platforms: [{ name: 'PC' }, { name: 'PlayStation 5' }] })).toMatchObject({
		year: '2023',
		releaseDate: '2023-01-01',
		released: true,
		onlineRating: 92,
		platforms: ['PC', 'PlayStation 5'],
	});
	expect(await load({ first_release_date: released('2999-06-01') })).toMatchObject({ year: '2999', released: false, onlineRating: 0, platforms: [] });
	expect(await load({})).toMatchObject({ year: '', releaseDate: '', released: false });
});
