export interface ApiError { error: "rate_limited"; message: string }

/** In-process token buckets per key (one server process). */
export class TokenBuckets {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  constructor(private readonly o: { capacity: number; refillPerSec: number; now?: () => number; maxKeys?: number }) {}

  take(key: string): boolean {
    const now = (this.o.now ?? Date.now)();
    const b = this.buckets.get(key) ?? { tokens: this.o.capacity, at: now };
    b.tokens = Math.min(this.o.capacity, b.tokens + ((now - b.at) / 1000) * this.o.refillPerSec);
    b.at = now;
    const ok = b.tokens >= 1;
    if (ok) b.tokens -= 1;
    this.buckets.set(key, b);
    if (this.buckets.size > (this.o.maxKeys ?? 10_000)) {
      for (const [k, v] of this.buckets) if (v.tokens + ((now - v.at) / 1000) * this.o.refillPerSec >= this.o.capacity) this.buckets.delete(k);
    }
    return ok;
  }
}

/** Concurrent holders per key and in total; acquire returns a release function, or null when full. */
export class ConcurrencyCap {
  private readonly perKey = new Map<string, number>();
  private total = 0;
  constructor(private readonly o: { perKey: number; total: number }) {}

  acquire(key: string): (() => void) | null {
    const n = this.perKey.get(key) ?? 0;
    if (n >= this.o.perKey || this.total >= this.o.total) return null;
    this.perKey.set(key, n + 1);
    this.total++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.total--;
      const m = (this.perKey.get(key) ?? 1) - 1;
      if (m <= 0) this.perKey.delete(key); else this.perKey.set(key, m);
    };
  }
}

export const RATE_LIMITED: ApiError = { error: "rate_limited", message: "Too many requests. Wait a moment and try again." };
