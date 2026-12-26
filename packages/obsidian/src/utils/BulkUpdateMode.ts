/** Kept apart from BulkUpdateHelper, which imports the modals that need these values at load time. */
export enum BulkUpdateMode {
	/** Refresh the api fields, keep manual edits and the body. */
	Merge = 'merge',
	/** Like merge, limited to the chosen fields. */
	Fields = 'fields',
	/** Regenerate frontmatter and body from the template, keeping only the userData fields. */
	Recreate = 'recreate',
}

export const BULK_UPDATE_MODE_LABELS: Record<BulkUpdateMode, string> = {
	[BulkUpdateMode.Merge]: 'merge, manual edits kept',
	[BulkUpdateMode.Fields]: 'selected fields only',
	[BulkUpdateMode.Recreate]: 'recreate from template, body and extra fields replaced',
};
