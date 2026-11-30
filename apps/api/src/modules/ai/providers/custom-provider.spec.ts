import { baseUrlProblems, customProviderProblems, normalizedBaseUrl } from './custom-provider';
import { CustomProviderRegistry } from './custom-provider.registry';
import { openAICompatibleChatParams, paramProfileProblems, setParamProfileLookup } from './model-request-params';
import { catalogContent, catalogIntegrityProblems, catalogProviderIds, parseLlmCatalogSnapshot, SEED_LLM_CATALOG, setActiveLlmCatalog } from '../router/llm-catalog';
import { LlmKeyService } from '../../settings/llm-key.service';

const GROQ = { id: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1' };
const PROFILE = { maxTokensParam: 'max_tokens', reasoning: 'none', sampling: true };

function withProvider(change?: (draft: any) => void) {
    const draft: any = catalogContent(SEED_LLM_CATALOG);
    draft.providers.push({ ...GROQ });
    draft.models.push({ ...draft.models.find((m: any) => m.id === 'gpt-6-luna'), id: 'gpt-oss-20b', provider: 'groq', params: { ...PROFILE } });
    change?.(draft);
    return parseLlmCatalogSnapshot(draft, '9');
}

describe('custom providers (ADR-0030, step 4)', () => {
    afterEach(() => { setActiveLlmCatalog(SEED_LLM_CATALOG); setParamProfileLookup(id => SEED_LLM_CATALOG.models.find(m => m.id === id)?.params); });

    it('accepts a public HTTPS base URL and refuses anything the API must not call', () => {
        expect(baseUrlProblems('https://api.groq.com/openai/v1')).toEqual([]);
        expect(baseUrlProblems('https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1/')).toEqual([]);
        expect(baseUrlProblems('http://api.groq.com/v1')).toEqual(['base_url_not_https']);
        expect(baseUrlProblems('https://user:pass@api.example.com/v1?x=1')).toEqual(['base_url_has_credentials', 'base_url_has_query']);
        for (const internal of ['https://localhost/v1', 'https://127.0.0.1/v1', 'https://10.0.0.5/v1', 'https://192.168.1.10/v1', 'https://172.20.0.1/v1',
            'https://169.254.169.254/latest', 'https://[::1]/v1', 'https://redis.internal/v1']) {
            expect(baseUrlProblems(internal)).toEqual(['base_url_internal_host']);
        }
        expect(baseUrlProblems('no es una url')).toEqual(['base_url_invalid']);
        expect(baseUrlProblems('')).toEqual(['base_url_missing']);
        expect(normalizedBaseUrl(' https://api.groq.com/openai/v1// ')).toBe('https://api.groq.com/openai/v1');
    });

    it('validates the provider entry: slug id that is not built-in, label and URL', () => {
        expect(customProviderProblems(GROQ)).toEqual([]);
        expect(customProviderProblems({ id: 'openai', label: 'x', baseUrl: GROQ.baseUrl })).toEqual(['id_is_built_in']);
        expect(customProviderProblems({ id: 'Groq Cloud', label: '', baseUrl: 'http://x' })).toEqual(['bad_id', 'bad_label', 'base_url_not_https']);
        expect(customProviderProblems(null)).toEqual(['not_object']);
    });

    it('a catalogue with a declared provider and a model with a profile is valid', () => {
        const { snapshot, problems } = withProvider();
        expect(problems).toEqual([]);
        expect(catalogIntegrityProblems(snapshot!)).toEqual([]);
        expect(catalogProviderIds(snapshot!)).toEqual(['openai', 'anthropic', 'google', 'xai', 'deepseek', 'groq']);
        // The seed has none, and a version stored before step 4 reads back with an empty list.
        expect(catalogProviderIds()).toEqual(['openai', 'anthropic', 'google', 'xai', 'deepseek']);
        const legacy: any = catalogContent(SEED_LLM_CATALOG);
        delete legacy.providers;
        expect(parseLlmCatalogSnapshot(legacy, '7').snapshot!.providers).toEqual([]);
    });

    it('blocks an undeclared provider, a model without a profile, a bad entry and a duplicate', () => {
        expect(withProvider(d => { d.providers = []; }).problems).toContain('model_unknown_provider:gpt-oss-20b:groq');
        expect(catalogIntegrityProblems(withProvider(d => { delete d.models.at(-1).params; }).snapshot!)).toEqual(['unknown_family:groq:gpt-oss-20b']);
        expect(catalogIntegrityProblems(withProvider(d => { d.providers[0].baseUrl = 'https://10.0.0.1/v1'; d.providers.push({ ...GROQ }); }).snapshot!))
            .toEqual(expect.arrayContaining(['invalid_provider:groq:base_url_internal_host', 'duplicate_provider:groq']));
        expect(catalogIntegrityProblems(withProvider(d => { d.models.at(-1).params = { reasoning: 'thinking_between_tools', sampling: true }; }).snapshot!))
            .toEqual(['invalid_param_profile:gpt-oss-20b:reasoning:thinking_between_tools', 'invalid_param_profile:gpt-oss-20b:maxTokensParam:undefined']);
        expect(withProvider(d => { d.providers = 'groq'; }).problems).toContain('providers_not_array');
    });

    it('a declared provider can serve audio; an unknown one cannot', () => {
        const audio = { id: 'whisper-large-v3-turbo', provider: 'groq', costPerMinuteUsd: 0.00067, priceSourceUrl: 'https://console.groq.com/docs/speech-to-text', priceCheckedAt: '2026-11-30', params: { responseFormat: 'verbose_json', languageParam: 'language' } };
        expect(catalogIntegrityProblems(withProvider(d => { d.media.transcription.push({ ...audio }); }).snapshot!)).toEqual([]);
        expect(catalogIntegrityProblems(withProvider(d => { d.media.transcription.push({ ...audio, provider: 'xai' }); }).snapshot!))
            .toEqual(['transcription_unsupported_provider:xai:whisper-large-v3-turbo']);
    });

    it('builds the request from the declared profile, including a DeepSeek-style reasoning switch', () => {
        setParamProfileLookup(id => (({
            a: { maxTokensParam: 'max_tokens', reasoning: 'none', sampling: true },
            b: { maxTokensParam: 'max_completion_tokens', reasoning: 'effort_none', sampling: true },
            c: { maxTokensParam: 'max_tokens', reasoning: 'thinking_disabled', sampling: true },
        } as Record<string, any>)[id]));
        expect(openAICompatibleChatParams('groq', 'a', { temperature: 0, maxTokens: 8 })).toEqual({ temperature: 0, max_tokens: 8 });
        expect(openAICompatibleChatParams('groq', 'b', { maxTokens: 8 })).toEqual({ reasoning_effort: 'none', temperature: 0.7, max_completion_tokens: 8 });
        expect(openAICompatibleChatParams('groq', 'c', {})).toEqual({ temperature: 0.7, thinking: { type: 'disabled' } });
        expect(paramProfileProblems('groq', PROFILE)).toEqual([]);
    });

    it('the registry builds one adapter per provider and base URL, from the catalogue it is asked about', () => {
        const keys = { getKey: jest.fn(async () => 'secret-key') } as unknown as LlmKeyService;
        const registry = new CustomProviderRegistry(keys);
        const draft = withProvider().snapshot!;
        // Not in the active catalogue (the seed) yet; found in the draft.
        expect(registry.get('groq')).toBeUndefined();
        const adapter = registry.get('groq', draft)!;
        expect(adapter.providerName).toBe('groq');
        expect(adapter.baseUrl).toBe('https://api.groq.com/openai/v1');
        expect(registry.get('groq', draft)).toBe(adapter);
        expect(registry.get('openai', draft)).toBeUndefined();
        const moved = withProvider(d => { d.providers[0].baseUrl = 'https://api.groq.com/openai/v2'; }).snapshot!;
        expect(registry.get('groq', moved)).not.toBe(adapter);
        setActiveLlmCatalog(draft);
        expect(registry.get('groq')).toBe(adapter);
    });

    it('keys of declared providers use their own settings key', () => {
        const service = new LlmKeyService(null as any, null as any);
        expect(service.isLlmKeyField('llm.custom_groq_api_key')).toBe(true);
        expect(service.resolveProviderFromDbKey('llm.custom_groq_api_key')).toBe('groq');
        expect(service.resolveProviderFromDbKey('llm.openai_api_key')).toBe('openai');
        expect(service.isLlmKeyField('llm.custom_Groq Cloud_api_key')).toBe(false);
        expect(service.isLlmKeyField('llm.default_model')).toBe(false);
    });
});
