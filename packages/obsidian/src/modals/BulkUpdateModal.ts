import type { ButtonComponent } from 'obsidian';
import { Modal, Setting } from 'obsidian';
import type MediaDbPlugin from 'packages/obsidian/src/main';
import type { BulkUpdateOptions } from 'packages/obsidian/src/utils/BulkUpdateHelper';
import { BulkUpdateMode } from 'packages/obsidian/src/utils/BulkUpdateMode';
import type { MediaType } from 'packages/obsidian/src/utils/MediaType';
import { MEDIA_TYPES } from 'packages/obsidian/src/utils/MediaTypeManager';
import { unCamelCase } from 'packages/obsidian/src/utils/Utils';

export interface BulkUpdateModalSource {
	countMatches: (types: MediaType[]) => number;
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
	private dryRun = true;
	private submitted = false;
	/** A real recreate run needs a second click, which shows the note count. */
	private confirmingRecreate = false;
	private startButton?: ButtonComponent;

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

		const count = this.matchCount();
		contentEl.createEl('p', { cls: 'media-db-plugin-bulk-update-count', text: `${count} matching ${count === 1 ? 'note' : 'notes'}.` });

		new Setting(contentEl)
			.addButton(btn => {
				btn.setButtonText('Cancel');
				btn.onClick(() => this.close());
				btn.buttonEl.addClass('media-db-plugin-button');
			})
			.addButton(btn => {
				this.startButton = btn;
				btn.setButtonText('Start');
				btn.setCta();
				btn.setDisabled(!this.canStart());
				btn.onClick(() => this.start());
				btn.buttonEl.addClass('media-db-plugin-button');
			});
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
		return this.selectedTypes.size > 0 ? this.source.countMatches([...this.selectedTypes]) : 0;
	}

	private canStart(): boolean {
		return this.selectedTypes.size > 0 && (this.mode !== BulkUpdateMode.Fields || this.selectedFields.size > 0);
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
