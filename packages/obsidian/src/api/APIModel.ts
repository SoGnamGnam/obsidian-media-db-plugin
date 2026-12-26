import type MediaDbPlugin from 'packages/obsidian/src/main';
import type { MediaTypeModel } from 'packages/obsidian/src/models/MediaTypeModel';
import type { SeasonModel } from 'packages/obsidian/src/models/SeasonModel';
import type { MDBError } from 'packages/obsidian/src/utils/MDBError';
import type { MediaType } from 'packages/obsidian/src/utils/MediaType';
import type { Result } from 'packages/obsidian/src/utils/result';

export interface SeasonListAPIModel extends APIModel {
	getSeasonsForSeries(seriesId: string): Promise<Result<SeasonModel[], MDBError>>;
}

export function isSeasonListAPIModel(api: APIModel | undefined): api is SeasonListAPIModel {
	return typeof api?.getSeasonsForSeries === 'function';
}

/** An api that can look up several entries in one request; bulk operations use it to save requests. */
export interface BatchLookupAPIModel extends APIModel {
	readonly maxIdsPerRequest: number;
	/** Entries the api does not know are missing from the map; an error means the whole request failed. */
	getByIds(ids: string[]): Promise<Result<Map<string, MediaTypeModel>, MDBError>>;
}

export function isBatchLookupAPIModel(api: APIModel | undefined): api is BatchLookupAPIModel {
	const candidate = api as Partial<BatchLookupAPIModel> | undefined;
	return typeof candidate?.getByIds === 'function' && typeof candidate.maxIdsPerRequest === 'number' && candidate.maxIdsPerRequest > 1;
}

export abstract class APIModel {
	apiName!: string;
	apiUrl!: string;
	apiDescription!: string;
	types!: MediaType[];
	plugin!: MediaDbPlugin;

	/**
	 * This function should query the api and return a list of matches. The matches should be capped at 20.
	 *
	 * @param title the title to query for
	 */
	abstract searchByTitle(title: string): Promise<Result<MediaTypeModel[], MDBError>>;

	abstract getById(id: string): Promise<Result<MediaTypeModel, MDBError>>;

	abstract getDisabledMediaTypes(): MediaType[];

	getSeasonsForSeries?(seriesId: string): Promise<Result<SeasonModel[], MDBError>>;

	getSeasonApiNameForSeries(_series: MediaTypeModel): string | undefined {
		return undefined;
	}

	/**
	 * Whether the user has this API turned on. Disabled APIs are hidden from all searches,
	 * but can still be used to update notes that were created from them.
	 */
	isEnabled(): boolean {
		const disabledApis = this.plugin?.settings?.disabledApis ?? [];
		return !disabledApis.includes(this.apiName);
	}

	hasType(type: MediaType): boolean {
		const disabledMediaTypes = this.getDisabledMediaTypes();
		return this.isEnabled() && this.types.includes(type) && !disabledMediaTypes.includes(type);
	}

	hasTypeOverlap(types: MediaType[]): boolean {
		return types.some(type => this.hasType(type));
	}
}
