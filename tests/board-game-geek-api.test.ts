import { expect, test } from 'bun:test';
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
