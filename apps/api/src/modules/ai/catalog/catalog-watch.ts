/**
 * What the daily catalogue watch concludes from each provider's model list
 * (ADR-0030 §6). Pure: the service does the HTTP calls and the alerts.
 *
 * The lists never carry prices, so nothing here touches a price or publishes
 * anything. A provider whose list could not be read produces no finding: a
 * failed request must never look like a retired model.
 */
import { modelFamily } from '../providers/model-request-params';
import type { LlmCatalogSnapshot } from '../router/llm-catalog';

/** A price not re-checked in this many days is due for review. */
export const PRICE_STALE_DAYS = 30;
/** A model whose retirement date is this close is reported. */
export const RETIREMENT_WARNING_DAYS = 60;
/** Candidates kept per provider: an aggregator can list hundreds of models. */
export const MAX_CANDIDATES_PER_PROVIDER = 30;

export interface ProviderListing {
    provider: string;
    ok: boolean;
    /** Model ids as the provider lists them. */
    modelIds: string[];
    error?: string;
}

export interface WatchReport {
    checkedAt: string;
    catalogVersion: string;
    providers: Array<{ provider: string; ok: boolean; listed: number; error?: string }>;
    /** In the catalogue and in use, but no longer in the provider's list. */
    missing: Array<{ provider: string; model: string; uses: string[] }>;
    /** In the provider's list and not in the catalogue. `needsProfile`: its family is unknown, so it must declare its parameters. */
    candidates: Array<{ provider: string; model: string; needsProfile: boolean }>;
    /** Candidates dropped by the per-provider cap. */
    candidatesOmitted: number;
    stalePrices: Array<{ model: string; priceCheckedAt: string | null; days: number | null }>;
    retiring: Array<{ model: string; retiresAt: string; days: number }>;
}

/** Listed ids that are not chat models: reporting them as candidates would only be noise. */
const NOT_A_CHAT_MODEL = /embed|tts|whisper|transcri|speech|dall-e|image|imagen|audio|realtime|moderation|sora|veo|video|search|rerank|guard|aqa|robotics|computer-use/i;

/** `models/gemini-x` → `gemini-x`. */
export function normalizeListedId(id: string): string {
    return id.replace(/^models\//, '').trim();
}

/** A catalogue id is listed as itself or as a dated snapshot of it (`claude-haiku-5-5-20261007`). */
function isListed(catalogId: string, listed: readonly string[]): boolean {
    return listed.some(id => id === catalogId || id.startsWith(`${catalogId}-`));
}

function daysBetween(from: number, to: number): number {
    return Math.floor((to - from) / 86_400_000);
}

function dateMs(value: string | undefined): number | null {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const ms = Date.parse(`${value}T00:00:00Z`);
    return Number.isFinite(ms) ? ms : null;
}

/** Chains, roles and media slots that name a model. */
function usesOf(catalog: LlmCatalogSnapshot, id: string): string[] {
    const uses: string[] = [];
    for (const [task, chain] of Object.entries(catalog.chains)) if (chain.includes(id)) uses.push(`chain:${task}`);
    for (const [role, list] of Object.entries(catalog.roles)) if (list.includes(id)) uses.push(`role:${role}`);
    if (catalog.media.transcription.some(m => m.id === id)) uses.push('media:transcription');
    if (catalog.media.embedding.some(m => m.id === id)) uses.push('media:embedding');
    return uses;
}

export function buildWatchReport(catalog: LlmCatalogSnapshot, listings: readonly ProviderListing[], now: Date = new Date()): WatchReport {
    const nowMs = now.getTime();
    const listed = new Map<string, string[]>();
    for (const listing of listings) if (listing.ok) listed.set(listing.provider, listing.modelIds.map(normalizeListedId));

    const priced = [
        ...catalog.models.filter(m => !m.retired),
        ...catalog.media.transcription,
        ...catalog.media.embedding,
    ];

    const missing: WatchReport['missing'] = [];
    for (const model of priced) {
        const list = listed.get(model.provider);
        if (!list || isListed(model.id, list)) continue;
        const uses = usesOf(catalog, model.id);
        // A model nobody routes to is not an incident; it shows up when someone tries to use it.
        if (uses.length) missing.push({ provider: model.provider, model: model.id, uses });
    }

    const known = new Map<string, string[]>();
    for (const model of [...catalog.models, ...catalog.media.transcription, ...catalog.media.embedding]) {
        known.set(model.provider, [...(known.get(model.provider) ?? []), model.id]);
    }
    const candidates: WatchReport['candidates'] = [];
    let candidatesOmitted = 0;
    for (const [provider, list] of listed) {
        const mine = known.get(provider) ?? [];
        const fresh = [...new Set(list)]
            .filter(id => id && !NOT_A_CHAT_MODEL.test(id))
            .filter(id => !mine.some(catalogId => id === catalogId || id.startsWith(`${catalogId}-`)))
            .map(id => ({ provider, model: id, needsProfile: modelFamily(provider, id) === 'unknown' }))
            // Known families first: those can be added without declaring anything.
            .sort((a, b) => Number(a.needsProfile) - Number(b.needsProfile) || a.model.localeCompare(b.model));
        candidates.push(...fresh.slice(0, MAX_CANDIDATES_PER_PROVIDER));
        candidatesOmitted += Math.max(0, fresh.length - MAX_CANDIDATES_PER_PROVIDER);
    }

    const stalePrices: WatchReport['stalePrices'] = [];
    const retiring: WatchReport['retiring'] = [];
    for (const model of priced) {
        const checked = dateMs(model.priceCheckedAt);
        const age = checked == null ? null : daysBetween(checked, nowMs);
        if (age == null || age > PRICE_STALE_DAYS) stalePrices.push({ model: model.id, priceCheckedAt: model.priceCheckedAt ?? null, days: age });
        const retires = dateMs(model.retiresAt);
        if (retires != null) {
            const left = daysBetween(nowMs, retires);
            if (left <= RETIREMENT_WARNING_DAYS) retiring.push({ model: model.id, retiresAt: model.retiresAt!, days: left });
        }
    }
    retiring.sort((a, b) => a.days - b.days);

    return {
        checkedAt: now.toISOString(),
        catalogVersion: catalog.version,
        providers: listings.map(l => ({ provider: l.provider, ok: l.ok, listed: l.ok ? l.modelIds.length : 0, ...(l.error ? { error: l.error } : {}) })),
        missing,
        candidates,
        candidatesOmitted,
        stalePrices,
        retiring,
    };
}

/** Candidates of `report` that an earlier report did not have: the ones worth a notice. */
export function newCandidates(report: WatchReport, previous: WatchReport | null): WatchReport['candidates'] {
    const seen = new Set((previous?.candidates ?? []).map(c => `${c.provider}\u0000${c.model}`));
    return report.candidates.filter(c => !seen.has(`${c.provider}\u0000${c.model}`));
}
