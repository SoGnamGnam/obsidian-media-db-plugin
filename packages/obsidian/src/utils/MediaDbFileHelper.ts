import { TFile, TFolder } from 'obsidian';
import { Notice, normalizePath, parseYaml, stringifyYaml } from 'obsidian';
import type MediaDbPlugin from 'packages/obsidian/src/main';
import type { OverwriteAction } from 'packages/obsidian/src/modals/ConfirmOverwriteModal';
import { ConfirmOverwriteModal } from 'packages/obsidian/src/modals/ConfirmOverwriteModal';
import type { MediaTypeModel } from 'packages/obsidian/src/models/MediaTypeModel';
import type { NoteUpdateSummary } from 'packages/obsidian/src/utils/frontmatterMerge';
import { getOwnedProperties, mergeFrontmatter, toNoteUpdateSummary } from 'packages/obsidian/src/utils/frontmatterMerge';
import { Logger } from 'packages/obsidian/src/utils/Logger';
import type { MDBError } from 'packages/obsidian/src/utils/MDBError';
import { MDBErrorKind, toMdbError } from 'packages/obsidian/src/utils/MDBError';
import type { MediaType } from 'packages/obsidian/src/utils/MediaType';
import { requestUrlWithRetry } from 'packages/obsidian/src/utils/requestWithRetry';
import type { Result } from 'packages/obsidian/src/utils/result';
import { err, ok } from 'packages/obsidian/src/utils/result';
import type { CreateNoteOptions } from 'packages/obsidian/src/utils/Utils';
import { hasTemplaterPlugin, replaceIllegalFileNameCharactersInString, useTemplaterPluginInFile } from 'packages/obsidian/src/utils/Utils';

export type Metadata = Record<string, unknown>;

export interface MediaTypeModelObj {
	id: string;
	type: MediaType;
	dataSource: string;
}

export class MediaDbFileHelper {
	readonly plugin: MediaDbPlugin;
	private readonly frontMatterRegExpPattern = '^(---)\\n[\\s\\S]*?\\n---';

	constructor(plugin: MediaDbPlugin) {
		this.plugin = plugin;
	}

	async createMediaDbNotes(models: MediaTypeModel[], attachFile?: TFile, openNote: boolean = true): Promise<Result<void, MDBError>> {
		const results = await Promise.all(models.map(model => this.createMediaDbNoteFromModel(model, { attachTemplate: true, attachFile, openNote })));

		const failures = results.filter(result => !result.ok);
		if (failures.length > 0) {
			Logger.warn(
				'MDB | Some notes failed to create:',
				failures.map(result => result.error),
			);
			new Notice(`${models.length - failures.length} of ${models.length} notes created successfully.`);
			return err(failures[0].error);
		}

		return ok(undefined);
	}

	async createMediaDbNoteFromModel(mediaTypeModel: MediaTypeModel, options: CreateNoteOptions): Promise<Result<void, MDBError>> {
		Logger.debug('MDB | creating new note');

		const folderResult = await this.attempt(() => this.plugin.mediaTypeManager.getFolder(mediaTypeModel, this.plugin.app), {
			kind: MDBErrorKind.Vault,
			message: 'Failed to determine note folder',
			userMessage: 'Failed to determine note folder',
		});
		if (!folderResult.ok) {
			return folderResult;
		}

		options.folder ??= folderResult.value;

		// resolved before the note is built, so an existing note can be refreshed in place
		// instead of being regenerated and replaced
		const fileName = replaceIllegalFileNameCharactersInString(this.plugin.mediaTypeManager.getFileName(mediaTypeModel));
		const existingFile = this.getNoteAtPath(options.folder, fileName);

		if (existingFile && !options.overwriteConfirmed) {
			const action = await new Promise<OverwriteAction>(resolve => {
				new ConfirmOverwriteModal(this.plugin.app, fileName, resolve, { allowUpdate: true }).open();
			});

			if (action === 'cancel') {
				return err({ kind: MDBErrorKind.Cancelled, message: 'MDB | file creation cancelled by user', userMessage: 'MDB | file creation cancelled by user' });
			}

			if (action === 'update') {
				const mergeResult = await this.updateNoteMerging(existingFile, mediaTypeModel);
				if (!mergeResult.ok) {
					return mergeResult;
				}

				this.notifyMergeSummary(mergeResult.value);

				// mirrors what happens after an overwrite, so both answers leave the user on the note
				if (options.openNote) {
					await this.openNote(existingFile);
				}

				return ok(undefined);
			}

			options.overwriteConfirmed = true;
		}

		// stamp the write time, so notes can be checked for staleness without querying the api again
		mediaTypeModel.lastUpdate = new Date().toISOString();

		if (this.plugin.settings.imageDownload) {
			const imageResult = await this.downloadImageForMediaModel(mediaTypeModel);
			if (!imageResult.ok) {
				return imageResult;
			}
		}

		const fileContentResult = await this.attempt(() => this.generateMediaDbNoteContents(mediaTypeModel, options), {
			kind: MDBErrorKind.Unexpected,
			message: 'Failed to generate note contents',
			userMessage: 'Failed to generate note contents',
		});
		if (!fileContentResult.ok) {
			return fileContentResult;
		}

		const targetFileResult = await this.createNote(fileName, fileContentResult.value, options);
		if (!targetFileResult.ok) {
			return targetFileResult;
		}

		if (this.plugin.settings.enableTemplaterIntegration) {
			const templaterResult = await this.attempt(() => useTemplaterPluginInFile(this.plugin.app, targetFileResult.value), {
				kind: MDBErrorKind.Unexpected,
				message: 'Failed to apply templater to the note',
				userMessage: 'Failed to apply templater to the note',
			});
			if (!templaterResult.ok) {
				return templaterResult;
			}
		}

		return ok(undefined);
	}

