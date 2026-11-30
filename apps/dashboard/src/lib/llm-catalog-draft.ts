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
/** Providers with their own adapter in the API. OpenAI-compatible ones are declared in the catalogue instead. */
export const CATALOG_PROVIDERS = ["openai", "anthropic", "google", "xai", "deepseek"] as const;

/** A provider declared as data: any service that speaks OpenAI Chat Completions at its own base URL. */
export interface CatalogProvider {
    id: string;
    label: string;
    baseUrl: string;
}

export const CUSTOM_PROVIDER_ID_RE = /^[a-z][a-z0-9-]{1,30}$/;

export function isBuiltInProvider(provider: string): boolean {
    return (CATALOG_PROVIDERS as readonly string[]).includes(provider);
}

/** The settings field that holds a provider's API key, as `GET /settings/api-keys` names it. */
export function apiKeyField(provider: string): string {
    if (provider === "google") return "llm.google_ai_api_key";
    return isBuiltInProvider(provider) ? `llm.${provider}_api_key` : `llm.custom_${provider}_api_key`;
}

export type CatalogTask = (typeof CATALOG_TASKS)[number];
export type CatalogRole = (typeof CATALOG_ROLES)[number];
export type CatalogListKind = "chains" | "roles";

export type ReasoningControl =
    | "none" | "effort_none" | "thinking_disabled" | "thinking_between_tools" | "thinking_level_minimal" | "thinking_budget_zero";
export type MaxTokensParam = "max_tokens" | "max_completion_tokens";

/** How a model must be called: output-cap field, minimum reasoning and whether it accepts temperature. */
export interface ModelParamProfile {
    maxTokensParam?: MaxTokensParam;
    reasoning: ReasoningControl;
    sampling: boolean;
}

/**
 * What each provider's adapter can send. Mirrors `PROVIDER_PARAM_OPTIONS` in the API
 * (`model-request-params.ts`), which rejects anything outside it.
 */
export const PROVIDER_PARAM_OPTIONS: Record<string, { reasoning: ReasoningControl[]; maxTokensParam: MaxTokensParam[]; samplingFixed: boolean }> = {
    openai: { reasoning: ["none", "effort_none"], maxTokensParam: ["max_tokens", "max_completion_tokens"], samplingFixed: true },
    xai: { reasoning: ["none", "effort_none"], maxTokensParam: ["max_tokens"], samplingFixed: true },
    deepseek: { reasoning: ["none", "thinking_disabled"], maxTokensParam: ["max_tokens"], samplingFixed: true },
    anthropic: { reasoning: ["none", "thinking_disabled", "thinking_between_tools"], maxTokensParam: [], samplingFixed: false },
    google: { reasoning: ["thinking_level_minimal", "thinking_budget_zero"], maxTokensParam: [], samplingFixed: true },
    openai_compatible: { reasoning: ["none", "effort_none", "thinking_disabled"], maxTokensParam: ["max_tokens", "max_completion_tokens"], samplingFixed: true },
};

/** The options of a provider: its own when it has an adapter, the OpenAI-compatible set for a declared one. */
export function paramOptionsFor(provider: string) {
    return isBuiltInProvider(provider) ? PROVIDER_PARAM_OPTIONS[provider] : PROVIDER_PARAM_OPTIONS.openai_compatible;
}

/** A valid starting profile for that provider, used when «custom» is switched on. */
export function defaultParamProfile(provider: string): ModelParamProfile {
    const options = paramOptionsFor(provider);
    const profile: ModelParamProfile = { reasoning: options.reasoning[0], sampling: true };
    if (options.maxTokensParam.length) profile.maxTokensParam = options.maxTokensParam[0];
    return profile;
}

/** `profile` made valid for `provider`: a provider change must not leave options its adapter cannot send. */
export function fitParamProfile(provider: string, profile: ModelParamProfile): ModelParamProfile {
    const options = paramOptionsFor(provider);
    const fitted: ModelParamProfile = {
        reasoning: options.reasoning.includes(profile.reasoning) ? profile.reasoning : options.reasoning[0],
        sampling: options.samplingFixed ? true : profile.sampling,
    };
    if (options.maxTokensParam.length) {
        fitted.maxTokensParam = profile.maxTokensParam && options.maxTokensParam.includes(profile.maxTokensParam) ? profile.maxTokensParam : options.maxTokensParam[0];
    }
    return fitted;
}

