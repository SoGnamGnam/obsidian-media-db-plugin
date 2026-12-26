import { RateLimiter } from 'packages/obsidian/src/utils/RateLimiter';

export interface RateLimitSettings {
	/** Steady state throughput. */
	requestsPerSecond: number;
	/** Requests that may go out back to back after an idle period. */
	burst: number;
}

export interface RateLimitProfile extends RateLimitSettings {
	id: string;
	name: string;
	/** Exact hosts the profile covers. Apis that share a host (the three TMDB apis, MAL anime and manga) share one limit. */
	hosts: string[];
	/** Where the default comes from, shown in the settings. */
	note: string;
}

/** User overrides by profile id. A missing entry or field falls back to the profile default. */
export type RateLimitOverrides = Record<string, Partial<RateLimitSettings> | undefined>;

/**
 * Defaults per service. They are deliberately below the published limits, so a bulk update never trips them.
 * Hosts without a profile (image CDNs, cover art) are not limited.
 */
export const RATE_LIMIT_PROFILES: RateLimitProfile[] = [
	{ id: 'bgg', name: 'BoardGameGeek', hosts: ['boardgamegeek.com'], requestsPerSecond: 0.5, burst: 2, note: 'BGG asks for about one request every 2 seconds.' },
	{
		id: 'comicvine',
		name: 'Comic Vine',
		hosts: ['comicvine.gamespot.com'],
		requestsPerSecond: 1,
		burst: 2,
		note: '200 requests per hour per resource, fast bursts get blocked.',
	},
	{ id: 'googlebooks', name: 'Google Books', hosts: ['www.googleapis.com'], requestsPerSecond: 5, burst: 5, note: 'Daily quota per key, no published rate.' },
	{ id: 'igdb', name: 'IGDB', hosts: ['api.igdb.com'], requestsPerSecond: 4, burst: 4, note: '4 requests per second.' },
	{ id: 'jikan', name: 'MyAnimeList (Jikan)', hosts: ['api.jikan.moe'], requestsPerSecond: 1, burst: 3, note: '3 requests per second, 60 per minute.' },
	{ id: 'musicbrainz', name: 'MusicBrainz', hosts: ['musicbrainz.org'], requestsPerSecond: 1, burst: 1, note: '1 request per second, enforced.' },
	{ id: 'omdb', name: 'OMDb', hosts: ['www.omdbapi.com'], requestsPerSecond: 5, burst: 5, note: 'Daily quota per key (1000 on the free plan), no published rate.' },
	{
		id: 'openlibrary',
		name: 'Open Library',
		hosts: ['openlibrary.org'],
		requestsPerSecond: 1,
		burst: 2,
		note: 'About 1 request per second for clients that do not identify themselves.',
	},
	{ id: 'rawg', name: 'RAWG', hosts: ['api.rawg.io'], requestsPerSecond: 5, burst: 5, note: 'Monthly quota per key, no published rate.' },
	{ id: 'tmdb', name: 'TMDB', hosts: ['api.themoviedb.org'], requestsPerSecond: 20, burst: 20, note: 'Around 40 requests per second.' },
	{ id: 'vndb', name: 'VNDB', hosts: ['api.vndb.org'], requestsPerSecond: 0.6, burst: 5, note: '200 requests per 5 minutes.' },
];

/** Rejects values the token bucket cannot work with; the caller falls back to the default. */
export function isValidRateLimit(settings: Partial<RateLimitSettings>): boolean {
	const { requestsPerSecond, burst } = settings;
	return (requestsPerSecond === undefined || (Number.isFinite(requestsPerSecond) && requestsPerSecond > 0)) && (burst === undefined || (Number.isInteger(burst) && burst >= 1));
}

/**
 * One {@link RateLimiter} per service, picked by the request host. `requestUrlWithRetry` asks it for every request,
 * so every api is limited without each one wiring its own limiter, and the limit holds across searches, note updates and batches.
 */
export class RateLimitRegistry {
	private readonly profiles: RateLimitProfile[];
	private readonly byHost = new Map<string, RateLimitProfile>();
	private readonly limiters = new Map<string, { limiter: RateLimiter; settings: RateLimitSettings }>();
	private overrides: RateLimitOverrides = {};

	constructor(profiles: RateLimitProfile[] = RATE_LIMIT_PROFILES) {
		this.profiles = profiles;
		for (const profile of profiles) {
			for (const host of profile.hosts) {
				this.byHost.set(host, profile);
			}
		}
	}

	/** Applies the user's overrides. Limiters whose settings changed start over; the others keep their state. */
	configure(overrides: RateLimitOverrides): void {
		this.overrides = overrides;
		for (const [id, entry] of this.limiters) {
			const settings = this.resolve(id);
			if (settings && (settings.requestsPerSecond !== entry.settings.requestsPerSecond || settings.burst !== entry.settings.burst)) {
				this.limiters.delete(id);
			}
		}
	}

	/** The settings in effect for a profile: the override where valid, else the default. */
	resolve(id: string): RateLimitSettings | undefined {
		const profile = this.profiles.find(p => p.id === id);
		if (!profile) {
			return undefined;
		}
		const override = this.overrides[id] ?? {};
		const valid = isValidRateLimit(override) ? override : {};
		return { requestsPerSecond: valid.requestsPerSecond ?? profile.requestsPerSecond, burst: valid.burst ?? profile.burst };
	}

	/** The limiter for the host of `url`, or undefined when the host has no profile. */
	forUrl(url: string): RateLimiter | undefined {
		let host: string;
		try {
			host = new URL(url).host;
		} catch {
			return undefined;
		}
		const profile = this.byHost.get(host);
		if (!profile) {
			return undefined;
		}

		const existing = this.limiters.get(profile.id);
		if (existing) {
			return existing.limiter;
		}
		const settings = this.resolve(profile.id) ?? profile;
		const limiter = new RateLimiter({ capacity: settings.burst, refillPerSecond: settings.requestsPerSecond });
		this.limiters.set(profile.id, { limiter, settings });
		return limiter;
	}
}

/** Shared by every request the plugin sends. Configured from the settings on load and on every save. */
export const rateLimits = new RateLimitRegistry();
