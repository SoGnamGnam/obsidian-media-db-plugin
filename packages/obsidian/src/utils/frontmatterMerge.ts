import type { PropertyMappingData } from 'packages/obsidian/src/settings/PropertyMapping';
import { PropertyMappingOption } from 'packages/obsidian/src/settings/PropertyMapping';
import type { Metadata } from 'packages/obsidian/src/utils/MediaDbFileHelper';
import { mergeTags, TAGS_KEY, withoutPluginTags } from 'packages/obsidian/src/utils/NoteTags';

/**
 * A model property together with every frontmatter key it may be stored under.
 */
export interface OwnedProperty {
	/** Name of the property on the model, e.g. `onlineRating`. */
	property: string;
	/** Key the property is written to under the current mapping, or null when it is mapped to `Remove`. */
	targetKey: string | null;
	/**
	 * Every key the property can occupy in a note: the raw name plus the remapped one. A note written
	 * under a different mapping stores the property under one of these, which is what lets the merge
	 * recognise and clean up keys left behind by a mapping change.
	 */
	ownedKeys: string[];
}

/** One key the merge changed, with its value on both sides. `before` is undefined for an added key, `after` for a removed one. */
export interface FieldChange {
	key: string;
	kind: 'updated' | 'added' | 'removed';
	before?: unknown;
	after?: unknown;
}

export interface MergeSummary {
	/** Existing keys whose value actually changed; keys rewritten with the same value are not listed anywhere. */
	updated: string[];
	added: string[];
	removed: string[];
	preserved: string[];
	/** The same keys as `updated`, `added` and `removed`, in merge order, with their values. */
	changes: FieldChange[];
}

export interface MergeResult extends MergeSummary {
	merged: Metadata;
}

/**
 * Derives the owned keys of every property of one media type from the user's property mappings.
 *
 * `PropertyMappingModel.validate()` guarantees that two properties never share a `newProperty`, and
 * that a `newProperty` never collides with the raw name of another property. The owned key sets are
 * therefore disjoint, so a key found in a note can be attributed to exactly one property.
 */
export function getOwnedProperties(properties: PropertyMappingData[]): OwnedProperty[] {
	return properties.map(property => {
		const remapped = property.mapping === PropertyMappingOption.Map ? property.newProperty : undefined;

		return {
			property: property.property,
			targetKey: property.mapping === PropertyMappingOption.Remove ? null : (remapped ?? property.property),
			ownedKeys: remapped && remapped !== property.property ? [property.property, remapped] : [property.property],
		};
	});
}

/**
 * Merges a fresh api payload into the frontmatter of an existing note.
 *
 * Api owned fields are overwritten, keys the user added on their own are left untouched, and keys
 * left behind by an earlier property mapping are migrated to the name the current mapping uses.
 *
 * `userData` fields (`watched`, `personalRating`, …) are seeded by the apis but belong to the user,
 * so they are never overwritten - only added when missing, or carried over to their new name.
 *
 * `tags` is shared: the plugin's own tag is refreshed, every other tag is the user's and stays.
 *
 * @param current frontmatter of the note as it is on disk
 * @param incoming api payload, already run through the property mapper
 * @param ownedProperties output of {@link getOwnedProperties} for the note's media type
 * @param userDataKeys raw names of the model's `userData` fields
 */
export function mergeFrontmatter(current: Metadata, incoming: Metadata, ownedProperties: OwnedProperty[], userDataKeys: string[]): MergeResult {
	const merged: Metadata = { ...current };
	const summary: MergeSummary = { updated: [], added: [], removed: [], preserved: [], changes: [] };

	const userData = new Set(userDataKeys);
	const handledIncomingKeys = new Set<string>();
	const touchedKeys = new Set<string>();

	for (const owned of ownedProperties) {
		let staleKeys = owned.ownedKeys.filter(key => key !== owned.targetKey && key in merged);

		if (owned.property === TAGS_KEY && staleKeys.includes(TAGS_KEY)) {
			// the plugin's tag goes elsewhere or nowhere, but the user's tags still belong in `tags`
			const ownTags = withoutPluginTags(merged[TAGS_KEY]);
			if (ownTags !== undefined) {
				writeValue(merged, TAGS_KEY, ownTags, summary, touchedKeys);
				staleKeys = staleKeys.filter(key => key !== TAGS_KEY);
			}
		}

		if (owned.targetKey === null) {
			// mapped to Remove: the plugin no longer owns any key for this property
			removeKeys(merged, staleKeys, summary, touchedKeys);
			continue;
		}

		handledIncomingKeys.add(owned.targetKey);

		if (userData.has(owned.property)) {
			carryOverUserValue(merged, owned.targetKey, staleKeys, incoming, summary, touchedKeys);
		} else if (owned.targetKey in incoming) {
			const value = incoming[owned.targetKey];
			writeValue(merged, owned.targetKey, owned.property === TAGS_KEY ? mergeTags(merged[owned.targetKey], value) : value, summary, touchedKeys);
		}

		removeKeys(merged, staleKeys, summary, touchedKeys);
	}

	// keys the api produced that no mapping accounts for; they are api output by definition
	for (const [key, value] of Object.entries(incoming)) {
		if (handledIncomingKeys.has(key) || userData.has(key)) {
			continue;
		}

		writeValue(merged, key, value, summary, touchedKeys);
	}

	summary.preserved = Object.keys(current).filter(key => !touchedKeys.has(key));

	return { merged, ...summary };
}