export const TRANSCRIPTION_RESPONSE_FORMATS = ["verbose_json", "json"] as const;
export const TRANSCRIPTION_LANGUAGE_PARAMS = ["language", "languages", "none"] as const;

/** How an audio model must be called. Without it the API uses the verified `whisper-1` request. */
export interface TranscriptionParamProfile {
    responseFormat: (typeof TRANSCRIPTION_RESPONSE_FORMATS)[number];
    languageParam: (typeof TRANSCRIPTION_LANGUAGE_PARAMS)[number];
}

/**
 * Time-of-day pricing. The model's prices are the peak ones; outside the peak
 * windows (UTC, 1 = Monday … 7 = Sunday) they are multiplied by `offPeakMultiplier`.
 */
export interface PriceSchedule {
    offPeakMultiplier: number;
    peakUtc: Array<{ days: number[]; from: string; to: string }>;
}

export const WEEKDAYS = [1, 2, 3, 4, 5];
export const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

/** Which preset a window's days match: Monday–Friday, every day, or neither. */
export function daysPreset(days: readonly number[]): "weekdays" | "everyDay" | "custom" {
    const sorted = [...new Set(days)].sort((a, b) => a - b).join(",");
    return sorted === WEEKDAYS.join(",") ? "weekdays" : sorted === EVERY_DAY.join(",") ? "everyDay" : "custom";
}

/** A schedule to start from: half price outside one weekday window. */
export function defaultPriceSchedule(): PriceSchedule {
    return { offPeakMultiplier: 0.5, peakUtc: [{ days: [...WEEKDAYS], from: "01:00", to: "04:00" }] };
}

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
    priceSchedule?: PriceSchedule;
    /** Declared request profile. Absent: the API uses the one of the model's family. */
    params?: ModelParamProfile;
    priceSourceUrl?: string;
    priceCheckedAt?: string;
    retired?: boolean;
    /** ISO date the provider shuts the model down, when announced. */
    retiresAt?: string;
}

/** Audio transcription and embedding models: priced per minute and per token, outside the chat models. */
export interface CatalogMediaModel {
    id: string;
    provider: string;
    costPerMinuteUsd?: number;
    costPer1kTokens?: number;
    dimensions?: number;
    /** Transcription only. */
    params?: TranscriptionParamProfile;
    /** ISO date the provider shuts the model down, when announced. */
    retiresAt?: string;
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
    providers: CatalogProvider[];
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

/** The latest report of the daily watch of the providers' model lists. */
export interface CatalogWatchReport {
    checkedAt: string;
    catalogVersion: string;
    providers: Array<{ provider: string; ok: boolean; listed: number; error?: string }>;
    missing: Array<{ provider: string; model: string; uses: string[] }>;
    candidates: Array<{ provider: string; model: string; needsProfile: boolean }>;
    candidatesOmitted: number;
    stalePrices: Array<{ model: string; priceCheckedAt: string | null; days: number | null }>;
    retiring: Array<{ model: string; retiresAt: string; days: number }>;
}

/** How many findings of a report need someone to act (candidates are only information). */
export function watchAttentionCount(report: CatalogWatchReport | null): number {
    return report ? report.missing.length + report.retiring.length + report.stalePrices.length : 0;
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

/** Every provider a model can use in this version: the built-in ones and the declared ones. */
export function providerIds(content: CatalogContent): string[] {
    return [...CATALOG_PROVIDERS, ...(content.providers ?? []).map(p => p.id)];
}

/** How many chat and audio models use that provider. A provider in use cannot be removed. */
export function providerUseCount(content: CatalogContent, provider: string): number {
    return content.models.filter(m => m.provider === provider).length
        + content.media.transcription.filter(m => m.provider === provider).length
        + content.media.embedding.filter(m => m.provider === provider).length;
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
