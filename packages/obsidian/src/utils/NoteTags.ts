import { mediaDbTag } from 'packages/obsidian/src/utils/Utils';

/** The property Obsidian reads a note's tags from. */
export const TAGS_KEY = 'tags';

/** Tags of a frontmatter value: a list, or text separated by commas or spaces, which Obsidian accepts too. */
function parseTags(value: unknown): string[] {
	const items = Array.isArray(value) ? value.map(String) : typeof value === 'string' ? value.split(/[,\s]+/) : typeof value === 'number' ? [String(value)] : [];
	return items.map(item => item.trim()).filter(item => item.length > 0);
}

/** Tags are case insensitive, and the `#` is optional in frontmatter. */
const normalizeTag = (tag: string): string => tag.replace(/^#/, '').toLowerCase();

/** `mediaDB` and everything below it is the plugin's, also when an older version wrote it. The brackets come from a wikilink mapping. */
function isPluginTag(tag: string): boolean {
	const name = normalizeTag(tag).replace(/^\[\[/, '');
	const root = mediaDbTag.toLowerCase();
	return name === root || name === `${root}]]` || name.startsWith(`${root}/`);
}

/**
 * Puts the `incoming` tags in the place of the plugin tags of `current` and keeps the user's own. A value that already
 * has them is returned as it is, so an up to date note is not rewritten just to change its order or format.
 */
export function mergeTags(current: unknown, incoming: unknown): unknown {
	const currentTags = parseTags(current);
	const incomingTags = parseTags(incoming);
	const incomingNames = new Set(incomingTags.map(normalizeTag));
	const currentNames = new Set(currentTags.map(normalizeTag));

	const outdated = currentTags.some(tag => isPluginTag(tag) && !incomingNames.has(normalizeTag(tag)));
	if (currentTags.length > 0 && !outdated && [...incomingNames].every(name => currentNames.has(name))) {
		return current;
	}
	const own = currentTags.filter(tag => !isPluginTag(tag) && !incomingNames.has(normalizeTag(tag)));
	return own.length > 0 ? [...incomingTags, ...own] : incoming;
}

/** The tags without the plugin's, for a `tags` property the plugin no longer writes to. Undefined when none are left. */
export function withoutPluginTags(current: unknown): unknown {
	const tags = parseTags(current);
	const own = tags.filter(tag => !isPluginTag(tag));
	if (own.length === 0) {
		return undefined;
	}
	return own.length === tags.length ? current : own;
}
