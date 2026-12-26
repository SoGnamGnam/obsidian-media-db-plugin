import { Modal, Setting } from 'obsidian';
import type MediaDbPlugin from 'packages/obsidian/src/main';
import type { BulkUpdateOptions } from 'packages/obsidian/src/utils/BulkUpdateHelper';
import type { MediaType } from 'packages/obsidian/src/utils/MediaType';
import { MEDIA_TYPES } from 'packages/obsidian/src/utils/MediaTypeManager';
import { unCamelCase } from 'packages/obsidian/src/utils/Utils';

/** Asks which notes a bulk update covers and whether it only previews. Resolves `undefined` when dismissed. */
export class BulkUpdateModal extends Modal {
	private readonly selectedTypes: Set<MediaType>;
	private dryRun = true;
	private submitted = false;
	private countEl?: HTMLElement;

	constructor(
		readonly plugin: MediaDbPlugin,
		preselectedTypes: MediaType[],
		private readonly countMatches: (types: MediaType[]) => number,
		private readonly onSubmit: (options: BulkUpdateOptions | undefined) => void,
	) {
		super(plugin.app);
		this.selectedTypes = new Set(preselectedTypes);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.createEl('h2', { text: 'Bulk update notes' });
		contentEl.createEl('p', {
			text: 'Refreshes the API fields of every matching note and keeps the fields you filled in yourself, along with the note body. Notes that are already up to date are not touched.',
		});

		for (const type of MEDIA_TYPES) {
			new Setting(contentEl).setName(unCamelCase(type)).addToggle(toggle =>
				toggle.setValue(this.selectedTypes.has(type)).onChange(value => {
					if (value) {
						this.selectedTypes.add(type);
					} else {
						this.selectedTypes.delete(type);
					}
					this.updateCount();
				}),
			);
		}

		new Setting(contentEl)
			.setName('Dry run')
			.setDesc('Only write a report of what would change.')
			.addToggle(toggle => toggle.setValue(this.dryRun).onChange(value => (this.dryRun = value)));

		this.countEl = contentEl.createEl('p', { cls: 'media-db-plugin-bulk-update-count' });
		this.updateCount();

		new Setting(contentEl)
			.addButton(btn => {
				btn.setButtonText('Cancel');
				btn.onClick(() => this.close());
				btn.buttonEl.addClass('media-db-plugin-button');
			})
			.addButton(btn => {
				btn.setButtonText('Start');
				btn.setCta();
				btn.onClick(() => {
					if (this.selectedTypes.size === 0) {
						return;
					}
					this.submitted = true;
					this.onSubmit({ mediaTypes: MEDIA_TYPES.filter(type => this.selectedTypes.has(type)), dryRun: this.dryRun });
					this.close();
				});
				btn.buttonEl.addClass('media-db-plugin-button');
			});
	}

	private updateCount(): void {
		const count = this.selectedTypes.size > 0 ? this.countMatches([...this.selectedTypes]) : 0;
		this.countEl?.setText(`${count} matching ${count === 1 ? 'note' : 'notes'}.`);
	}

	onClose(): void {
		if (!this.submitted) {
			this.onSubmit(undefined);
		}
		this.contentEl.empty();
	}
}
