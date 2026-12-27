import type { MDBError } from 'packages/obsidian/src/utils/MDBError';
import type { Result } from 'packages/obsidian/src/utils/result';

/**
 * Frontmatter key prefixes owned by account syncs. Metadata updates never write these keys (they are no model property,
 * so a merge keeps them), and a recreate carries them over like the userData fields.
 */
export const SYNC_FIELD_PREFIXES: readonly string[] = ['bgg_'];

export function isSyncField(key: string): boolean {
	return SYNC_FIELD_PREFIXES.some(prefix => key.startsWith(prefix));
}

export interface SyncOptions {
	dryRun: boolean;
	/** Overrides the account configured in the settings, e.g. from the CLI. */
	account?: string;
}

export interface SyncOutcome {
	/** One line, for a notice or the first line of the CLI output. */
	summary: string;
	/** Markdown report note body. */
	report: string;
	/** Machine readable result for `format=json`. */
	data: unknown;
}

/**
 * Account data of an external service (a BGG collection, a Steam library) mirrored into the vault notes. `APIModel`
 * covers public metadata; a sync provider covers what belongs to the user's account.
 */
export interface SyncProvider {
	/** Short id for commands and the CLI, e.g. `bgg`. */
	readonly id: string;
	readonly name: string;
	sync(options: SyncOptions): Promise<Result<SyncOutcome, MDBError>>;
}

const blockPattern = (name: string): RegExp => new RegExp(`\\n*<!-- mdb-sync:${name} -->[\\s\\S]*?<!-- /mdb-sync:${name} -->\\n?`);
const anyBlockPattern = /<!-- mdb-sync:([\w-]+) -->[\s\S]*?<!-- \/mdb-sync:\1 -->/g;

/** Wraps a sync-owned part of a note body in markers, so the next sync can find and replace it. */
export function wrapManagedBlock(name: string, content: string): string {
	return `<!-- mdb-sync:${name} -->\n${content.trim()}\n<!-- /mdb-sync:${name} -->`;
}

/**
 * Puts `block` (already wrapped) in place of the managed block `name`, or at the end of the note when there is none.
 * An empty `block` removes it. Everything outside the markers is left as it is.
 */
export function replaceManagedBlock(content: string, name: string, block: string | undefined): string {
	const pattern = blockPattern(name);
	if (pattern.test(content)) {
		// a function, so that a `$` in the block is not read as a replacement pattern
		return content.replace(pattern, (_match, offset: number) => (block ? `${offset > 0 ? '\n\n' : ''}${block}\n` : '\n'));
	}
	if (!block) {
		return content;
	}
	return `${content.replace(/\s*$/, '')}\n\n${block}\n`;
}

/** The managed blocks of a note, wrapped, in order. */
export function extractManagedBlocks(content: string): { name: string; block: string }[] {
	return Array.from(content.matchAll(anyBlockPattern), match => ({ name: match[1], block: match[0] }));
}
