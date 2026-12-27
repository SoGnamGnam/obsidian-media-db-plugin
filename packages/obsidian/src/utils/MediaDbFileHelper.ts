import { TFile, TFolder } from 'obsidian';
import { Notice, normalizePath, parseYaml, stringifyYaml } from 'obsidian';
import type MediaDbPlugin from 'packages/obsidian/src/main';
import type { OverwriteAction } from 'packages/obsidian/src/modals/ConfirmOverwriteModal';
import { ConfirmOverwriteModal } from 'packages/obsidian/src/modals/ConfirmOverwriteModal';
import type { MediaTypeModel } from 'packages/obsidian/src/models/MediaTypeModel';
import type { PropertyMappingData } from 'packages/obsidian/src/settings/PropertyMapping';
import type { NoteUpdateSummary } from 'packages/obsidian/src/utils/frontmatterMerge';
import type { OwnedProperty } from 'packages/obsidian/src/utils/frontmatterMerge';
import { diffFrontmatter, getOwnedProperties, mergeFrontmatter, restrictToProperties, toNoteUpdateSummary } from 'packages/obsidian/src/utils/frontmatterMerge';
import { Logger } from 'packages/obsidian/src/utils/Logger';
import type { MDBError } from 'packages/obsidian/src/utils/MDBError';
import { MDBErrorKind, toMdbError } from 'packages/obsidian/src/utils/MDBError';
import type { MediaType } from 'packages/obsidian/src/utils/MediaType';
import { mergeTags, TAGS_KEY, withoutPluginTags } from 'packages/obsidian/src/utils/NoteTags';
import { requestUrlWithRetry } from 'packages/obsidian/src/utils/requestWithRetry';
import type { Result } from 'packages/obsidian/src/utils/result';
import { err, ok } from 'packages/obsidian/src/utils/result';
import { extractManagedBlocks, isSyncField, replaceManagedBlock } from 'packages/obsidian/src/utils/SyncProvider';
import type { CreateNoteOptions } from 'packages/obsidian/src/utils/Utils';
import { hasTemplaterPlugin, replaceIllegalFileNameCharactersInString, useTemplaterPluginInFile } from 'packages/obsidian/src/utils/Utils';

export type Metadata = Record<string, unknown>;

export interface MediaTypeModelObj {
	id: string;
	type: MediaType;
	dataSource: string;
}

