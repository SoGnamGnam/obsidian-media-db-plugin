import { expect, test } from 'bun:test';
import type { PropertyMappingData } from 'packages/obsidian/src/settings/PropertyMapping';
import { PropertyMappingOption } from 'packages/obsidian/src/settings/PropertyMapping';
import { diffFrontmatter, getOwnedProperties, mergeFrontmatter, restrictToProperties, toNoteUpdateSummary } from 'packages/obsidian/src/utils/frontmatterMerge';

function mapping(property: string, mappingOption: PropertyMappingOption = PropertyMappingOption.Default, newProperty = ''): PropertyMappingData {
	return { property, newProperty, mapping: mappingOption, locked: false, wikilink: false };
}

test('getOwnedProperties collects the raw and the remapped name of every property', () => {
	const owned = getOwnedProperties([mapping('title'), mapping('onlineRating', PropertyMappingOption.Map, 'voto'), mapping('boxOffice', PropertyMappingOption.Remove)]);

	expect(owned).toEqual([
		{ property: 'title', targetKey: 'title', ownedKeys: ['title'] },
		{ property: 'onlineRating', targetKey: 'voto', ownedKeys: ['onlineRating', 'voto'] },
		{ property: 'boxOffice', targetKey: null, ownedKeys: ['boxOffice'] },
	]);
});

test('api fields are overwritten while keys the user added are left alone', () => {
	const owned = getOwnedProperties([mapping('title'), mapping('onlineRating')]);

	const result = mergeFrontmatter({ title: 'Old title', onlineRating: 7, myNotes: 'keep me', 'reading-status': 'done' }, { title: 'New title', onlineRating: 8.3 }, owned, []);

	expect(result.merged).toEqual({ title: 'New title', onlineRating: 8.3, myNotes: 'keep me', 'reading-status': 'done' });
	expect(result.updated.sort()).toEqual(['onlineRating', 'title']);
	expect(result.preserved.sort()).toEqual(['myNotes', 'reading-status']);
});

test('only fields whose value really changed are reported as updated', () => {
	const owned = getOwnedProperties([mapping('title'), mapping('genres'), mapping('actors'), mapping('plot')]);

	const result = mergeFrontmatter(
		{ title: 'Arrival', genres: ['Drama', 'Sci-Fi'], actors: ['Amy Adams'], plot: null, myNotes: 'keep me' },
		{ title: 'Arrival', genres: ['Drama', 'Sci-Fi'], actors: ['Amy Adams', 'Jeremy Renner'], plot: undefined },
		owned,
		[],
	);

	expect(result.updated).toEqual(['actors']);
	// unchanged api fields are not user fields, so they must not show up as preserved either
	expect(result.preserved).toEqual(['myNotes']);
});

test('a note written before a remap is migrated to the new key instead of gaining an orphan', () => {
	const owned = getOwnedProperties([mapping('onlineRating', PropertyMappingOption.Map, 'voto')]);

	// note on disk still uses the raw name, the payload already uses the remapped one
	const result = mergeFrontmatter({ onlineRating: 7, myNotes: 'keep me' }, { voto: 8.3 }, owned, []);

	expect(result.merged).toEqual({ voto: 8.3, myNotes: 'keep me' });
	expect(result.added).toEqual(['voto']);
	expect(result.removed).toEqual(['onlineRating']);
});

test('a property mapped to Remove is dropped from notes that still carry it', () => {
	const owned = getOwnedProperties([mapping('boxOffice', PropertyMappingOption.Remove), mapping('title')]);

	const result = mergeFrontmatter({ title: 'Old title', boxOffice: '$100M' }, { title: 'New title' }, owned, []);

	expect(result.merged).toEqual({ title: 'New title' });
	expect(result.removed).toEqual(['boxOffice']);
});

test('userData fields are never overwritten by the api defaults', () => {
	const owned = getOwnedProperties([mapping('title'), mapping('watched'), mapping('personalRating')]);

	const result = mergeFrontmatter({ title: 'Old title', watched: true, personalRating: 9 }, { title: 'New title', watched: false, personalRating: 0 }, owned, [
		'watched',
		'personalRating',
	]);

	expect(result.merged).toEqual({ title: 'New title', watched: true, personalRating: 9 });
	expect(result.updated).toEqual(['title']);
});

test('a missing userData field is seeded from the payload', () => {
	const owned = getOwnedProperties([mapping('watched')]);

	const result = mergeFrontmatter({ title: 'Arrival' }, { watched: false }, owned, ['watched']);

	expect(result.merged.watched).toBe(false);
	expect(result.added).toEqual(['watched']);
});

test('a remapped userData field keeps the value from the note, not the api default', () => {
	const owned = getOwnedProperties([mapping('personalRating', PropertyMappingOption.Map, 'mioVoto')]);

	const result = mergeFrontmatter({ personalRating: 9 }, { mioVoto: 0 }, owned, ['personalRating']);

	expect(result.merged).toEqual({ mioVoto: 9 });
	expect(result.removed).toEqual(['personalRating']);
});

