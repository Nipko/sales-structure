/**
 * Pure helpers for the LLM catalogue panel (ADR-0030 phase 3).
 *
 * The API stores prices in USD per 1k tokens; providers publish them per
 * million, so the panel shows and edits per million and converts here. The
 * shapes mirror `apps/api/src/modules/ai/router/llm-catalog.ts`; the API
 * validates every draft, so nothing here is a second source of truth.
 */

export const CATALOG_TASKS = ["conversation", "tool_calling", "classify"] as const;
export const CATALOG_ROLES = ["aux_reasoning", "aux_cheap", "judge_rehearsal", "judge_quality", "vision", "vision_budget"] as const;
/** Roles whose models describe images: each needs a per-image cost. */
export const VISION_ROLES = ["vision", "vision_budget"] as const;
export const MEDIA_KINDS = ["transcription", "embedding"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];
export const CATALOG_TIERS = ["tier_1_premium", "tier_2_standard", "tier_3_efficient", "tier_4_budget"] as const;
/** Providers with an adapter in the API. A new one still needs code. */
export const CATALOG_PROVIDERS = ["openai", "anthropic", "google", "xai", "deepseek"] as const;

export type CatalogTask = (typeof CATALOG_TASKS)[number];
export type CatalogRole = (typeof CATALOG_ROLES)[number];
export type CatalogListKind = "chains" | "roles";

export interface CatalogModel {
    id: string;
    provider: string;
    tier: string;
    costPer1kTokens: number;
    costInPer1k: number;
    costOutPer1k: number;
    costCachedInPer1k?: number;
    costCacheWritePer1k?: number;
    maxContextTokens: number;
    supportsTools: boolean;
    priceSourceUrl?: string;
    priceCheckedAt?: string;
    retired?: boolean;
}

/** Audio transcription and embedding models: priced per minute and per token, outside the chat models. */
export interface CatalogMediaModel {
    id: string;
    provider: string;
    costPerMinuteUsd?: number;
    costPer1kTokens?: number;
    dimensions?: number;
    priceSourceUrl?: string;
    priceCheckedAt?: string;
}

export interface CatalogMedia {
    transcription: CatalogMediaModel[];
    embedding: CatalogMediaModel[];
    /** USD per described image, by model id. */
    imageCostUsd: Record<string, number>;
}

export interface CatalogContent {
    models: CatalogModel[];
    chains: Record<string, string[]>;
    roles: Record<string, string[]>;
    media: CatalogMedia;
}

export interface CatalogValidation {
    checkedAt: string;
    againstVersion: string;
    valid: boolean;
    blocking: string[];
    warnings: string[];
    headChanges: string[];
    unmeasured: boolean;
    probes: Array<{ model: string; provider: string; turn: "ok" | "failed"; tools?: "ok" | "failed"; error?: string }>;
}

export interface CatalogVersionSummary {
    version: number;
    status: "draft" | "active" | "superseded";
    parent_version: number | null;
    reason: string;
    created_at: string;
    published_at: string | null;
    validation: CatalogValidation | null;
}

export interface CatalogMeasurement {
    id: string;
    model_id: string;
    bench: string;
    n: number;
    pass: number;
    pass_rate: string | number;
    cost_per_case_usd: string | number | null;
    catalog_version: number | null;
    measured_at: string;
}

const round = (value: number, digits: number): number => Number(value.toFixed(digits));

/** USD per 1k tokens → USD per million, without binary noise (0.0001 → 0.1). */
export function perMillion(per1k: number | undefined): number | undefined {
    return per1k == null ? undefined : round(per1k * 1000, 6);
}

/** USD per million → USD per 1k tokens. Empty or invalid input is `undefined`. */
export function per1kFromMillion(input: string | number): number | undefined {
    if (typeof input === "string" && !input.trim()) return undefined;
    const n = Number(input);
    return Number.isFinite(n) && n >= 0 ? round(n / 1000, 9) : undefined;
}

/** The display-only blended rate the API keeps next to the real ones: the mean of input and output. */
export function blendedPer1k(costInPer1k: number, costOutPer1k: number): number {
    return round((costInPer1k + costOutPer1k) / 2, 9);
}

/** A copy of `list` with the item at `index` moved by `delta`; unchanged when it would leave the list. */
export function moveItem<T>(list: readonly T[], index: number, delta: number): T[] {
    const target = index + delta;
    const out = [...list];
    if (index < 0 || index >= out.length || target < 0 || target >= out.length) return out;
    [out[index], out[target]] = [out[target], out[index]];
    return out;
}

/** Chains and roles that name `modelId`, as `chains:conversation` / `roles:vision`. */
export function modelUses(content: CatalogContent, modelId: string): string[] {
    const uses: string[] = [];
    for (const kind of ["chains", "roles"] as const) {
        for (const [name, list] of Object.entries(content[kind] ?? {})) {
            if (list.includes(modelId)) uses.push(`${kind}:${name}`);
        }
    }
    return uses;
}

/** Models that can be added to a chain or role: not retired and not already in it. */
export function addableModels(content: CatalogContent, kind: CatalogListKind, name: string): string[] {
    const current = new Set(content[kind]?.[name] ?? []);
    return content.models.filter(m => !m.retired && !current.has(m.id)).map(m => m.id);
}

/** Models named by any vision role, in first-seen order: the ones that need a per-image cost. */
export function visionModels(content: CatalogContent): string[] {
    return [...new Set(VISION_ROLES.flatMap(role => content.roles?.[role] ?? []))];
}

/** A non-negative number from a form field, or `undefined` when empty or invalid. */
export function parseAmount(input: string): number | undefined {
    if (!input.trim()) return undefined;
    const n = Number(input);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** Whole days since the price was checked, or `null` without a valid date. */
export function priceAgeDays(priceCheckedAt: string | undefined, now: Date = new Date()): number | null {
    if (!priceCheckedAt || !/^\d{4}-\d{2}-\d{2}$/.test(priceCheckedAt)) return null;
    const checked = Date.parse(`${priceCheckedAt}T00:00:00Z`);
    if (!Number.isFinite(checked)) return null;
    return Math.max(0, Math.floor((now.getTime() - checked) / 86_400_000));
}

/** A price older than this is shown as due for a re-check. */
export const PRICE_STALE_DAYS = 30;

export function sameContent(a: CatalogContent | null, b: CatalogContent | null): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

/** The newest measurement of each bench for one model. */
export function latestMeasurements(rows: readonly CatalogMeasurement[], modelId: string): Record<string, CatalogMeasurement> {
    const out: Record<string, CatalogMeasurement> = {};
    for (const row of rows) {
        if (row.model_id !== modelId) continue;
        const seen = out[row.bench];
        if (!seen || Date.parse(row.measured_at) > Date.parse(seen.measured_at)) out[row.bench] = row;
    }
    return out;
}

/** A blank model for the «add model» form; the API rejects it until id and prices are filled. */
export function emptyModel(): CatalogModel {
    return {
        id: "", provider: CATALOG_PROVIDERS[0], tier: "tier_2_standard",
        costPer1kTokens: 0, costInPer1k: 0, costOutPer1k: 0,
        maxContextTokens: 128000, supportsTools: true,
    };
}
