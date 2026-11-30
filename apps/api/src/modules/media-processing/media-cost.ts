/**
 * Two units for the cost of one processed audio or image.
 *
 * - The daily media budget (`media:cost:*`, `MediaThrottleService`) counts
 *   whole cents and reserves before the call, so each file settles rounded UP:
 *   a cap must never under-count.
 * - Reporting (`media:stats:*:cost_micro_usd`) keeps what the file really cost.
 *   An image costs between $0.0002 and $0.0011; in whole cents that is $0.01,
 *   nine to fifty-five times more.
 */

/** Whole cents, rounded up, never negative: the budget's unit. */
export function wholeCentsUsd(costUsd: number): number {
    if (!Number.isFinite(costUsd) || costUsd <= 0) return 0;
    // 1e-9 absorbs binary noise so an exact cent does not become two.
    return Math.ceil(costUsd * 100 - 1e-9);
}

/** Integer micro-USD (millionths of a dollar), rounded to nearest: the reporting unit. */
export function microUsd(costUsd: number): number {
    if (!Number.isFinite(costUsd) || costUsd <= 0) return 0;
    return Math.round(costUsd * 1_000_000);
}