test('payload keys no mapping accounts for are still written', () => {
	const result = mergeFrontmatter({ title: 'Old title' }, { title: 'New title', lastUpdate: '2026-09-04T12:00:00.000Z' }, getOwnedProperties([mapping('title')]), []);

	expect(result.merged).toEqual({ title: 'New title', lastUpdate: '2026-09-04T12:00:00.000Z' });
	expect(result.added).toEqual(['lastUpdate']);
});

test('toNoteUpdateSummary ignores the lastUpdate stamp when deciding whether a note changed', () => {
	const base = { updated: [], added: [], removed: [], preserved: ['title'], changes: [] };

	expect(toNoteUpdateSummary({ ...base, updated: ['lastUpdate'] }, 'lastUpdate').changed).toBe(false);
	expect(toNoteUpdateSummary({ ...base, added: ['lastUpdate'] }, 'lastUpdate').changed).toBe(false);
	// a remapped stamp is recognised under its new name
	expect(toNoteUpdateSummary({ ...base, updated: ['updatedAt'] }, 'updatedAt').changed).toBe(false);
	expect(toNoteUpdateSummary({ ...base, updated: ['lastUpdate', 'onlineRating'] }, 'lastUpdate').changed).toBe(true);
	expect(toNoteUpdateSummary({ ...base, removed: ['oldKey'] }, 'lastUpdate').changed).toBe(true);
});

test('mergeFrontmatter records the value before and after every changed key, migrations included', () => {
	const owned = getOwnedProperties([mapping('title'), mapping('onlineRating', PropertyMappingOption.Map, 'voto'), mapping('plot')]);
	const current = { title: 'Old title', onlineRating: 8.1, myNotes: 'keep me' };

	const result = mergeFrontmatter(current, { title: 'New title', voto: 8.3, plot: 'A plot' }, owned, []);

	expect(result.changes).toEqual([
		{ key: 'title', kind: 'updated', before: 'Old title', after: 'New title' },
		{ key: 'voto', kind: 'added', after: 8.3 },
		{ key: 'onlineRating', kind: 'removed', before: 8.1 },
		{ key: 'plot', kind: 'added', after: 'A plot' },
	]);
});

test('toNoteUpdateSummary drops the lastUpdate stamp from the listed changes', () => {
	const summary = toNoteUpdateSummary(
		{
			updated: ['lastUpdate', 'title'],
			added: [],
			removed: [],
			preserved: [],
			changes: [
				{ key: 'lastUpdate', kind: 'updated', before: 'a', after: 'b' },
				{ key: 'title', kind: 'updated', before: 'x', after: 'y' },
			],
		},
		'lastUpdate',
	);

	expect(summary.changes.map(change => change.key)).toEqual(['title']);
	expect(summary.updated).toEqual(['lastUpdate', 'title']);
});

test('restrictToProperties limits a merge to the chosen properties and the lastUpdate stamp', () => {
	const owned = getOwnedProperties([mapping('title'), mapping('onlineRating', PropertyMappingOption.Map, 'voto'), mapping('plot'), mapping('lastUpdate')]);
	const incoming = { title: 'New title', voto: 8.3, plot: 'New plot', lastUpdate: 'now', unmapped: 'x' };
	const current = { title: 'Old title', onlineRating: 8.1, plot: 'Old plot', myNotes: 'keep me' };

	const scoped = restrictToProperties(owned, incoming, ['onlineRating']);
	expect(scoped.ownedProperties.map(property => property.property)).toEqual(['onlineRating', 'lastUpdate']);
	expect(scoped.incoming).toEqual({ voto: 8.3, lastUpdate: 'now' });

	const result = mergeFrontmatter(current, scoped.incoming, scoped.ownedProperties, []);
	// only the chosen field moves (here also to its remapped key); title, plot and the unmapped api key stay out of it
	expect(result.merged).toEqual({ title: 'Old title', voto: 8.3, plot: 'Old plot', myNotes: 'keep me', lastUpdate: 'now' });
});

test('diffFrontmatter lists added, updated and removed keys with their values', () => {
	const result = diffFrontmatter({ title: 'Old', genres: ['Drama'], myNotes: 'gone', year: 2016 }, { title: 'New', genres: ['Drama'], year: 2016, plot: 'A plot' });

	expect(result.changes).toEqual([
		{ key: 'title', kind: 'updated', before: 'Old', after: 'New' },
		{ key: 'plot', kind: 'added', after: 'A plot' },
		{ key: 'myNotes', kind: 'removed', before: 'gone' },
	]);
	expect(result.preserved.sort()).toEqual(['genres', 'year']);
});