	async updateActiveNote(onlyMetadata: boolean = false): Promise<void> {
		const activeFile = this.plugin.app.workspace.getActiveFile() ?? undefined;
		if (!activeFile) {
			throw new Error('MDB | there is no active note');
		}

		let metadata = this.getMetadataFromFileCache(activeFile);
		metadata = this.plugin.modelPropertyMapper.convertObjectBack(metadata);

		Logger.debug(`MDB | read metadata`, metadata);

		if (!metadata?.type || !metadata?.dataSource || !metadata?.id) {
			throw new Error('MDB | active note is not a Media DB entry or is missing metadata');
		}

		const validOldMetadata: MediaTypeModelObj = metadata as unknown as MediaTypeModelObj;
		Logger.debug(`MDB | validOldMetadata`, validOldMetadata);

		const oldMediaTypeModel = this.plugin.mediaTypeManager.createMediaTypeModelFromMediaType(validOldMetadata, validOldMetadata.type);
		Logger.debug(`MDB | oldMediaTypeModel created`, oldMediaTypeModel);

		const newMediaTypeModelResult = await this.plugin.apiManager.queryDetailedInfoById(validOldMetadata.id, validOldMetadata.dataSource);
		if (!newMediaTypeModelResult.ok) {
			this.plugin.errorReporter.report(newMediaTypeModelResult.error);
			return;
		}

		let newMediaTypeModel = newMediaTypeModelResult.value;
		if (!newMediaTypeModel) {
			return;
		}

		newMediaTypeModel = Object.assign(oldMediaTypeModel, newMediaTypeModel.getWithOutUserData());
		Logger.debug(`MDB | newMediaTypeModel after merge`, newMediaTypeModel);

		if (onlyMetadata) {
			const result = await this.createMediaDbNoteFromModel(newMediaTypeModel, { attachFile: activeFile, folder: activeFile.parent ?? undefined, openNote: true });
			if (!result.ok) {
				this.plugin.errorReporter.report(result.error);
			}
		} else {
			const result = await this.createMediaDbNoteFromModel(newMediaTypeModel, { attachTemplate: true, folder: activeFile.parent ?? undefined, openNote: true });
			if (!result.ok) {
				this.plugin.errorReporter.report(result.error);
			}
		}
	}

