import type { CliData, CliFlags, CliHandler } from 'obsidian';
import { Platform } from 'obsidian';
import type MediaDbPlugin from 'packages/obsidian/src/main';
import { Logger } from 'packages/obsidian/src/utils/Logger';
import type { MDBError } from 'packages/obsidian/src/utils/MDBError';
import { MDBErrorKind, toMdbError } from 'packages/obsidian/src/utils/MDBError';
import type { MediaType } from 'packages/obsidian/src/utils/MediaType';
import type { Result } from 'packages/obsidian/src/utils/result';
import { err, ok } from 'packages/obsidian/src/utils/result';
import { markdownTable } from 'packages/obsidian/src/utils/Utils';

export type CliFormat = 'text' | 'json';

/** What a command produced: data for `format=json`, and the same thing as plain text for the default output. */
export interface CliOutput {
	data: unknown;
	text: string;
}

export type CliCommand = (params: CliData) => Promise<Result<CliOutput, MDBError>> | Result<CliOutput, MDBError>;

const FORMAT_FLAG: CliFlags = {
	format: { value: '<text|json>', description: 'Output format, text by default. json prints { ok, data } or { ok, error }.' },
};

export function parseFormat(params: CliData): Result<CliFormat, MDBError> {
	const format = params.format ?? 'text';
	if (format === 'text' || format === 'json') {
		return ok(format);
	}
	return err({ kind: MDBErrorKind.Validation, message: `Unknown format "${format}", use text or json.`, userMessage: `Unknown format "${format}", use text or json.` });
}

/**
 * Turns a command result into the string the CLI prints. Handlers cannot set an exit code, so a failure is only visible
 * in the output: `Error (<kind>): <message>` as text, `{ "ok": false, "error": … }` as json.
 */
export function renderCliResult(format: CliFormat, result: Result<CliOutput, MDBError>): string {
	if (result.ok) {
		return format === 'json' ? JSON.stringify({ ok: true, data: result.value.data }, null, 2) : result.value.text;
	}
	const message = result.error.userMessage ?? result.error.message;
	return format === 'json' ? JSON.stringify({ ok: false, error: { kind: result.error.kind, message } }, null, 2) : `Error (${result.error.kind}): ${message}`;
}

/** Runs a command and never lets it throw: a thrown error becomes an error output like any other failure. */
export function wrapCliCommand(command: CliCommand): CliHandler {
	return async (params: CliData): Promise<string> => {
		// json is the safe fallback for an invalid format: a script asking for a format expects something parseable
		const formatResult = parseFormat(params);
		const format = formatResult.ok ? formatResult.value : 'json';
		if (!formatResult.ok) {
			return renderCliResult(format, formatResult);
		}
		try {
			return renderCliResult(format, await command(params));
		} catch (cause) {
			Logger.warn('MDB | cli command failed', cause);
			return renderCliResult(format, err(toMdbError(cause, { kind: MDBErrorKind.Unexpected, message: 'Unexpected error.', userMessage: 'Unexpected error.' })));
		}
	};
}

export interface ApiInfo {
	name: string;
	enabled: boolean;
	mediaTypes: MediaType[];
	disabledMediaTypes: MediaType[];
}

export function formatApiList(apis: ApiInfo[]): string {
	const rows = apis.map(api => [
		api.name,
		api.enabled ? 'enabled' : 'disabled',
		api.mediaTypes.map(type => (api.disabledMediaTypes.includes(type) ? `${type} (off)` : type)).join(', '),
	]);
	return markdownTable([['api', 'status', 'media types'], ...rows]);
}

/**
 * Registers the plugin's CLI commands (`obsidian <plugin-id>:<action>`). The CLI exists on desktop only and since
 * Obsidian 1.12.2, so on mobile or an older app this registers nothing.
 */
export class CliHelper {
	constructor(readonly plugin: MediaDbPlugin) {}

	register(): void {
		const plugin = this.plugin as MediaDbPlugin & { registerCliHandler?: unknown };
		if (Platform.isMobile || typeof plugin.registerCliHandler !== 'function') {
			Logger.debug('MDB | no cli on this platform, cli commands not registered');
			return;
		}

		const id = this.plugin.manifest.id;
		this.plugin.registerCliHandler(
			`${id}:apis`,
			'List the APIs with their status and media types.',
			FORMAT_FLAG,
			wrapCliCommand(() => ok(this.listApis())),
		);
		this.registerSpike(id);
	}

	listApis(): CliOutput {
		const apis: ApiInfo[] = this.plugin.apiManager.apis.map(api => ({
			name: api.apiName,
			enabled: api.isEnabled(),
			mediaTypes: api.types,
			disabledMediaTypes: api.getDisabledMediaTypes(),
		}));
		return { data: apis, text: formatApiList(apis) };
	}

	/**
	 * CLI-1 spike, to be removed once the findings are in the backlog: each case shows how the CLI copes with one kind of
	 * handler behaviour. `throw` and `reject` deliberately bypass {@link wrapCliCommand}.
	 */
	private registerSpike(id: string): void {
		const flags: CliFlags = {
			case: { value: '<throw|reject|slow|large|error>', description: 'Behaviour to test.', required: true },
			seconds: { value: '<n>', description: 'For slow: delay before answering, default 30.' },
			lines: { value: '<n>', description: 'For large: lines to print, default 100000.' },
		};
		this.plugin.registerCliHandler(`${id}:spike`, 'Temporary: test how the CLI handles errors, slow and large output.', flags, async params => {
			switch (params.case) {
				case 'throw':
					throw new Error('spike: handler threw');
				case 'reject':
					return await Promise.reject(new Error('spike: handler rejected'));
				case 'slow': {
					const seconds = Number(params.seconds ?? 30);
					await new Promise(resolve => window.setTimeout(resolve, seconds * 1000));
					return `spike: answered after ${seconds} s`;
				}
				case 'large': {
					const lines = Number(params.lines ?? 100000);
					return Array.from({ length: lines }, (_, i) => `line ${i + 1}`).join('\n');
				}
				case 'error':
					return renderCliResult(
						params.format === 'json' ? 'json' : 'text',
						err({ kind: MDBErrorKind.Api, message: 'spike: error output', userMessage: 'spike: error output' }),
					);
				default:
					return `spike: unknown case "${params.case}"`;
			}
		});
	}
}
