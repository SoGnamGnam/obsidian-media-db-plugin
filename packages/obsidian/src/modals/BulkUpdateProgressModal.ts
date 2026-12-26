import type { App, ButtonComponent, TFile } from 'obsidian';
import { Modal, Notice, Setting } from 'obsidian';
import type { BatchProgress } from 'packages/obsidian/src/utils/BatchRunner';
import type { BulkUpdateResult, BulkUpdateTarget } from 'packages/obsidian/src/utils/BulkUpdateHelper';

/**
 * Shows the progress of a running bulk update and lets the user cancel it. Closing the modal does not stop the run:
 * it keeps going in the background and a notice tells when it is done.
 */
export class BulkUpdateProgressModal extends Modal {
	private progressEl?: HTMLProgressElement;
	private statusEl?: HTMLElement;
	private currentEl?: HTMLElement;
	private button?: ButtonComponent;
	private isOpen = false;
	private finished = false;
	private reportFile?: TFile;

	constructor(
		app: App,
		private readonly dryRun: boolean,
		private readonly total: number,
		private readonly onCancel: () => void,
	) {
		super(app);
	}

	onOpen(): void {
		this.isOpen = true;
		const { contentEl } = this;
		contentEl.createEl('h2', { text: this.dryRun ? 'Bulk update preview' : 'Bulk update' });

		this.progressEl = contentEl.createEl('progress', { cls: 'media-db-plugin-bulk-update-progress' });
		this.progressEl.max = Math.max(1, this.total);
		this.progressEl.value = 0;
		this.statusEl = contentEl.createEl('p', { text: `0 / ${this.total}` });
		this.currentEl = contentEl.createEl('small', { cls: 'media-db-plugin-list-text' });
		contentEl.createEl('small', { cls: 'media-db-plugin-list-text', text: 'You can close this window, the update keeps running.' });

		new Setting(contentEl).addButton(btn => {
			this.button = btn;
			btn.setButtonText('Cancel');
			btn.buttonEl.addClass('media-db-plugin-button');
			btn.onClick(() => {
				if (this.finished) {
					void this.openReport();
					return;
				}
				this.onCancel();
				btn.setButtonText('Cancelling…');
				btn.setDisabled(true);
			});
		});
	}

	setProgress(progress: BatchProgress<BulkUpdateTarget>): void {
		if (!this.isOpen) {
			return;
		}
		if (this.progressEl) {
			this.progressEl.value = progress.done;
		}
		this.statusEl?.setText(`${progress.done} / ${progress.total} · ${progress.ok} ok · ${progress.skipped} skipped · ${progress.errors} failed`);
		if (progress.last) {
			this.currentEl?.setText(progress.last.file.path);
		}
	}

	finish(result: BulkUpdateResult, reportFile: TFile | undefined): void {
		this.finished = true;
		this.reportFile = reportFile;
		const cancelled = result.cancelled > 0 ? `, ${result.cancelled} cancelled` : '';
		const summary = `${result.ok} ok, ${result.skipped} skipped, ${result.errors} failed${cancelled}.`;

		if (!this.isOpen) {
			new Notice(`Bulk update done: ${summary}${reportFile ? ` Report: ${reportFile.path}` : ''}`);
			return;
		}

		this.statusEl?.setText(`Done: ${summary}`);
		this.currentEl?.setText(reportFile ? `Report written to ${reportFile.path}` : 'The report could not be written, see the console.');
		if (this.button) {
			this.button.setDisabled(!reportFile);
			this.button.setButtonText('Open report');
			this.button.setCta();
		}
	}

	private async openReport(): Promise<void> {
		if (this.reportFile) {
			await this.app.workspace.getLeaf('tab').openFile(this.reportFile);
		}
		this.close();
	}

	onClose(): void {
		this.isOpen = false;
		this.contentEl.empty();
	}
}