	/**
	 * Refreshes an existing note in place: api owned frontmatter fields are overwritten, everything
	 * the user put in the note - both extra keys and `userData` fields - is kept, and the note body
	 * is left alone. Unlike {@link createMediaDbNoteFromModel} the file is never recreated.
	 *
	 * A note whose fields would not change apart from `lastUpdate` is left untouched and reported with
	 * `changed: false`, so refreshing an up to date note never shows up as a modification.
	 *
	 * With `dryRun` nothing is written (no image download, no frontmatter change); the summary describes what a real run would do.
	 */
	async updateNoteMerging(file: TFile, mediaTypeModel: MediaTypeModel, options: { dryRun?: boolean } = {}): Promise<Result<NoteUpdateSummary, MDBError>> {
		mediaTypeModel.lastUpdate = new Date().toISOString();

		const propertyMappings = this.plugin.settings.propertyMappingModels.find(model => model.type === mediaTypeModel.getMediaType())?.properties ?? [];
		const ownedProperties = getOwnedProperties(propertyMappings);
		const userDataKeys = Object.keys(mediaTypeModel.userData);
		const lastUpdateKey = ownedProperties.find(owned => owned.property === 'lastUpdate')?.targetKey ?? 'lastUpdate';

		// planned against the link a real run would write, so a remote url never counts as a change on its own
		const metadata = mediaTypeModel.toMetaDataObject();
		if (this.plugin.settings.imageDownload && this.hasRemoteImage(mediaTypeModel)) {
			metadata.image = `[[${this.getLocalImagePath(mediaTypeModel, mediaTypeModel.image)}]]`;
		}
		const planned = mergeFrontmatter(this.getMetadataFromFileCache(file), this.plugin.modelPropertyMapper.convertObject(metadata), ownedProperties, userDataKeys);
		const plannedSummary = toNoteUpdateSummary(planned, lastUpdateKey);

		if (options.dryRun) {
			return ok(plannedSummary);
		}

		if (this.plugin.settings.imageDownload) {
			// also runs for an unchanged note: it only hits the network when the local image is missing
			const imageResult = await this.downloadImageForMediaModel(mediaTypeModel);
			if (!imageResult.ok) {
				return imageResult;
			}
		}

		if (!plannedSummary.changed) {
			Logger.debug(`MDB | ${file.path} is up to date, not writing it`);
			return ok(plannedSummary);
		}

		const incoming = this.plugin.modelPropertyMapper.convertObject(mediaTypeModel.toMetaDataObject());
		let summary = plannedSummary;

		return await this.attempt(
			async () => {
				await this.plugin.app.fileManager.processFrontMatter(file, (frontmatter: Metadata) => {
					const result = mergeFrontmatter(frontmatter, incoming, ownedProperties, userDataKeys);
					summary = toNoteUpdateSummary(result, lastUpdateKey);

					for (const key of Object.keys(frontmatter)) {
						delete frontmatter[key];
					}
					Object.assign(frontmatter, result.merged);
				});

				Logger.debug(`MDB | merged metadata into ${file.path}`, summary);

				return summary;
			},
			{
				kind: MDBErrorKind.Vault,
				message: `MDB | failed to update the frontmatter of ${file.path}`,
				userMessage: 'Failed to update the note.',
			},
		);
	}

	/**
	 * Resolves the active note back to its api entry and refreshes it through {@link updateNoteMerging}.
	 */
	async updateActiveNoteMerging(): Promise<void> {
		const activeFile = this.plugin.app.workspace.getActiveFile() ?? undefined;
		if (!activeFile) {
			throw new Error('MDB | there is no active note');
		}

		// only the identity properties are read back here, and those are locked against remapping,
		// so this works regardless of the property mapping the note was written with
		const metadata = this.plugin.modelPropertyMapper.convertObjectBack(this.getMetadataFromFileCache(activeFile));
		if (!metadata?.type || !metadata?.dataSource || !metadata?.id) {
			throw new Error('MDB | active note is not a Media DB entry or is missing metadata');
		}

		const identity = metadata as unknown as MediaTypeModelObj;
		const modelResult = await this.plugin.apiManager.queryDetailedInfoById(String(identity.id), identity.dataSource);
		if (!modelResult.ok) {
			this.plugin.errorReporter.report(modelResult.error);
			return;
		}

		if (!modelResult.value) {
			return;
		}

		const updateResult = await this.updateNoteMerging(activeFile, modelResult.value);
		if (!updateResult.ok) {
			this.plugin.errorReporter.report(updateResult.error);
			return;
		}

		this.notifyMergeSummary(updateResult.value);
	}

	generateMediaDbNoteFrontmatterPreview(mediaTypeModel: MediaTypeModel): string {
		const metadata = mediaTypeModel.toMetaDataObject();
		// the real stamp is applied on write, this only keeps the preview from showing an empty field
		const lastUpdate = typeof metadata.lastUpdate === 'string' && metadata.lastUpdate ? metadata.lastUpdate : new Date().toISOString();

		const fileMetadata = this.plugin.modelPropertyMapper.convertObject({ ...metadata, lastUpdate });
		return stringifyYaml(fileMetadata);
	}

