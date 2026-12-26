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
