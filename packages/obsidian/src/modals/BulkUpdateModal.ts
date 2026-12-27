import type { ButtonComponent } from 'obsidian';
import { Modal, normalizePath, Setting } from 'obsidian';
import type MediaDbPlugin from 'packages/obsidian/src/main';
import { FolderSuggest } from 'packages/obsidian/src/settings/suggesters/FolderSuggest';
import type { BulkUpdateFilters, BulkUpdateOptions } from 'packages/obsidian/src/utils/BulkUpdateHelper';
import { parseOlderThanDays } from 'packages/obsidian/src/utils/BulkUpdateHelper';
import { BulkUpdateMode } from 'packages/obsidian/src/utils/BulkUpdateMode';
import type { MediaType } from 'packages/obsidian/src/utils/MediaType';
import { MEDIA_TYPES } from 'packages/obsidian/src/utils/MediaTypeManager';
import { unCamelCase } from 'packages/obsidian/src/utils/Utils';

export interface BulkUpdateModalSource {
	countMatches: (types: MediaType[], filters: BulkUpdateFilters) => number;
	getFields: (types: MediaType[]) => string[];
}

const MODE_DESCRIPTIONS: Record<BulkUpdateMode, string> = {
	[BulkUpdateMode.Merge]: 'Refreshes the API fields and keeps the fields you filled in yourself, along with the note body.',
	[BulkUpdateMode.Fields]: 'Refreshes only the fields you pick below. Everything else in the note stays as it is.',
	[BulkUpdateMode.Recreate]:
		'Regenerates every note from the API and the current template. The note body and every field the API does not write are replaced; only your own fields (watched, personal rating, …) are kept. The file keeps its name.',
};

/** Asks which notes a bulk update covers, how and whether it only previews. Resolves `undefined` when dismissed. */
export class BulkUpdateModal extends Modal {
	private readonly selectedTypes: Set<MediaType>;
	private readonly selectedFields = new Set<string>();
	private mode = BulkUpdateMode.Merge;
	private folder = '';
	private olderThan = '';
	private dryRun = true;
	private submitted = false;
	/** A real recreate run needs a second click, which shows the note count. */
	private confirmingRecreate = false;
	private startButton?: ButtonComponent;
	private countEl?: HTMLElement;

	constructor(
		readonly plugin: MediaDbPlugin,
		preselectedTypes: MediaType[],
		private readonly source: BulkUpdateModalSource,
		private readonly onSubmit: (options: BulkUpdateOptions | undefined) => void,
	) {
		super(plugin.app);
		this.selectedTypes = new Set(preselectedTypes);
	}

	onOpen(): void {
		this.render();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.confirmingRecreate = false;
		contentEl.createEl('h2', { text: 'Bulk update notes' });

		new Setting(contentEl)
			.setName('Mode')
			.setDesc(MODE_DESCRIPTIONS[this.mode])
			.addDropdown(dropdown =>
				dropdown
					.addOption(BulkUpdateMode.Merge, 'Merge')
					.addOption(BulkUpdateMode.Fields, 'Selected fields only')
					.addOption(BulkUpdateMode.Recreate, 'Recreate from template')
					.setValue(this.mode)
					.onChange(value => {
						this.mode = value as BulkUpdateMode;
						this.render();
					}),
			);

		contentEl.createEl('h3', { text: 'Media types' });
		for (const type of MEDIA_TYPES) {
			new Setting(contentEl).setName(unCamelCase(type)).addToggle(toggle =>
				toggle.setValue(this.selectedTypes.has(type)).onChange(value => {
					if (value) {
						this.selectedTypes.add(type);
					} else {
						this.selectedTypes.delete(type);
					}
					this.render();
				}),
			);
		}

		this.renderFilters(contentEl);

		if (this.mode === BulkUpdateMode.Fields) {
			this.renderFields(contentEl);
		}

		new Setting(contentEl)
			.setName('Dry run')
			.setDesc('Only write a report of what would change.')
			.addToggle(toggle =>
				toggle.setValue(this.dryRun).onChange(value => {
					this.dryRun = value;
					this.render();
				}),
			);

		this.countEl = contentEl.createEl('p', { cls: 'media-db-plugin-bulk-update-count' });

		new Setting(contentEl)
			.addButton(btn => {
				btn.setButtonText('Cancel');
				btn.onClick(() => this.close());
				btn.buttonEl.addClass('media-db-plugin-button');
			})
			.addButton(btn => {
				this.startButton = btn;
				btn.setCta();
				btn.onClick(() => this.start());
				btn.buttonEl.addClass('media-db-plugin-button');
			});
		this.refreshMatches();
	}