	async generateMediaDbNoteContents(mediaTypeModel: MediaTypeModel, options: CreateNoteOptions): Promise<string> {
		let template = await this.plugin.mediaTypeManager.getTemplate(mediaTypeModel, this.plugin.app);
		let fileMetadata: Record<string, unknown>;

		if (this.plugin.settings.useDefaultFrontMatter) {
			fileMetadata = this.plugin.modelPropertyMapper.convertObject(mediaTypeModel.toMetaDataObject());
		} else {
			fileMetadata = {
				id: mediaTypeModel.id,
				type: mediaTypeModel.type,
				dataSource: mediaTypeModel.dataSource,
				lastUpdate: mediaTypeModel.lastUpdate,
			};
		}

		let fileContent = '';
		template = options.attachTemplate ? template : '';

		const bodyContent = mediaTypeModel.getBodyContent();
		if (bodyContent) {
			fileContent = bodyContent + '\n';
		}

		({ fileMetadata, fileContent } = await this.attachFile(fileMetadata, fileContent, options.attachFile));
		({ fileMetadata, fileContent } = await this.attachTemplate(fileMetadata, fileContent, template));

		if (this.plugin.settings.enableTemplaterIntegration && hasTemplaterPlugin(this.plugin.app)) {
			fileContent = `---\n<%* const media = ${JSON.stringify(mediaTypeModel)} %>\n${stringifyYaml(fileMetadata)}---\n${fileContent}`;
		} else {
			fileContent = `---\n${stringifyYaml(fileMetadata)}---\n${fileContent}`;
		}

		return fileContent;
	}

	async attachFile(fileMetadata: Metadata, fileContent: string, fileToAttach?: TFile): Promise<{ fileMetadata: Metadata; fileContent: string }> {
		if (!fileToAttach) {
			return { fileMetadata, fileContent };
		}

		const attachFileMetadata = this.getMetadataFromFileCache(fileToAttach);
		fileMetadata = { ...attachFileMetadata, ...fileMetadata };

		let attachFileContent = await this.plugin.app.vault.read(fileToAttach);
		const regExp = new RegExp(this.frontMatterRegExpPattern);
		attachFileContent = attachFileContent.replace(regExp, '');
		attachFileContent = attachFileContent.startsWith('\n') ? attachFileContent.substring(1) : attachFileContent;
		fileContent += attachFileContent;

		return { fileMetadata, fileContent };
	}

	async attachTemplate(fileMetadata: Metadata, fileContent: string, template: string | undefined): Promise<{ fileMetadata: Metadata; fileContent: string }> {
		if (!template) {
			return { fileMetadata, fileContent };
		}

		const templateMetadata = this.getMetaDataFromFileContent(template);
		fileMetadata = { ...templateMetadata, ...fileMetadata };

		const regExp = new RegExp(this.frontMatterRegExpPattern);
		const attachFileContent = template.replace(regExp, '');
		fileContent += attachFileContent;

		return { fileMetadata, fileContent };
	}

	getMetaDataFromFileContent(fileContent: string): Metadata {
		const regExp = new RegExp(this.frontMatterRegExpPattern);
		const frontMatterRegExpResult = regExp.exec(fileContent);
		if (!frontMatterRegExpResult) {
			return {};
		}

		let frontMatter = frontMatterRegExpResult[0];
		if (!frontMatter) {
			return {};
		}

		frontMatter = frontMatter.substring(4);
		frontMatter = frontMatter.substring(0, frontMatter.length - 3);

		let metadata = parseYaml(frontMatter) as Metadata;
		if (!metadata) {
			metadata = {};
		}

		Logger.debug(`MDB | metadata read from file content`, metadata);

		return metadata;
	}

	getMetadataFromFileCache(file: TFile): Metadata {
		const metadata: Metadata | undefined = this.plugin.app.metadataCache.getFileCache(file)?.frontmatter;
		return structuredClone(metadata ?? {});
	}

	private async openNote(file: TFile): Promise<void> {
		// 'tab' gives the note its own tab, false reuses the active one and replaces the note in it
		const leaf = this.plugin.app.workspace.getLeaf(this.plugin.settings.openNoteInNewTab ? 'tab' : false);
		if (!leaf) {
			Logger.warn('MDB | no leaf available, not opening the note');
			return;
		}

		await leaf.openFile(file, { state: { mode: 'source' } });
	}

	/** Returns the note a model would be written to, if one is already there. */
	private getNoteAtPath(folder: TFolder, fileName: string): TFile | undefined {
		const file = this.plugin.app.vault.getAbstractFileByPath(`${folder.path}/${fileName}.md`);
		return file instanceof TFile ? file : undefined;
	}

