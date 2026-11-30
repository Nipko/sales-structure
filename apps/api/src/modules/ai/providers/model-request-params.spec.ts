import {
    anthropicAcceptsSampling, anthropicRequestParams, anthropicThinkingParam, deepseekChatExtras, geminiThinkingConfig,
    builtInParamProfile, isOpenAIReasoningModel, modelFamily, openAIChatParams, paramProfileProblems, resolveParamProfile,
    setParamProfileLookup, withParamProfiles, xaiChatParams,
} from './model-request-params';

// Cada caso reproduce una respuesta real de la API del 9-nov-2026 (ADR-0029).
describe('model-request-params', () => {
    describe('OpenAI', () => {
        it('GPT-5.6+/GPT-6: max_completion_tokens y reasoning none (max_tokens → 400; tools sin none → 400)', () => {
            for (const model of ['gpt-6-luna', 'gpt-5.6-luna', 'gpt-6-sol']) {
                expect(isOpenAIReasoningModel(model)).toBe(true);
                expect(openAIChatParams(model, { temperature: 0.7, maxTokens: 200 }))
                    .toEqual({ reasoning_effort: 'none', temperature: 0.7, max_completion_tokens: 200 });
            }
        });
        it('sin maxTokens no manda ningún tope', () => {
            expect(openAIChatParams('gpt-6-luna', {})).toEqual({ reasoning_effort: 'none', temperature: 0.7 });
        });
        it('los modelos clásicos siguen con max_tokens y sin reasoning_effort', () => {
            expect(openAIChatParams('gpt-4.1-mini', { temperature: 0, maxTokens: 24 })).toEqual({ temperature: 0, max_tokens: 24 });
        });
    });

    it('xAI: grok-4.3 razona por defecto (458 tokens en un «sí»), se apaga con none', () => {
        expect(xaiChatParams('grok-4.3', { temperature: 0, maxTokens: 24 }))
            .toEqual({ temperature: 0, max_tokens: 24, reasoning_effort: 'none' });
        expect(xaiChatParams('grok-4-1-fast-non-reasoning', {})).toEqual({ temperature: 0.7 });
    });

    it('DeepSeek: deepseek-flash piensa por defecto; sólo deepseek-reasoner lo conserva', () => {
        expect(deepseekChatExtras('deepseek-flash')).toEqual({ thinking: { type: 'disabled' } });
        expect(deepseekChatExtras('deepseek-reasoner')).toEqual({});
    });

    describe('Anthropic', () => {
        it('Claude 4.7+ y 5.x no aceptan temperature; 4.6 y anteriores sí', () => {
            expect(anthropicAcceptsSampling('claude-haiku-5-5')).toBe(false);
            expect(anthropicAcceptsSampling('claude-sonnet-5-5')).toBe(false);
            expect(anthropicAcceptsSampling('claude-opus-4-7')).toBe(false);
            expect(anthropicAcceptsSampling('claude-sonnet-4-6')).toBe(true);
            expect(anthropicAcceptsSampling('claude-sonnet-4-20250514')).toBe(true);
        });
        it('Haiku 5.x apaga el pensamiento; Sonnet 5.x rechaza disabled y usa between_tools', () => {
            expect(anthropicThinkingParam('claude-haiku-5-5')).toEqual({ type: 'disabled' });
            expect(anthropicThinkingParam('claude-sonnet-5-5')).toEqual({ type: 'between_tools' });
            expect(anthropicThinkingParam('claude-sonnet-4-6')).toBeUndefined();
        });
        it('la petición completa', () => {
            expect(anthropicRequestParams('claude-haiku-5-5', { temperature: 0.7 })).toEqual({ thinking: { type: 'disabled' } });
            expect(anthropicRequestParams('claude-sonnet-4-6', { temperature: 0 })).toEqual({ temperature: 0 });
        });
    });

    it('Gemini: 2.x apaga con presupuesto 0; 3.x rechaza el presupuesto y usa minimal', () => {
        expect(geminiThinkingConfig('gemini-2.5-flash')).toEqual({ thinkingBudget: 0 });
        expect(geminiThinkingConfig('gemini-3.5-flash-lite')).toEqual({ thinkingLevel: 'minimal' });
    });

    describe('perfil de parámetros como dato (ADR-0030, paso 3)', () => {
        afterEach(() => setParamProfileLookup(() => undefined));

        it('sin perfil declarado rige el de la familia: el mismo comportamiento de antes', () => {
            expect(builtInParamProfile('openai', 'gpt-6-luna')).toEqual({ maxTokensParam: 'max_completion_tokens', reasoning: 'effort_none', sampling: true });
            expect(builtInParamProfile('openai', 'gpt-4.1-mini')).toEqual({ maxTokensParam: 'max_tokens', reasoning: 'none', sampling: true });
            expect(builtInParamProfile('anthropic', 'claude-haiku-5-5')).toEqual({ reasoning: 'thinking_disabled', sampling: false });
            expect(builtInParamProfile('anthropic', 'claude-sonnet-5-5')).toEqual({ reasoning: 'thinking_between_tools', sampling: false });
            expect(builtInParamProfile('deepseek', 'deepseek-reasoner').reasoning).toBe('none');
            expect(resolveParamProfile('xai', 'grok-4.3')).toEqual(builtInParamProfile('xai', 'grok-4.3'));
        });

        it('un modelo de una familia desconocida usa el perfil que declara el catálogo', () => {
            // gpt-7 no encaja en ninguna regla: por familia saldría con max_tokens y sin apagar el razonamiento.
            expect(openAIChatParams('gpt-7-luna', { temperature: 0, maxTokens: 50 })).toEqual({ temperature: 0, max_tokens: 50 });
            setParamProfileLookup(id => (id === 'gpt-7-luna' ? { maxTokensParam: 'max_completion_tokens', reasoning: 'effort_none', sampling: true } : undefined));
            expect(openAIChatParams('gpt-7-luna', { temperature: 0, maxTokens: 50 })).toEqual({ reasoning_effort: 'none', temperature: 0, max_completion_tokens: 50 });
            // Los demás modelos no cambian.
            expect(openAIChatParams('gpt-4.1-mini', { maxTokens: 9 })).toEqual({ temperature: 0.7, max_tokens: 9 });
        });

        it('el perfil declarado manda sobre la familia en cada proveedor', () => {
            const declared: Record<string, any> = {
                'claude-sonnet-6-0': { reasoning: 'thinking_disabled', sampling: true },
                'grok-5': { maxTokensParam: 'max_tokens', reasoning: 'none', sampling: true },
                'deepseek-v5': { maxTokensParam: 'max_tokens', reasoning: 'none', sampling: true },
                'gemini-4-flash': { reasoning: 'thinking_budget_zero', sampling: true },
            };
            setParamProfileLookup(id => declared[id]);
            expect(anthropicRequestParams('claude-sonnet-6-0', { temperature: 0.2 })).toEqual({ temperature: 0.2, thinking: { type: 'disabled' } });
            expect(xaiChatParams('grok-5', { maxTokens: 5 })).toEqual({ temperature: 0.7, max_tokens: 5 });
            expect(deepseekChatExtras('deepseek-v5')).toEqual({});
            expect(geminiThinkingConfig('gemini-4-flash')).toEqual({ thinkingBudget: 0 });
        });

        it('withParamProfiles: la validación de un borrador ve sus perfiles sin cambiar los que rigen', async () => {
            const draft = (id: string) => (id === 'gpt-6-luna' ? { maxTokensParam: 'max_tokens' as const, reasoning: 'none' as const, sampling: true } : undefined);
            const inside = await withParamProfiles(draft, async () => {
                await Promise.resolve();
                return openAIChatParams('gpt-6-luna', { maxTokens: 3 });
            });
            expect(inside).toEqual({ temperature: 0.7, max_tokens: 3 });
            expect(openAIChatParams('gpt-6-luna', { maxTokens: 3 })).toEqual({ reasoning_effort: 'none', temperature: 0.7, max_completion_tokens: 3 });
        });

        it('paramProfileProblems: sólo lo que el adaptador de ese proveedor sabe mandar', () => {
            expect(paramProfileProblems('openai', { maxTokensParam: 'max_completion_tokens', reasoning: 'effort_none', sampling: true })).toEqual([]);
            expect(paramProfileProblems('anthropic', { reasoning: 'thinking_between_tools', sampling: false })).toEqual([]);
            expect(paramProfileProblems('google', { reasoning: 'thinking_level_minimal', sampling: true })).toEqual([]);
            expect(paramProfileProblems('openai', { reasoning: 'thinking_disabled', sampling: false, otro: 1 }))
                .toEqual(['unknown_field:otro', 'reasoning:thinking_disabled', 'sampling_not_configurable', 'maxTokensParam:undefined']);
            expect(paramProfileProblems('anthropic', { maxTokensParam: 'max_tokens', reasoning: 'none', sampling: 'si' }))
                .toEqual(['sampling', 'maxTokensParam_not_applicable']);
            // Un proveedor sin adaptador propio se valida como compatible con OpenAI (paso 4).
            expect(paramProfileProblems('mistral', { reasoning: 'none', sampling: true })).toEqual(['maxTokensParam:undefined']);
            expect(paramProfileProblems('mistral', { maxTokensParam: 'max_tokens', reasoning: 'thinking_disabled', sampling: true })).toEqual([]);
            expect(paramProfileProblems('xai', null)).toEqual(['not_object']);
        });
    });

    describe('modelFamily (ADR-0030)', () => {
        it('reconoce las familias verificadas', () => {
            expect(modelFamily('openai', 'gpt-6-luna')).toBe('openai_reasoning');
            expect(modelFamily('openai', 'gpt-5.6-luna')).toBe('openai_reasoning');
            expect(modelFamily('openai', 'gpt-4.1-mini')).toBe('openai_classic');
            expect(modelFamily('openai', 'gpt-4o-mini')).toBe('openai_classic');
            expect(modelFamily('anthropic', 'claude-haiku-5-5')).toBe('anthropic_no_sampling');
            expect(modelFamily('anthropic', 'claude-sonnet-4-20250514')).toBe('anthropic_sampling');
            expect(modelFamily('google', 'gemini-3.5-flash-lite')).toBe('gemini_3');
            expect(modelFamily('google', 'gemini-2.5-flash')).toBe('gemini_2');
            expect(modelFamily('xai', 'grok-4.3')).toBe('xai_reasoning');
            expect(modelFamily('deepseek', 'deepseek-flash')).toBe('deepseek');
        });
        it('una familia nueva o un proveedor equivocado es unknown: entra sólo si declara su perfil', () => {
            expect(modelFamily('openai', 'gpt-7-luna')).toBe('unknown');
            expect(modelFamily('openai', 'gpt-60')).toBe('unknown');
            expect(modelFamily('google', 'gemini-4-flash')).toBe('unknown');
            expect(modelFamily('anthropic', 'claude-sonnet-6-0')).toBe('unknown');
            expect(modelFamily('xai', 'grok-5')).toBe('unknown');
            expect(modelFamily('deepseek', 'deepseek-v5')).toBe('unknown');
            expect(modelFamily('openai', 'claude-haiku-5-5')).toBe('unknown');
            expect(modelFamily('mistral', 'mistral-large')).toBe('unknown');
        });
    });
});