	private renderFilters(contentEl: HTMLElement): void {
		contentEl.createEl('h3', { text: 'Filters' });

		// these only refresh the count: a full render would take the focus away while typing
		new Setting(contentEl)
			.setName('Folder')
			.setDesc('Only notes in this folder and its subfolders. Empty: the whole vault.')
			.addSearch(search => {
				const setFolder = (value: string): void => {
					this.folder = value;
					this.refreshMatches();
				};
				const suggester = new FolderSuggest(this.app, search.inputEl);
				suggester.onSelect(folder => {
					search.setValue(folder.path);
					setFolder(folder.path);
					suggester.close();
				});
				search.setPlaceholder('Whole vault').setValue(this.folder).onChange(setFolder);
			});

		new Setting(contentEl)
			.setName('Not updated for (days)')
			.setDesc('Only notes whose last update is at least this many days old, or that have none. Empty: any.')
			.addText(text => {
				text.inputEl.inputMode = 'numeric';
				text.setPlaceholder('Any')
					.setValue(this.olderThan)
					.onChange(value => {
						this.olderThan = value;
						this.refreshMatches();
					});
			});
	}

	/** Shows the match count for the current filters and takes back a pending recreate confirmation, which was for another count. */
	private refreshMatches(): void {
		this.confirmingRecreate = false;
		const days = parseOlderThanDays(this.olderThan);
		const count = this.matchCount();
		this.countEl?.setText(days.ok ? `${count} matching ${count === 1 ? 'note' : 'notes'}.` : (days.error.userMessage ?? days.error.message));
		this.startButton?.setButtonText('Start');
		this.startButton?.buttonEl.removeClass('mod-warning');
		this.startButton?.setDisabled(!this.canStart());
	}

	/** Undefined while the days input is not a valid number, so that a typo never widens the selection. */
	private filters(): BulkUpdateFilters | undefined {
		const days = parseOlderThanDays(this.olderThan);
		if (!days.ok) {
			return undefined;
		}
		const folder = this.folder.trim();
		return { folder: folder ? normalizePath(folder) : undefined, olderThanDays: days.value };
	}

	private renderFields(contentEl: HTMLElement): void {
		contentEl.createEl('h3', { text: 'Fields to refresh' });
		const fields = this.source.getFields([...this.selectedTypes]);
		// a field of a type that was unticked meanwhile is no longer offered, so it must not linger in the selection
		for (const field of [...this.selectedFields]) {
			if (!fields.includes(field)) {
				this.selectedFields.delete(field);
			}
		}
		if (fields.length === 0) {
			contentEl.createEl('p', { cls: 'media-db-plugin-bulk-update-count', text: 'Pick a media type first.' });
			return;
		}

		const list = contentEl.createDiv({ cls: 'media-db-plugin-bulk-update-fields' });
		for (const field of fields) {
			new Setting(list).setName(field).addToggle(toggle =>
				toggle.setValue(this.selectedFields.has(field)).onChange(value => {
					if (value) {
						this.selectedFields.add(field);
					} else {
						this.selectedFields.delete(field);
					}
					this.startButton?.setDisabled(!this.canStart());
				}),
			);
		}
	}

	private matchCount(): number {
		const filters = this.filters();
		return filters && this.selectedTypes.size > 0 ? this.source.countMatches([...this.selectedTypes], filters) : 0;
	}

	private canStart(): boolean {
		return this.matchCount() > 0 && (this.mode !== BulkUpdateMode.Fields || this.selectedFields.size > 0);
	}

	private start(): void {
		if (!this.canStart()) {
			return;
		}
		if (this.mode === BulkUpdateMode.Recreate && !this.dryRun && !this.confirmingRecreate) {
			this.confirmingRecreate = true;
			const count = this.matchCount();
			this.startButton?.setButtonText(`Recreate ${count} ${count === 1 ? 'note' : 'notes'}? Click to confirm`);
			this.startButton?.setWarning();
			return;
		}

		this.submitted = true;
		this.onSubmit({
			...this.filters(),
			mediaTypes: MEDIA_TYPES.filter(type => this.selectedTypes.has(type)),
			dryRun: this.dryRun,
			mode: this.mode,
			fields: this.mode === BulkUpdateMode.Fields ? [...this.selectedFields].sort((a, b) => a.localeCompare(b)) : undefined,
		});
		this.close();
	}

	onClose(): void {
		if (!this.submitted) {
			this.onSubmit(undefined);
		}
		this.contentEl.empty();
	}
}
