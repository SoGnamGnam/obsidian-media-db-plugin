import type { App, ButtonComponent } from 'obsidian';
import { Modal, Setting } from 'obsidian';
import type { BggImportGroup, BggMissingGame } from 'packages/obsidian/src/utils/BggMissingImport';
import { BGG_IMPORT_GROUPS, DEFAULT_BGG_IMPORT_GROUPS, filterMissingGames } from 'packages/obsidian/src/utils/BggMissingImport';

const GROUP_LABELS: Record<BggImportGroup, string> = {
	owned: 'Owned',
	played: 'Played or rated',
	wanted: 'Wishlist and wanted',
	other: 'Other',
};

/** Checklist of the collection games without a note. Every game the filters show starts ticked. Resolves `undefined` when dismissed. */
export class BggImportModal extends Modal {
	private readonly groups = new Set<BggImportGroup>(DEFAULT_BGG_IMPORT_GROUPS);
	private expansions = false;
	/** Kept across filter changes, so a game unticked once stays unticked. */
	private readonly unticked = new Set<string>();
	private submitted = false;
	private listEl?: HTMLElement;
	private importButton?: ButtonComponent;

	constructor(
		app: App,
		private readonly games: BggMissingGame[],
		private readonly onSubmit: (games: BggMissingGame[] | undefined) => void,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.createEl('h2', { text: 'Import missing BoardGameGeek games' });
		contentEl.createEl('p', { cls: 'media-db-plugin-bulk-update-count', text: `${this.games.length} games of your collection have no note.` });

		for (const group of BGG_IMPORT_GROUPS) {
			const count = filterMissingGames(this.games, { groups: [group], expansions: true }).length;
			if (count === 0) {
				continue;
			}
			new Setting(contentEl).setName(`${GROUP_LABELS[group]} (${count})`).addToggle(toggle =>
				toggle.setValue(this.groups.has(group)).onChange(value => {
					if (value) {
						this.groups.add(group);
					} else {
						this.groups.delete(group);
					}
					this.renderList();
				}),
			);
		}
		const expansionCount = this.games.filter(game => game.isExpansion).length;
		if (expansionCount > 0) {
			new Setting(contentEl).setName(`Include expansions (${expansionCount})`).addToggle(toggle =>
				toggle.setValue(this.expansions).onChange(value => {
					this.expansions = value;
					this.renderList();
				}),
			);
		}

		new Setting(contentEl)
			.setName('Games to import')
			.addButton(btn => btn.setButtonText('All').onClick(() => this.tickVisible(true)))
			.addButton(btn => btn.setButtonText('None').onClick(() => this.tickVisible(false)));
		this.listEl = contentEl.createDiv({ cls: 'media-db-plugin-bgg-import-list' });

		new Setting(contentEl)
			.addButton(btn => {
				btn.setButtonText('Cancel');
				btn.onClick(() => this.close());
				btn.buttonEl.addClass('media-db-plugin-button');
			})
			.addButton(btn => {
				this.importButton = btn;
				btn.setCta();
				btn.onClick(() => this.submit());
				btn.buttonEl.addClass('media-db-plugin-button');
			});
		this.renderList();
	}

	private visible(): BggMissingGame[] {
		return filterMissingGames(this.games, { groups: [...this.groups], expansions: this.expansions });
	}

	private selected(): BggMissingGame[] {
		return this.visible().filter(game => !this.unticked.has(game.item.id));
	}

	private tickVisible(ticked: boolean): void {
		for (const { item } of this.visible()) {
			this.setTicked(item.id, ticked);
		}
		this.renderList();
	}

	private setTicked(id: string, ticked: boolean): void {
		if (ticked) {
			this.unticked.delete(id);
		} else {
			this.unticked.add(id);
		}
	}

	private renderList(): void {
		const { listEl } = this;
		if (!listEl) {
			return;
		}
		listEl.empty();
		const visible = this.visible();
		if (visible.length === 0) {
			listEl.createEl('p', { cls: 'media-db-plugin-bulk-update-count', text: 'No games match the filters.' });
		}
		for (const { item, isExpansion } of visible) {
			const label = listEl.createEl('label', { cls: 'media-db-plugin-bgg-import-item' });
			const checkbox = label.createEl('input', { type: 'checkbox' });
			checkbox.checked = !this.unticked.has(item.id);
			checkbox.addEventListener('change', () => {
				this.setTicked(item.id, checkbox.checked);
				this.updateButton();
			});
			label.createSpan({ text: item.name });
			const details = [
				isExpansion ? 'expansion' : '',
				...item.statuses,
				item.numPlays > 0 ? `${item.numPlays} ${item.numPlays === 1 ? 'play' : 'plays'}` : '',
				item.rating === undefined ? '' : `rated ${item.rating}`,
			].filter(Boolean);
			label.createEl('small', { cls: 'media-db-plugin-list-text', text: details.join(' · ') });
		}
		this.updateButton();
	}

	private updateButton(): void {
		const count = this.selected().length;
		this.importButton?.setButtonText(`Import ${count} ${count === 1 ? 'game' : 'games'}`).setDisabled(count === 0);
	}

	private submit(): void {
		const selected = this.selected();
		if (selected.length === 0) {
			return;
		}
		this.submitted = true;
		this.onSubmit(selected);
		this.close();
	}

	onClose(): void {
		if (!this.submitted) {
			this.onSubmit(undefined);
		}
		this.contentEl.empty();
	}
}
