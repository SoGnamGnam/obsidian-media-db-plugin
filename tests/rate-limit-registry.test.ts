import { expect, test } from 'bun:test';
import type { RateLimitProfile } from 'packages/obsidian/src/utils/RateLimitRegistry';
import { isValidRateLimit, RATE_LIMIT_PROFILES, RateLimitRegistry } from 'packages/obsidian/src/utils/RateLimitRegistry';

const profiles: RateLimitProfile[] = [
	{ id: 'tmdb', name: 'TMDB', hosts: ['api.themoviedb.org'], requestsPerSecond: 20, burst: 20, note: '' },
	{ id: 'bgg', name: 'BGG', hosts: ['boardgamegeek.com'], requestsPerSecond: 0.5, burst: 2, note: '' },
];

test('RateLimitRegistry hands out one limiter per service, shared by every url on its hosts', () => {
	const registry = new RateLimitRegistry(profiles);

	const movie = registry.forUrl('https://api.themoviedb.org/3/movie/550');
	const series = registry.forUrl('https://api.themoviedb.org/3/tv/1399?language=en');
	expect(movie).toBeDefined();
	expect(series).toBe(movie);
	expect(registry.forUrl('https://boardgamegeek.com/xmlapi2/thing?id=13')).not.toBe(movie);
});

test('RateLimitRegistry leaves unknown hosts and unparsable urls unlimited', () => {
	const registry = new RateLimitRegistry(profiles);

	expect(registry.forUrl('https://image.tmdb.org/t/p/w500/poster.jpg')).toBeUndefined();
	// exact host match: a subdomain is a different service
	expect(registry.forUrl('https://cf.geekdo-images.boardgamegeek.com/pic.jpg')).toBeUndefined();
	expect(registry.forUrl('not a url')).toBeUndefined();
});

test('RateLimitRegistry applies valid overrides field by field and ignores invalid ones', () => {
	const registry = new RateLimitRegistry(profiles);

	registry.configure({ bgg: { requestsPerSecond: 0.25 }, tmdb: { requestsPerSecond: 0, burst: 1.5 } });

	expect(registry.resolve('bgg')).toEqual({ requestsPerSecond: 0.25, burst: 2 });
	expect(registry.resolve('tmdb')).toEqual({ requestsPerSecond: 20, burst: 20 });
	expect(registry.resolve('unknown')).toBeUndefined();
});

test('RateLimitRegistry restarts only the limiters whose settings changed', () => {
	const registry = new RateLimitRegistry(profiles);
	const tmdb = registry.forUrl('https://api.themoviedb.org/3/movie/550');
	const bgg = registry.forUrl('https://boardgamegeek.com/xmlapi2/thing?id=13');

	registry.configure({ bgg: { burst: 1 } });

	expect(registry.forUrl('https://api.themoviedb.org/3/movie/550')).toBe(tmdb);
	expect(registry.forUrl('https://boardgamegeek.com/xmlapi2/thing?id=13')).not.toBe(bgg);
});

test('isValidRateLimit accepts positive rates and whole bursts of at least 1', () => {
	expect(isValidRateLimit({ requestsPerSecond: 0.5, burst: 1 })).toBe(true);
	expect(isValidRateLimit({})).toBe(true);
	expect(isValidRateLimit({ requestsPerSecond: 0 })).toBe(false);
	expect(isValidRateLimit({ requestsPerSecond: Number.NaN })).toBe(false);
	expect(isValidRateLimit({ burst: 0 })).toBe(false);
	expect(isValidRateLimit({ burst: 2.5 })).toBe(false);
});

test('the default profiles are valid and never claim the same host twice', () => {
	const hosts = RATE_LIMIT_PROFILES.flatMap(profile => profile.hosts);
	expect(new Set(hosts).size).toBe(hosts.length);
	expect(new Set(RATE_LIMIT_PROFILES.map(profile => profile.id)).size).toBe(RATE_LIMIT_PROFILES.length);
	for (const profile of RATE_LIMIT_PROFILES) {
		expect(isValidRateLimit(profile)).toBe(true);
	}
});
