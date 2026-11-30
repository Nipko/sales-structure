/**
 * Providers that are data, not code (ADR-0030, step 4).
 *
 * The five built-in providers each have an adapter written for their API. Many
 * others (Amazon Bedrock's OpenAI endpoint, Groq, Mistral, Fireworks…) speak
 * the OpenAI Chat Completions protocol: for those the catalogue stores an id, a
 * label and a base URL, and `OpenAICompatibleProvider` does the rest. The API
 * key never lives in the catalogue: it is stored encrypted by `LlmKeyService`,
 * like the built-in ones.
 */
import { isIP } from 'node:net';

export const BUILT_IN_PROVIDERS: readonly string[] = ['openai', 'anthropic', 'google', 'xai', 'deepseek'];

export interface CustomProviderConfig {
    /** Slug used as `model.provider` and in health and spend keys. */
    id: string;
    /** Name shown in the panel. */
    label: string;
    /** Base URL of the OpenAI-compatible API, up to and including the version segment (`…/v1`). */
    baseUrl: string;
}

export const CUSTOM_PROVIDER_ID_RE = /^[a-z][a-z0-9-]{1,30}$/;

/** A host the API must never call on behalf of a panel user: loopback, link-local (cloud metadata) and private ranges. */
function isInternalHost(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
    const version = isIP(host);
    if (version === 4) {
        const [a, b] = host.split('.').map(Number);
        return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
    }
    if (version === 6) return host === '::1' || host === '::' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('::ffff:');
    return false;
}

/** Problems of a base URL; empty is valid. HTTPS only, no credentials, no query, public host. */
export function baseUrlProblems(baseUrl: unknown): string[] {
    if (typeof baseUrl !== 'string' || !baseUrl.trim()) return ['base_url_missing'];
    let url: URL;
    try { url = new URL(baseUrl); } catch { return ['base_url_invalid']; }
    const problems: string[] = [];
    if (url.protocol !== 'https:') problems.push('base_url_not_https');
    if (url.username || url.password) problems.push('base_url_has_credentials');
    if (url.search || url.hash) problems.push('base_url_has_query');
    if (isInternalHost(url.hostname)) problems.push('base_url_internal_host');
    return problems;
}

/** Problems of one custom provider entry; empty is valid. */
export function customProviderProblems(provider: unknown): string[] {
    const p = provider as Partial<CustomProviderConfig> | null;
    if (!p || typeof p !== 'object' || Array.isArray(p)) return ['not_object'];
    const problems: string[] = [];
    if (typeof p.id !== 'string' || !CUSTOM_PROVIDER_ID_RE.test(p.id)) problems.push('bad_id');
    else if (BUILT_IN_PROVIDERS.includes(p.id)) problems.push('id_is_built_in');
    if (typeof p.label !== 'string' || !p.label.trim() || p.label.length > 60) problems.push('bad_label');
    problems.push(...baseUrlProblems(p.baseUrl));
    return problems;
}

/** The base URL without a trailing slash, as the SDK and the health probe expect it. */
export function normalizedBaseUrl(baseUrl: string): string {
    return baseUrl.trim().replace(/\/+$/, '');
}