/** Files checked out by git on Windows have CRLF line endings, which the frontmatter handling does not expect. */
const toLf = (content: string): string => content.replace(/\r\n/g, '\n');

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

	/**
	 * Where a model's note goes: the folder of its media type (or `folder`), the file name from the template, and the note
	 * already at that path if there is one. Lets a caller decide about an existing note before anything asks the user.
	 */
	async resolveNoteTarget(mediaTypeModel: MediaTypeModel, folder?: TFolder): Promise<Result<{ folder: TFolder; fileName: string; path: string; existing?: TFile }, MDBError>> {
		let targetFolder = folder;
		if (!targetFolder) {
			const folderResult = await this.attempt(() => this.plugin.mediaTypeManager.getFolder(mediaTypeModel, this.plugin.app), {
				kind: MDBErrorKind.Vault,
				message: 'Failed to determine note folder',
				userMessage: 'Failed to determine note folder',
			});
			if (!folderResult.ok) {
				return folderResult;
			}
			targetFolder = folderResult.value;
		}

		const fileName = replaceIllegalFileNameCharactersInString(this.plugin.mediaTypeManager.getFileName(mediaTypeModel));
		return ok({ folder: targetFolder, fileName, path: `${targetFolder.path}/${fileName}.md`, existing: this.getNoteAtPath(targetFolder, fileName) });
	}

	/**
	 * Creates the note for a model. If a note already exists at the target path the user is asked, unless
	 * `overwriteConfirmed` is set; a non-interactive caller checks {@link resolveNoteTarget} first.
	 */
	async createMediaDbNoteFromModel(mediaTypeModel: MediaTypeModel, options: CreateNoteOptions): Promise<Result<TFile, MDBError>> {
		Logger.debug('MDB | creating new note');

		// resolved before the note is built, so an existing note can be refreshed in place
		// instead of being regenerated and replaced
		const targetResult = await this.resolveNoteTarget(mediaTypeModel, options.folder);
		if (!targetResult.ok) {
			return targetResult;
		}
		const { fileName, existing: existingFile } = targetResult.value;
		options.folder = targetResult.value.folder;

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

				return ok(existingFile);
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

		return ok(targetFileResult.value);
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
			const result = await this.createMediaDbNoteFromModel(newMediaTypeModel, {
				attachTemplate: true,
				keepTagsOf: activeFile,
				folder: activeFile.parent ?? undefined,
				openNote: true,
			});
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
	 * With `onlyProperties` (model property names) only those fields are refreshed and every other key is left as it is.
	 */
	async updateNoteMerging(
		file: TFile,
		mediaTypeModel: MediaTypeModel,
		options: { dryRun?: boolean; onlyProperties?: string[] } = {},
	): Promise<Result<NoteUpdateSummary, MDBError>> {
		mediaTypeModel.lastUpdate = new Date().toISOString();

		const allOwnedProperties = getOwnedProperties(this.getPropertyMappings(mediaTypeModel.getMediaType()));
		const lastUpdateKey = this.getLastUpdateKey(mediaTypeModel.getMediaType());
		const userDataKeys = Object.keys(mediaTypeModel.userData);
		const { onlyProperties } = options;
		const scope = (incoming: Metadata): { ownedProperties: OwnedProperty[]; incoming: Metadata } =>
			onlyProperties ? restrictToProperties(allOwnedProperties, incoming, onlyProperties) : { ownedProperties: allOwnedProperties, incoming };

		// planned against the link a real run would write, so a remote url never counts as a change on its own
		const metadata = mediaTypeModel.toMetaDataObject();
		if (this.plugin.settings.imageDownload && this.hasRemoteImage(mediaTypeModel)) {
			metadata.image = `[[${this.getLocalImagePath(mediaTypeModel, mediaTypeModel.image)}]]`;
		}
		const plannedScope = scope(this.plugin.modelPropertyMapper.convertObject(metadata));
		const planned = mergeFrontmatter(this.getMetadataFromFileCache(file), plannedScope.incoming, plannedScope.ownedProperties, userDataKeys);
		const plannedSummary = toNoteUpdateSummary(planned, lastUpdateKey);

		if (options.dryRun) {
			return ok(plannedSummary);
		}

		// a field selection without the image never writes it, so there is nothing to download
		if (this.plugin.settings.imageDownload && (!onlyProperties || onlyProperties.includes('image'))) {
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

		const { incoming, ownedProperties } = scope(this.plugin.modelPropertyMapper.convertObject(mediaTypeModel.toMetaDataObject()));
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
	 * Regenerates a note from the api entry and the current template, in place: the file keeps its path, so links to it keep
	 * working, but its body and every frontmatter key not owned by the model are replaced. Only the `userData` fields
	 * (`watched`, `personalRating`, …) and the user's own tags are carried over from the note.
	 *
	 * Like {@link updateNoteMerging} an up to date note is not written, and `dryRun` only describes the change. The body
	 * shows up in the summary as a `note body` change with its line count before and after.
	 */
	async recreateNoteInPlace(file: TFile, apiModel: MediaTypeModel, options: { dryRun?: boolean } = {}): Promise<Result<NoteUpdateSummary, MDBError>> {
		const mediaType = apiModel.getMediaType();
		// the model built from the note carries its userData; the api fields then replace everything else
		const noteData = this.plugin.modelPropertyMapper.convertObjectBack(this.getMetadataFromFileCache(file));
		const model = this.plugin.mediaTypeManager.createMediaTypeModelFromMediaType(noteData, mediaType);
		// fields the api has no answer for (undefined) keep the value of the note
		Object.assign(model, Object.fromEntries(Object.entries(apiModel.getWithOutUserData()).filter(([, value]) => value !== undefined)));
		model.lastUpdate = new Date().toISOString();

		if (this.plugin.settings.imageDownload) {
			if (options.dryRun) {
				if (this.hasRemoteImage(model)) {
					model.image = `[[${this.getLocalImagePath(model, model.image)}]]`;
				}
			} else {
				const imageResult = await this.downloadImageForMediaModel(model);
				if (!imageResult.ok) {
					return imageResult;
				}
			}
		}

		const contentResult = await this.attempt(
			async () => ({
				next: await this.generateMediaDbNoteContents(model, { attachTemplate: true, keepTagsOf: file }),
				current: toLf(await this.plugin.app.vault.read(file)),
			}),
			{ kind: MDBErrorKind.Vault, message: `MDB | failed to regenerate ${file.path}`, userMessage: 'Failed to regenerate the note.' },
		);
		if (!contentResult.ok) {
			return contentResult;
		}
		let { next } = contentResult.value;
		const { current } = contentResult.value;

		// account sync fields (bgg_*) belong to their sync, not to the template: carried over like the userData fields
		const currentMetadata = this.getMetaDataFromFileContent(current);
		const syncFields = Object.fromEntries(Object.entries(currentMetadata).filter(([key]) => isSyncField(key)));
		if (Object.keys(syncFields).length > 0) {
			next = `---\n${stringifyYaml({ ...this.getMetaDataFromFileContent(next), ...syncFields })}---\n${this.stripFrontmatter(next).replace(/^\n/, '')}`;
		}

		// managed blocks (the BGG plays table) are the sync's too: kept at the end of the regenerated body
		for (const { name, block } of extractManagedBlocks(current)) {
			next = replaceManagedBlock(next, name, block);
		}

		const diff = diffFrontmatter(currentMetadata, this.getMetaDataFromFileContent(next));
		const currentBody = this.stripFrontmatter(current);
		const nextBody = this.stripFrontmatter(next);
		if (currentBody.trim() !== nextBody.trim()) {
			const lines = (body: string): string => {
				const count = body.trim() ? body.trim().split('\n').length : 0;
				return `${count} ${count === 1 ? 'line' : 'lines'}`;
			};
			diff.changes.push({ key: 'note body', kind: 'updated', before: lines(currentBody), after: lines(nextBody) });
			diff.updated.push('note body');
		}
		const summary = toNoteUpdateSummary(diff, this.getLastUpdateKey(mediaType));

		if (options.dryRun || !summary.changed) {
			return ok(summary);
		}

		const writeResult = await this.attempt(() => this.plugin.app.vault.modify(file, next), {
			kind: MDBErrorKind.Vault,
			message: `MDB | failed to write ${file.path}`,
			userMessage: 'Failed to write the note.',
		});
		if (!writeResult.ok) {
			return writeResult;
		}

		if (this.plugin.settings.enableTemplaterIntegration) {
			const templaterResult = await this.attempt(() => useTemplaterPluginInFile(this.plugin.app, file), {
				kind: MDBErrorKind.Unexpected,
				message: 'Failed to apply templater to the note',
				userMessage: 'Failed to apply templater to the note',
			});
			if (!templaterResult.ok) {
				return templaterResult;
			}
		}

		return ok(summary);
	}

	private getPropertyMappings(mediaType: MediaType): PropertyMappingData[] {
		return this.plugin.settings.propertyMappingModels.find(model => model.type === mediaType)?.properties ?? [];
	}

	/** The frontmatter key the `lastUpdate` stamp is written to. It is locked against remapping, the lookup only guards against that changing. */
	private getLastUpdateKey(mediaType: MediaType): string {
		return getOwnedProperties(this.getPropertyMappings(mediaType)).find(owned => owned.property === 'lastUpdate')?.targetKey ?? 'lastUpdate';
	}

	private stripFrontmatter(content: string): string {
		return content.replace(new RegExp(this.frontMatterRegExpPattern), '');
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
		if (options.keepTagsOf) {
			this.addOwnTags(fileMetadata, this.getMetadataFromFileCache(options.keepTagsOf));
		}

		if (this.plugin.settings.enableTemplaterIntegration && hasTemplaterPlugin(this.plugin.app)) {
			fileContent = `---\n<%* const media = ${JSON.stringify(mediaTypeModel)} %>\n${stringifyYaml(fileMetadata)}---\n${fileContent}`;
		} else {
			fileContent = `---\n${stringifyYaml(fileMetadata)}---\n${fileContent}`;
		}

		return fileContent;
	}

	/** Adds the user's own tags of an existing note to the frontmatter generated for it. */
	private addOwnTags(fileMetadata: Metadata, noteMetadata: Metadata): void {
		const current = fileMetadata[TAGS_KEY];
		const kept = current === undefined ? withoutPluginTags(noteMetadata[TAGS_KEY]) : mergeTags(noteMetadata[TAGS_KEY], current);
		if (kept !== undefined) {
			fileMetadata[TAGS_KEY] = kept;
		}
	}

	async attachFile(fileMetadata: Metadata, fileContent: string, fileToAttach?: TFile): Promise<{ fileMetadata: Metadata; fileContent: string }> {
		if (!fileToAttach) {
			return { fileMetadata, fileContent };
		}

		const attachFileMetadata = this.getMetadataFromFileCache(fileToAttach);
		const generated = fileMetadata;
		fileMetadata = { ...attachFileMetadata, ...generated };
		if (TAGS_KEY in generated) {
			fileMetadata[TAGS_KEY] = mergeTags(attachFileMetadata[TAGS_KEY], generated[TAGS_KEY]);
		}

		let attachFileContent = toLf(await this.plugin.app.vault.read(fileToAttach));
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

		template = toLf(template);
		const templateMetadata = this.getMetaDataFromFileContent(template);
		const generated = fileMetadata;
		fileMetadata = { ...templateMetadata, ...generated };
		if (TAGS_KEY in generated) {
			fileMetadata[TAGS_KEY] = mergeTags(templateMetadata[TAGS_KEY], generated[TAGS_KEY]);
		}

		const regExp = new RegExp(this.frontMatterRegExpPattern);
		const attachFileContent = template.replace(regExp, '');
		fileContent += attachFileContent;

		return { fileMetadata, fileContent };
	}

	getMetaDataFromFileContent(fileContent: string): Metadata {
		const regExp = new RegExp(this.frontMatterRegExpPattern);
		const frontMatterRegExpResult = regExp.exec(toLf(fileContent));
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
