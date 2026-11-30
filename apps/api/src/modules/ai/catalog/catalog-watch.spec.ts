import { catalogContent, parseLlmCatalogSnapshot, SEED_LLM_CATALOG, type LlmCatalogSnapshot } from '../router/llm-catalog';
import { buildWatchReport, MAX_CANDIDATES_PER_PROVIDER, newCandidates, normalizeListedId, type ProviderListing } from './catalog-watch';
import { LLM_CATALOG_WATCH_KEY, LlmCatalogWatchService } from './llm-catalog-watch.service';

const NOW = new Date('2026-12-05T12:00:00Z');

function catalog(change?: (draft: any) => void): LlmCatalogSnapshot {
    const draft: any = catalogContent(SEED_LLM_CATALOG);
    change?.(draft);
    return parseLlmCatalogSnapshot(draft, '4').snapshot!;
}

const OPENAI_LIST = ['gpt-6-luna', 'gpt-5.6-luna', 'gpt-6-sol', 'whisper-1', 'text-embedding-3-small', 'tts-1', 'dall-e-3'];
const listing = (provider: string, modelIds: string[]): ProviderListing => ({ provider, ok: true, modelIds });

describe('catalogue watch (ADR-0030 §6)', () => {
    it('reports nothing to act on when every model in use is still listed and prices are fresh', () => {
        const report = buildWatchReport(SEED_LLM_CATALOG, [listing('openai', OPENAI_LIST), listing('deepseek', ['deepseek-flash'])], new Date('2026-11-30T12:00:00Z'));
        expect(report.missing).toEqual([]);
        expect(report.candidates).toEqual([]);
        expect(report.stalePrices).toEqual([]);
        expect(report.providers).toEqual([{ provider: 'openai', ok: true, listed: 7 }, { provider: 'deepseek', ok: true, listed: 1 }]);
    });

    it('flags a model in use that the provider stopped listing, with where it is used', () => {
        const report = buildWatchReport(SEED_LLM_CATALOG, [listing('openai', OPENAI_LIST.filter(id => id !== 'gpt-5.6-luna' && id !== 'whisper-1'))], NOW);
        expect(report.missing).toEqual([
            { provider: 'openai', model: 'gpt-5.6-luna', uses: ['chain:conversation', 'chain:tool_calling', 'chain:classify'] },
            { provider: 'openai', model: 'whisper-1', uses: ['media:transcription'] },
        ]);
    });

    it('never turns a failed or absent listing into a missing model', () => {
        const report = buildWatchReport(SEED_LLM_CATALOG, [{ provider: 'openai', ok: false, modelIds: [], error: 'http_500' }], NOW);
        expect(report.missing).toEqual([]);
        expect(report.candidates).toEqual([]);
        expect(report.providers).toEqual([{ provider: 'openai', ok: false, listed: 0, error: 'http_500' }]);
    });

    it('accepts dated snapshots and the `models/` prefix as the same model, and ignores retired or unused ones', () => {
        expect(normalizeListedId('models/gemini-3.5-flash-lite')).toBe('gemini-3.5-flash-lite');
        const withRetired = catalog(d => {
            for (const key of ['chains', 'roles']) for (const name of Object.keys(d[key])) d[key][name] = d[key][name].filter((id: string) => id !== 'claude-sonnet-5-5');
            d.models.find((m: any) => m.id === 'claude-sonnet-5-5').retired = true;
        });
        const report = buildWatchReport(withRetired, [
            listing('anthropic', ['claude-haiku-5-5-20261007']),
            listing('google', ['models/gemini-3.5-flash-lite', 'models/gemini-embedding-001']),
        ], NOW);
        expect(report.missing).toEqual([]);
        expect(report.candidates).toEqual([]);
    });

    it('lists new chat models as candidates, known families first, and skips non-chat ones', () => {
        const report = buildWatchReport(SEED_LLM_CATALOG, [listing('openai', [...OPENAI_LIST, 'gpt-7-luna', 'gpt-6.1-sol', 'gpt-6-luna-2026-10-01', 'gpt-realtime-2', 'omni-moderation-latest'])], NOW);
        expect(report.candidates).toEqual([
            { provider: 'openai', model: 'gpt-6.1-sol', needsProfile: false },
            { provider: 'openai', model: 'gpt-7-luna', needsProfile: true },
        ]);
        const previous = { ...report, candidates: [report.candidates[0]] };
        expect(newCandidates(report, previous)).toEqual([{ provider: 'openai', model: 'gpt-7-luna', needsProfile: true }]);
        expect(newCandidates(report, null)).toHaveLength(2);
    });

    it('caps the candidates of an aggregator and says how many it dropped', () => {
        const withGroq = catalog(d => { d.providers.push({ id: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1' }); });
        const many = Array.from({ length: MAX_CANDIDATES_PER_PROVIDER + 12 }, (_, i) => `model-${String(i).padStart(2, '0')}`);
        const report = buildWatchReport(withGroq, [listing('groq', many)], NOW);
        expect(report.candidates).toHaveLength(MAX_CANDIDATES_PER_PROVIDER);
        expect(report.candidates.every(c => c.needsProfile)).toBe(true);
        expect(report.candidatesOmitted).toBe(12);
    });

    it('reports prices not re-checked in 30 days and models near or past their retirement date', () => {
        const dated = catalog(d => {
            d.models.find((m: any) => m.id === 'gpt-6-sol').retiresAt = '2026-12-20';
            d.models.find((m: any) => m.id === 'grok-4.3').retiresAt = '2026-12-01';
            d.models.find((m: any) => m.id === 'gpt-6-luna').retiresAt = '2027-09-01';
            d.models.find((m: any) => m.id === 'deepseek-flash').priceCheckedAt = '2026-12-01';
        });
        const report = buildWatchReport(dated, [], new Date('2026-12-15T00:00:00Z'));
        expect(report.retiring).toEqual([
            { model: 'grok-4.3', retiresAt: '2026-12-01', days: -14 },
            { model: 'gpt-6-sol', retiresAt: '2026-12-20', days: 5 },
        ]);
        // The seed prices were checked on 2026-11-09 (36 days before); audio and embeddings on 2026-11-30.
        expect(report.stalePrices.map(s => s.model)).toEqual(['gpt-6-sol', 'claude-sonnet-5-5', 'grok-4.3', 'gpt-6-luna', 'claude-haiku-5-5', 'gpt-5.6-luna', 'gemini-3.5-flash-lite']);
        expect(report.stalePrices[0]).toEqual({ model: 'gpt-6-sol', priceCheckedAt: '2026-11-09', days: 36 });
        // whisper-1's announced shutdown (2027-02-26) is 73 days away here; it enters the report at 60.
        expect(buildWatchReport(SEED_LLM_CATALOG, [], new Date('2027-01-05T00:00:00Z')).retiring).toEqual([{ model: 'whisper-1', retiresAt: '2027-02-26', days: 52 }]);
    });
});

describe('LlmCatalogWatchService', () => {
    const realFetch = global.fetch;
    afterEach(() => { global.fetch = realFetch; });

    function service(keys: Record<string, string>) {
        const store = new Map<string, string>();
        const redis = {
            get: jest.fn(async (key: string) => store.get(key) ?? null),
            set: jest.fn(async (key: string, value: string) => { store.set(key, value); }),
        };
        const health = { alertCatalog: jest.fn(async () => undefined) };
        const llmKeys = { getKey: jest.fn(async (provider: string) => keys[provider]) };
        const cronLock = { runExclusive: jest.fn(async (_n: string, _t: number, fn: () => Promise<unknown>) => { await fn(); }) };
        return { watch: new LlmCatalogWatchService(llmKeys as any, redis as any, cronLock as any, health as any), store, health, redis };
    }

    const respond = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });

    it('reads each provider with its own endpoint and auth, and only providers that have a key', async () => {
        const calls: Array<{ url: string; headers: Record<string, string> }> = [];
        global.fetch = jest.fn(async (url: any, init: any) => {
            calls.push({ url: String(url), headers: init.headers });
            if (String(url).includes('googleapis')) return respond({ models: [{ name: 'models/gemini-3.5-flash-lite' }] });
            return respond({ data: OPENAI_LIST.map(id => ({ id })) });
        }) as any;
        const { watch, store, health } = service({ openai: 'sk-test', google: 'g-test' });
        const report = await watch.runOnce();
        expect(calls.map(c => c.url)).toEqual(['https://api.openai.com/v1/models', 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000']);
        expect(calls[0].headers.Authorization).toBe('Bearer sk-test');
        expect(calls[1].headers['x-goog-api-key']).toBe('g-test');
        expect(report.providers.map(p => p.provider)).toEqual(['openai', 'google']);
        expect(report.missing).toEqual([]);
        expect(JSON.parse(store.get(LLM_CATALOG_WATCH_KEY)!).checkedAt).toBe(report.checkedAt);
        expect(await watch.latest()).toEqual(report);
        // Nothing missing, retiring or new: at most the stale-price reminder.
        expect(health.alertCatalog.mock.calls.every(([key]: any[]) => key === 'stale_prices')).toBe(true);
    });

    it('alerts on a missing model and on new candidates, and stays silent when run from the panel', async () => {
        global.fetch = jest.fn(async () => respond({ data: [...OPENAI_LIST.filter(id => id !== 'gpt-6-sol'), 'gpt-7-luna'].map(id => ({ id })) })) as any;
        const { watch, health } = service({ openai: 'sk-test' });
        await watch.runOnce();
        const keys = health.alertCatalog.mock.calls.map(([key]: any[]) => key);
        expect(keys).toContain('missing:gpt-6-sol');
        expect(keys.some((key: string) => key.startsWith('candidates:'))).toBe(true);
        health.alertCatalog.mockClear();
        await watch.runOnce({ alert: false });
        expect(health.alertCatalog).not.toHaveBeenCalled();
    });

    it('an HTTP error, an empty list or a thrown request is a failed listing, not a finding', async () => {
        const { watch } = service({ openai: 'sk-test' });
        global.fetch = jest.fn(async () => respond({ error: 'nope' }, 401)) as any;
        expect(await watch.listModels('openai', 'k')).toEqual({ provider: 'openai', ok: false, modelIds: [], error: 'http_401' });
        global.fetch = jest.fn(async () => respond({ data: [] })) as any;
        expect((await watch.listModels('openai', 'k')).error).toBe('empty_list');
        global.fetch = jest.fn(async () => { throw new Error('socket hang up'); }) as any;
        expect((await watch.listModels('openai', 'k')).error).toBe('socket hang up');
        expect((await watch.listModels('nadie', 'k')).error).toBe('unknown_provider');
        global.fetch = jest.fn(async () => respond({}, 500)) as any;
        expect((await watch.runOnce({ alert: false })).missing).toEqual([]);
    });
});
