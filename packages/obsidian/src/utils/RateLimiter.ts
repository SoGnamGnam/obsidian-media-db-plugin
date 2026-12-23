export interface RateLimiterOptions {
	/** Maximum burst: how many requests may go out back to back after an idle period. */
	capacity: number;
	/** Steady state throughput once the burst is used up. */
	refillPerSecond: number;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
}

/**
 * Token bucket. Callers `await acquire()` before each request; waiters are served strictly in call order,
 * so concurrent workers sharing one limiter cannot starve each other.
 */
export class RateLimiter {
	private readonly capacity: number;
	private readonly refillPerMs: number;
	private readonly now: () => number;
	private readonly sleep: (ms: number) => Promise<void>;

	private tokens: number;
	private lastRefill: number;
	private chain: Promise<void> = Promise.resolve();

	constructor(options: RateLimiterOptions) {
		if (options.capacity < 1 || options.refillPerSecond <= 0) {
			throw new Error('RateLimiter needs capacity >= 1 and refillPerSecond > 0');
		}
		this.capacity = options.capacity;
		this.refillPerMs = options.refillPerSecond / 1000;
		this.now = options.now ?? ((): number => Date.now());
		this.sleep = options.sleep ?? ((ms): Promise<void> => new Promise(resolve => window.setTimeout(resolve, ms)));
		this.tokens = options.capacity;
		this.lastRefill = this.now();
	}

	/** Resolves once a request may be sent. */
	acquire(): Promise<void> {
		const turn = this.chain.then(() => this.take());
		this.chain = turn.catch(() => undefined);
		return turn;
	}

	private async take(): Promise<void> {
		for (;;) {
			this.refill();
			if (this.tokens >= 1) {
				this.tokens -= 1;
				return;
			}
			await this.sleep(Math.ceil((1 - this.tokens) / this.refillPerMs));
		}
	}

	private refill(): void {
		const now = this.now();
		this.tokens = Math.min(this.capacity, this.tokens + (now - this.lastRefill) * this.refillPerMs);
		this.lastRefill = now;
	}
}