function writeValue(merged: Metadata, key: string, value: unknown, summary: MergeSummary, touchedKeys: Set<string>): void {
	const isNew = !(key in merged);
	const before = merged[key];
	const isChanged = !isSameValue(before, value);
	merged[key] = value;
	touchedKeys.add(key);

	if (isNew) {
		summary.added.push(key);
		summary.changes.push({ key, kind: 'added', after: value });
	} else if (isChanged) {
		summary.updated.push(key);
		summary.changes.push({ key, kind: 'updated', before, after: value });
	}
}

/** Compares two frontmatter values by content. An empty property reads back as null, so null and undefined count as equal. */
function isSameValue(a: unknown, b: unknown): boolean {
	return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * Keeps whatever the user has in the note, only making sure the value ends up under the key the
 * current mapping expects: carried over from a stale key if the note predates a mapping change,
 * or seeded from the api payload if the field is missing entirely.
 */
function carryOverUserValue(merged: Metadata, targetKey: string, staleKeys: string[], incoming: Metadata, summary: MergeSummary, touchedKeys: Set<string>): void {
	if (targetKey in merged) {
		return;
	}

	const staleKey = staleKeys[0];
	if (staleKey !== undefined) {
		writeValue(merged, targetKey, merged[staleKey], summary, touchedKeys);
	} else if (targetKey in incoming) {
		writeValue(merged, targetKey, incoming[targetKey], summary, touchedKeys);
	}
}

function removeKeys(merged: Metadata, keys: string[], summary: MergeSummary, touchedKeys: Set<string>): void {
	for (const key of keys) {
		summary.changes.push({ key, kind: 'removed', before: merged[key] });
		delete merged[key];
		summary.removed.push(key);
		touchedKeys.add(key);
	}
}

export interface NoteUpdateSummary extends MergeSummary {
	/** False when the only difference is the `lastUpdate` stamp, i.e. the note is already up to date. */
	changed: boolean;
}

/**
 * Strips the merge result down to its summary and decides whether the note really changed.
 * `lastUpdate` is rewritten on every merge, so it is ignored when deciding and left out of `changes`, but stays in `updated` / `added`.
 */
export function toNoteUpdateSummary(result: MergeSummary, lastUpdateKey: string): NoteUpdateSummary {
	const isRealChange = (key: string): boolean => key !== lastUpdateKey;
	const changed = result.updated.some(isRealChange) || result.added.some(isRealChange) || result.removed.length > 0;
	return {
		updated: result.updated,
		added: result.added,
		removed: result.removed,
		preserved: result.preserved,
		// the stamp changes on every merge, listing it would only add noise to every report
		changes: result.changes.filter(change => isRealChange(change.key)),
		changed,
	};
}

/**
 * Narrows a merge to the given model properties: only their keys are written, migrated or seeded, every other key of the
 * note is left exactly as it is. The `lastUpdate` stamp always goes along, so a note that changes is still stamped.
 */
export function restrictToProperties(ownedProperties: OwnedProperty[], incoming: Metadata, properties: string[]): { ownedProperties: OwnedProperty[]; incoming: Metadata } {
	const wanted = new Set([...properties, 'lastUpdate']);
	const owned = ownedProperties.filter(property => wanted.has(property.property));
	const keys = new Set(owned.map(property => property.targetKey).filter((key): key is string => key !== null));
	return { ownedProperties: owned, incoming: Object.fromEntries(Object.entries(incoming).filter(([key]) => keys.has(key))) };
}

/** Compares two whole frontmatter objects key by key, for changes that do not go through {@link mergeFrontmatter}. */
export function diffFrontmatter(before: Metadata, after: Metadata): MergeSummary {
	const summary: MergeSummary = { updated: [], added: [], removed: [], preserved: [], changes: [] };
	for (const [key, value] of Object.entries(after)) {
		if (!(key in before)) {
			summary.added.push(key);
			summary.changes.push({ key, kind: 'added', after: value });
		} else if (!isSameValue(before[key], value)) {
			summary.updated.push(key);
			summary.changes.push({ key, kind: 'updated', before: before[key], after: value });
		} else {
			summary.preserved.push(key);
		}
	}
	for (const key of Object.keys(before)) {
		if (!(key in after)) {
			summary.removed.push(key);
			summary.changes.push({ key, kind: 'removed', before: before[key] });
		}
	}
	return summary;
}
