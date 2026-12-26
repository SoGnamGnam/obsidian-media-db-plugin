import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { BoardGameGeekAPI } from 'packages/obsidian/src/api/apis/BoardGameGeekAPI';
import { MDBErrorKind } from 'packages/obsidian/src/utils/MDBError';

test('BoardGameGeekAPI reports a missing API key instead of sending unauthenticated requests', async () => {
	const api = new BoardGameGeekAPI({
		app: { secretStorage: { getSecret: () => null } },
		settings: { BoardgameGeekKeyId: '' },
	} as never);

	for (const result of [await api.searchByTitle('Brass'), await api.getById('224517')]) {
		expect(result.ok).toBe(false);
		expect(!result.ok && result.error.kind).toBe(MDBErrorKind.Validation);
		expect(!result.ok && result.error.userMessage).toBe('API key for BoardGameGeekAPI missing.');
	}
});

const thingXml = (...games: [id: string, name: string][]): string =>
	`<?xml version="1.0" encoding="utf-8"?><items>${games
		.map(
			([id, name]) =>
				`<item type="boardgame" id="${id}"><name type="primary" value="${name}"/><yearpublished value="2018"/><statistics><ratings><average value="8.1"/><averageweight value="3.9"/><ranks><rank name="boardgame" value="12"/></ranks></ratings></statistics><link type="boardgamemechanic" value="Network Building"/></item>`,
		)
		.join('')}</items>`;

function answerRequests(text: string): string[] {
	const urls: string[] = [];
	(globalThis as { mdbTestRequestUrl?: (request: { url: string }) => unknown }).mdbTestRequestUrl = (request): unknown => {
		urls.push(request.url);
		return { status: 200, headers: {}, text };
	};
	return urls;
}

const apiWithKey = (): BoardGameGeekAPI => new BoardGameGeekAPI({ app: { secretStorage: { getSecret: () => 'token' } }, settings: { BoardgameGeekKeyId: 'bgg' } } as never);

// the api parses BGG's xml with the browser DOMParser; only this file needs a DOM
beforeAll(() => GlobalRegistrator.register());
afterAll(async () => GlobalRegistrator.unregister());

afterEach(() => {
	delete (globalThis as { mdbTestRequestUrl?: unknown }).mdbTestRequestUrl;
});

test('BoardGameGeekAPI.getByIds looks up several games in one request and leaves out the ids BGG does not return', async () => {
	const urls = answerRequests(thingXml(['224517', 'Brass: Birmingham'], ['13', 'CATAN']));

	const result = await apiWithKey().getByIds(['224517', '13', '999999']);

	expect(urls).toEqual(['https://boardgamegeek.com/xmlapi2/thing?id=224517,13,999999&stats=1']);
	expect(result.ok).toBe(true);
	const models = result.ok ? result.value : new Map();
	expect([...models.keys()]).toEqual(['224517', '13']);
	expect(models.get('224517')).toMatchObject({ title: 'Brass: Birmingham', id: '224517', bggRank: 12, complexityRating: 3.9, mechanics: ['Network Building'] });
	expect(models.get('13')).toMatchObject({ title: 'CATAN', url: 'https://boardgamegeek.com/boardgame/13' });
});

test('BoardGameGeekAPI.getByIds refuses more ids than one request may carry', async () => {
	const urls = answerRequests(thingXml());
	const api = apiWithKey();

	const result = await api.getByIds(Array.from({ length: api.maxIdsPerRequest + 1 }, (_, i) => String(i)));

	expect(!result.ok && result.error.kind).toBe(MDBErrorKind.Validation);
	expect(urls).toEqual([]);
});

test('BoardGameGeekAPI.getById reports an id BGG does not know as invalid data', async () => {
	answerRequests(thingXml());

	const result = await apiWithKey().getById('999999');

	expect(!result.ok && result.error.userMessage).toBe('Received invalid data from BoardGameGeekAPI.');
});

test('BoardGameGeekAPI.searchByTitle caps the results, so the thumbnail lookup fits in one request', async () => {
	const games = Array.from({ length: 30 }, (_, i): [string, string] => [String(i + 1), `Game ${i + 1}`]);
	const urls = answerRequests(thingXml(...games));

	const result = await apiWithKey().searchByTitle('Game');

	expect(result.ok && result.value).toHaveLength(20);
	const thingUrl = urls.find(url => url.includes('/thing?'));
	expect(thingUrl?.split('id=')[1].split(',')).toHaveLength(20);
});