	private notifyMergeSummary(summary: NoteUpdateSummary): void {
		if (!summary.changed) {
			new Notice('Note is already up to date.');
			return;
		}
		const migrated = summary.removed.length > 0 ? `, ${summary.removed.length} migrated` : '';
		new Notice(`${summary.updated.length + summary.added.length} fields updated, ${summary.preserved.length} kept${migrated}.`);
	}

	async createNote(fileName: string, fileContent: string, options: CreateNoteOptions): Promise<Result<TFile, MDBError>> {
		const folder = options.folder ?? this.plugin.app.vault.getAbstractFileByPath('/');

		if (!folder || !(folder instanceof TFolder)) {
			return err({ kind: MDBErrorKind.Validation, message: 'MDB | invalid folder', userMessage: 'MDB | invalid folder' });
		}

		fileName = replaceIllegalFileNameCharactersInString(fileName);
		const filePath = `${folder.path}/${fileName}.md`;

		const file = this.plugin.app.vault.getAbstractFileByPath(filePath);
		if (file) {
			// createMediaDbNoteFromModel already asks, and can offer an in place update on top of
			// overwriting, so it flags the answer instead of letting this prompt run a second time
			const action = options.overwriteConfirmed
				? 'overwrite'
				: await new Promise<OverwriteAction>(resolve => {
						new ConfirmOverwriteModal(this.plugin.app, fileName, resolve).open();
					});

			if (action !== 'overwrite') {
				return err({ kind: MDBErrorKind.Cancelled, message: 'MDB | file creation cancelled by user', userMessage: 'MDB | file creation cancelled by user' });
			}

			await this.plugin.app.fileManager.trashFile(file);
		}

		const targetFile = await this.plugin.app.vault.create(filePath, fileContent);
		Logger.debug(`MDB | created new file at ${filePath}`);

		if (options.openNote) {
			await this.openNote(targetFile);
		}

		return ok(targetFile);
	}

	private hasRemoteImage(mediaTypeModel: MediaTypeModel): mediaTypeModel is MediaTypeModel & { image: string } {
		return typeof mediaTypeModel.image === 'string' && mediaTypeModel.image.startsWith('http');
	}

	/** Where the image behind `imageUrl` is stored in the vault when image download is enabled. */
	private getLocalImagePath(mediaTypeModel: MediaTypeModel, imageUrl: string): string {
		const imageExt = imageUrl.split('.').pop()?.split(/#|\?/)[0] ?? 'jpg';
		const imageFileName = `${replaceIllegalFileNameCharactersInString(`${mediaTypeModel.type}_${mediaTypeModel.title} (${mediaTypeModel.year})`)}.${imageExt}`;
		return normalizePath(`${this.plugin.settings.imageFolder}/${imageFileName}`);
	}

	private async downloadImageForMediaModel(mediaTypeModel: MediaTypeModel): Promise<Result<void, MDBError>> {
		if (this.hasRemoteImage(mediaTypeModel)) {
			const imageUrl = mediaTypeModel.image;
			const imageResult = await this.attempt(
				async () => {
					const imagePath = this.getLocalImagePath(mediaTypeModel, imageUrl);

					if (!this.plugin.app.vault.getAbstractFileByPath(this.plugin.settings.imageFolder)) {
						await this.plugin.app.vault.createFolder(this.plugin.settings.imageFolder);
					}

					if (!this.plugin.app.vault.getAbstractFileByPath(imagePath)) {
						const response = await requestUrlWithRetry({ url: imageUrl, method: 'GET' });
						await this.plugin.app.vault.createBinary(imagePath, response.arrayBuffer);
					}

					mediaTypeModel.image = `[[${imagePath}]]`;
				},
				{
					kind: MDBErrorKind.Network,
					message: 'MDB | Failed to download image',
					userMessage: 'Failed to download image',
				},
			);

			if (!imageResult.ok) {
				Logger.warn('MDB | Failed to download image:', imageResult.error);
				return imageResult;
			}
		}

		return ok(undefined);
	}

	private async attempt<T>(operation: () => Promise<T> | T, fallback: Omit<MDBError, 'cause'>): Promise<Result<T, MDBError>> {
		return await Promise.resolve()
			.then(operation)
			.then(
				value => ok(value),
				cause => err(toMdbError(cause, fallback)),
			);
	}
}
