import { expect, test } from 'bun:test';
import type { TFile } from 'obsidian';
import { PropertyMappingOption } from 'packages/obsidian/src/settings/PropertyMapping';
import { getOwnedProperties, mergeFrontmatter } from 'packages/obsidian/src/utils/frontmatterMerge';
import { MediaDbFileHelper } from 'packages/obsidian/src/utils/MediaDbFileHelper';
import { mergeTags, withoutPluginTags } from 'packages/obsidian/src/utils/NoteTags';

const PLUGIN_TAG = 'mediaDB/tv/movie';
const owned = (mapping: PropertyMappingOption, newProperty = ''): ReturnType<typeof getOwnedProperties> =>
	getOwnedProperties([{ property: 'tags', newProperty, mapping, locked: false, wikilink: false }]);

test('mergeTags adds the plugin tag and keeps the tags of the user', () => {
	expect(mergeTags(undefined, PLUGIN_TAG)).toBe(PLUGIN_TAG);
	expect(mergeTags(['favourite'], PLUGIN_TAG)).toEqual([PLUGIN_TAG, 'favourite']);
	expect(mergeTags('favourite, cinema', PLUGIN_TAG)).toEqual([PLUGIN_TAG, 'favourite', 'cinema']);
});

test('mergeTags replaces an outdated plugin tag only', () => {
	expect(mergeTags('mediaDB/manga/light-novel', 'mediaDB/light-novel')).toBe('mediaDB/light-novel');
	expect(mergeTags(['favourite', 'mediaDB/manga/light-novel', 'mediaDBish'], 'mediaDB/light-novel')).toEqual(['mediaDB/light-novel', 'favourite', 'mediaDBish']);
});

test('mergeTags leaves tags that are up to date exactly as they are', () => {
	for (const current of [PLUGIN_TAG, [PLUGIN_TAG], ['favourite', PLUGIN_TAG], ['#mediadb/tv/movie', 'favourite'], `favourite, ${PLUGIN_TAG}`]) {
		expect(mergeTags(current, PLUGIN_TAG)).toBe(current);
	}
});

test('withoutPluginTags keeps the tags of the user', () => {
	expect(withoutPluginTags(PLUGIN_TAG)).toBeUndefined();
	expect(withoutPluginTags([PLUGIN_TAG, 'favourite'])).toEqual(['favourite']);
});

test('an update keeps the tags of the user and reports no change for them', () => {
	const result = mergeFrontmatter({ tags: [PLUGIN_TAG, 'favourite'] }, { tags: PLUGIN_TAG }, owned(PropertyMappingOption.Default), []);

	expect(result.merged).toEqual({ tags: [PLUGIN_TAG, 'favourite'] });
	expect(result.changes).toEqual([]);
});

test('remapping or removing the plugin tag leaves the tags of the user in tags', () => {
	const current = { tags: [PLUGIN_TAG, 'favourite'] };

	expect(mergeFrontmatter(current, { mdb: PLUGIN_TAG }, owned(PropertyMappingOption.Map, 'mdb'), []).merged).toEqual({ tags: ['favourite'], mdb: PLUGIN_TAG });
	expect(mergeFrontmatter(current, {}, owned(PropertyMappingOption.Remove), []).merged).toEqual({ tags: ['favourite'] });
	expect(mergeFrontmatter({ tags: PLUGIN_TAG }, {}, owned(PropertyMappingOption.Remove), []).merged).toEqual({});
});

/** Generates a movie note from a template that has a tag of its own, with `noteTags` in the existing note. */
function generate(noteTags: unknown, generatedTags: string | undefined, option: 'keepTagsOf' | 'attachFile'): Promise<string> {
	const helper = new MediaDbFileHelper({
		settings: { useDefaultFrontMatter: true, enableTemplaterIntegration: false },
		mediaTypeManager: { getTemplate: async () => '---\ntags: template-tag\n---\n' },
		modelPropertyMapper: { convertObject: (obj: Record<string, unknown>) => obj },
		app: { metadataCache: { getFileCache: () => ({ frontmatter: { tags: noteTags } }) }, vault: { read: async () => '' } },
	} as never);
	const model = { toMetaDataObject: () => (generatedTags ? { tags: generatedTags } : {}), getBodyContent: () => '' };
	return helper.generateMediaDbNoteContents(model as never, { attachTemplate: true, [option]: { path: 'note.md' } as TFile });
}

test('regenerating or appending a note keeps its own tags and those of the template', async () => {
	for (const option of ['keepTagsOf', 'attachFile'] as const) {
		const content = await generate(['mediaDB/old', 'favourite'], PLUGIN_TAG, option);
		for (const tag of [PLUGIN_TAG, 'favourite', 'template-tag']) {
			expect(content).toContain(tag);
		}
		expect(content).not.toContain('mediaDB/old');
	}
});

test('regenerating a note with the plugin tag turned off keeps the tags of the template too', async () => {
	const content = await generate(['mediaDB/old', 'favourite'], undefined, 'keepTagsOf');

	expect(content).toContain('favourite');
	expect(content).toContain('template-tag');
	expect(content).not.toContain('mediaDB/old');
});
