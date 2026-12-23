import { expect, test } from 'bun:test';
import { RateLimiter } from 'packages/obsidian/src/utils/RateLimiter';

function fakeClock(): { now: () => number; sleep: (ms: number) => Promise<void>; sleeps: number[] } {
	let time = 0;
	const sleeps: number[] = [];
	return {
		now: (): number => time,
		sleep: async (ms: number): Promise<void> => {
			sleeps.push(ms);
			time += ms;
		},
		sleeps,
	};
}

test('RateLimiter lets a burst through, then spaces requests by the refill rate', async () => {
	const clock = fakeClock();
	const limiter = new RateLimiter({ capacity: 2, refillPerSecond: 0.5, ...clock });

	await limiter.acquire();
	await limiter.acquire();
	expect(clock.sleeps).toEqual([]);

	await limiter.acquire();
	await limiter.acquire();
	expect(clock.sleeps).toEqual([2000, 2000]);
});

test('RateLimiter refills while idle but never beyond capacity', async () => {
	const clock = fakeClock();
	const limiter = new RateLimiter({ capacity: 2, refillPerSecond: 1, ...clock });

	await limiter.acquire();
	await limiter.acquire();
	await clock.sleep(60_000);
	clock.sleeps.length = 0;

	await limiter.acquire();
	await limiter.acquire();
	expect(clock.sleeps).toEqual([]);
	await limiter.acquire();
	expect(clock.sleeps).toEqual([1000]);
});

test('RateLimiter serves concurrent callers in call order', async () => {
	const clock = fakeClock();
	const limiter = new RateLimiter({ capacity: 1, refillPerSecond: 1, ...clock });
	const order: number[] = [];

	await Promise.all([1, 2, 3].map(n => limiter.acquire().then(() => order.push(n))));

	expect(order).toEqual([1, 2, 3]);
	expect(clock.sleeps).toEqual([1000, 1000]);
});

test('RateLimiter rejects nonsensical settings', () => {
	expect(() => new RateLimiter({ capacity: 0, refillPerSecond: 1 })).toThrow();
	expect(() => new RateLimiter({ capacity: 1, refillPerSecond: 0 })).toThrow();
});
