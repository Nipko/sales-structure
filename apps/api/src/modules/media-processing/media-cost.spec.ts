import { microUsd, wholeCentsUsd } from './media-cost';

describe('media cost units', () => {
    it('rounds the budget unit up to a whole cent and never below zero', () => {
        expect(wholeCentsUsd(0.00018)).toBe(1);
        expect(wholeCentsUsd(0.0011)).toBe(1);
        expect(wholeCentsUsd(0.01)).toBe(1);
        expect(wholeCentsUsd(0.0101)).toBe(2);
        // 100 seconds of audio at $0.006/min is exactly one cent, not two.
        expect(wholeCentsUsd((100 / 60) * 0.006)).toBe(1);
        expect(wholeCentsUsd(0)).toBe(0);
        expect(wholeCentsUsd(-1)).toBe(0);
        expect(wholeCentsUsd(Number.NaN)).toBe(0);
    });

    it('keeps the real cost in micro-USD for reporting', () => {
        expect(microUsd(0.00018)).toBe(180);
        expect(microUsd(0.0011)).toBe(1100);
        expect(microUsd((30 / 60) * 0.006)).toBe(3000);
        expect(microUsd(0)).toBe(0);
        expect(microUsd(Number.POSITIVE_INFINITY)).toBe(0);
    });

    it('shows why whole cents overstate an image', () => {
        const image = 0.00018;
        expect(wholeCentsUsd(image) / 100 / image).toBeGreaterThan(50);
        expect(microUsd(image) / 1_000_000).toBeCloseTo(image, 9);
    });
});
