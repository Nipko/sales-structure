/**
 * Parámetros que cada familia de modelos acepta o exige (ADR-0029).
 *
 * Los modelos de 2026 razonan por defecto y rechazan parámetros que los
 * adaptadores mandaban siempre. Todo lo verificado contra la API real el
 * 9-nov-2026 vive aquí, en funciones puras, para que un modelo nuevo se
 * habilite en un solo lugar y con un test:
 *
 * - OpenAI GPT-5.6+/GPT-6: `max_tokens` → 400 (exige `max_completion_tokens`).
 *   Razonan en `medium` por defecto. En Chat Completions las herramientas y una
 *   `temperature` distinta de 1 sólo se aceptan con `reasoning_effort: "none"`.
 * - Anthropic Claude 4.7+ / 5.x: `temperature`, `top_p` y `top_k` → 400 si no
 *   son los valores por defecto. Haiku 5.5 piensa por defecto y acepta
 *   `thinking: {type: "disabled"}`. Sonnet/Opus 5.x rechazan `disabled`; el
 *   mínimo es `between_tools` (sin pensamiento antes de la primera respuesta).
 * - DeepSeek `deepseek-flash`: piensa por defecto (75 tokens de razonamiento
 *   en un «sí, resérvala»). `thinking: {type: "disabled"}` lo apaga.
 * - xAI `grok-4.3`: razona por defecto (458 tokens, 7,7 s en la misma
 *   prueba). `reasoning_effort: "none"` lo apaga.
 *
 * Nuestro tráfico son turnos de ~30 tokens de salida con herramientas: el
 * razonamiento no está medido como mejora en el banco QA y multiplica costo y
 * latencia, así que se apaga donde se puede.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * El perfil de parámetros de un modelo, como dato (ADR-0030, paso 3).
 *
 * Cada familia verificada tiene su perfil escrito abajo (`builtInParamProfile`).
 * Un modelo del catálogo puede traer el suyo en `params`: así un modelo de una
 * familia que este archivo no conoce (gpt-7, gemini-4, un grok nuevo) se da de
 * alta desde el panel sin tocar código, y la llamada real de la validación
 * comprueba que el perfil declarado funciona antes de publicar.
 */
export type MaxTokensParam = 'max_tokens' | 'max_completion_tokens';

/**
 * Cómo se pide el razonamiento mínimo:
 * - `none`: no se manda nada (el modelo no razona, o no se puede tocar).
 * - `effort_none`: `reasoning_effort: "none"` (OpenAI GPT-5.6+/6, xAI grok-4.3+).
 * - `thinking_disabled`: `thinking: {type: "disabled"}` (DeepSeek, Claude Haiku 5.x).
 * - `thinking_between_tools`: `thinking: {type: "between_tools"}` (Claude Sonnet/Opus 5.x).
 * - `thinking_level_minimal`: `thinkingLevel: "minimal"` (Gemini 3.x).
 * - `thinking_budget_zero`: `thinkingBudget: 0` (Gemini 2.x).
 */
export type ReasoningControl =
    | 'none' | 'effort_none' | 'thinking_disabled' | 'thinking_between_tools' | 'thinking_level_minimal' | 'thinking_budget_zero';

export interface ModelParamProfile {
    /** Nombre del tope de salida en APIs compatibles con OpenAI. */
    maxTokensParam?: MaxTokensParam;
    reasoning: ReasoningControl;
    /** Si el modelo acepta `temperature` distinta de la de por defecto. */
    sampling: boolean;
}

export const REASONING_CONTROLS: readonly ReasoningControl[] = [
    'none', 'effort_none', 'thinking_disabled', 'thinking_between_tools', 'thinking_level_minimal', 'thinking_budget_zero',
];

/** Lo que el adaptador de cada proveedor sabe mandar. Un valor fuera de esta lista no llegaría a la API. */
export const PROVIDER_PARAM_OPTIONS: Readonly<Record<string, { reasoning: readonly ReasoningControl[]; maxTokensParam: readonly MaxTokensParam[]; samplingFixed?: boolean }>> = {
    openai: { reasoning: ['none', 'effort_none'], maxTokensParam: ['max_tokens', 'max_completion_tokens'], samplingFixed: true },
    xai: { reasoning: ['none', 'effort_none'], maxTokensParam: ['max_tokens'], samplingFixed: true },
    deepseek: { reasoning: ['none', 'thinking_disabled'], maxTokensParam: ['max_tokens'], samplingFixed: true },
    anthropic: { reasoning: ['none', 'thinking_disabled', 'thinking_between_tools'], maxTokensParam: [] },
    google: { reasoning: ['thinking_level_minimal', 'thinking_budget_zero'], maxTokensParam: [], samplingFixed: true },
    // Proveedores declarados en el catálogo (`OpenAICompatibleProvider`): las tres formas que existen de
    // apagar el razonamiento en una API compatible con OpenAI.
    openai_compatible: { reasoning: ['none', 'effort_none', 'thinking_disabled'], maxTokensParam: ['max_tokens', 'max_completion_tokens'], samplingFixed: true },
};

/** Clave de `PROVIDER_PARAM_OPTIONS` para un proveedor: el suyo si tiene adaptador propio, si no el genérico. */
export function paramOptionsKey(provider: string): string {
    return provider in PROVIDER_PARAM_OPTIONS && provider !== 'openai_compatible' ? provider : 'openai_compatible';
}

/** Problemas de un perfil declarado para ese proveedor; vacío es válido. */
export function paramProfileProblems(provider: string, profile: unknown): string[] {
    const options = PROVIDER_PARAM_OPTIONS[paramOptionsKey(provider)];
    const p = profile as Partial<ModelParamProfile> | null;
    if (!p || typeof p !== 'object' || Array.isArray(p)) return ['not_object'];
    const problems: string[] = [];
    for (const key of Object.keys(p)) if (!['maxTokensParam', 'reasoning', 'sampling'].includes(key)) problems.push(`unknown_field:${key}`);
    if (!options.reasoning.includes(p.reasoning as ReasoningControl)) problems.push(`reasoning:${String(p.reasoning)}`);
    if (typeof p.sampling !== 'boolean') problems.push('sampling');
    // Estos adaptadores mandan `temperature` siempre: declarar lo contrario no cambiaría la llamada.
    else if (options.samplingFixed && p.sampling !== true) problems.push('sampling_not_configurable');
    if (options.maxTokensParam.length) {
        if (!options.maxTokensParam.includes(p.maxTokensParam as MaxTokensParam)) problems.push(`maxTokensParam:${String(p.maxTokensParam)}`);
    } else if (p.maxTokensParam != null) problems.push('maxTokensParam_not_applicable');
    return problems;
}

/** OpenAI GPT-5.x/GPT-6.x y la serie o: modelos de razonamiento. */
export function isOpenAIReasoningModel(model: string): boolean {
    return /^(gpt-5|gpt-6|o\d)/.test(model);
}

/** Generación de Claude: [familia, mayor, menor] o null si el id no sigue el patrón. */
function claudeVersion(model: string): { family: string; major: number; minor: number } | null {
    const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(model);
    if (!m) return null;
    return { family: m[1], major: Number(m[2]), minor: m[3] != null ? Number(m[3]) : 0 };
}

/** Claude 4.7+ y 5.x rechazan muestreo no por defecto; los anteriores lo aceptan. */
function claudeAcceptsSampling(model: string): boolean {
    const v = claudeVersion(model);
    if (!v) return true;
    return v.major < 4 || (v.major === 4 && v.minor < 7);
}

/**
 * El perfil verificado contra la API real de cada familia (9-nov-2026, ADR-0029).
 * Un modelo que no encaja en ninguna recibe el perfil conservador de su
 * proveedor: es lo que este archivo hacía antes de que el perfil fuera un dato.
 */
export function builtInParamProfile(provider: string, model: string): ModelParamProfile {
    switch (provider) {
        case 'openai':
            // Los clásicos (gpt-4o, gpt-4.1) siguen con `max_tokens` y sin `reasoning_effort`.
            return isOpenAIReasoningModel(model)
                ? { maxTokensParam: 'max_completion_tokens', reasoning: 'effort_none', sampling: true }
                : { maxTokensParam: 'max_tokens', reasoning: 'none', sampling: true };
        case 'xai':
            // grok-4.3 y posteriores razonan por defecto; el slug retirado ya llegaba sin razonar.
            return { maxTokensParam: 'max_tokens', reasoning: /^grok-4\.(?:[3-9]|\d{2})/.test(model) ? 'effort_none' : 'none', sampling: true };
        case 'deepseek':
            // Todo nombre salvo `deepseek-reasoner` va sin razonamiento.
            return { maxTokensParam: 'max_tokens', reasoning: model === 'deepseek-reasoner' ? 'none' : 'thinking_disabled', sampling: true };
        case 'anthropic': {
            // Haiku 5.x: apagado. Sonnet, Opus y Fable 5.x: `between_tools`. Los anteriores no piensan si no se pide.
            const v = claudeVersion(model);
            const reasoning: ReasoningControl = !v || v.major < 5 ? 'none' : v.family === 'haiku' ? 'thinking_disabled' : 'thinking_between_tools';
            return { reasoning, sampling: claudeAcceptsSampling(model) };
        }
        case 'google':
            // 2.x lo apaga con presupuesto 0; 3.x no acepta presupuesto (400) y su mínimo es `minimal`.
            return { reasoning: /^gemini-2\./.test(model) ? 'thinking_budget_zero' : 'thinking_level_minimal', sampling: true };
        default:
            return { reasoning: 'none', sampling: true };
    }
}

type ProfileLookup = (model: string) => ModelParamProfile | undefined;

let catalogLookup: ProfileLookup = () => undefined;
const scopedLookup = new AsyncLocalStorage<ProfileLookup>();

/** Lo registra el catálogo al cargarse: de dónde sale el perfil declarado de un modelo activo. */
export function setParamProfileLookup(lookup: ProfileLookup): void {
    catalogLookup = lookup;
}

/**
 * Corre `fn` viendo los perfiles de `lookup` en vez de los del catálogo activo.
 * Lo usa la validación de un borrador: la llamada real tiene que salir con el
 * perfil del borrador, que todavía no rige.
 */
export function withParamProfiles<T>(lookup: ProfileLookup, fn: () => T): T {
    return scopedLookup.run(lookup, fn);
}

/** El perfil que rige para ese modelo: el declarado en el catálogo o, si no hay, el de su familia. */
export function resolveParamProfile(provider: string, model: string): ModelParamProfile {
    return scopedLookup.getStore()?.(model) ?? catalogLookup(model) ?? builtInParamProfile(provider, model);
}

/** Campos que dependen del modelo en una llamada de Chat Completions de OpenAI. */
export function openAIChatParams(model: string, opts: { temperature?: number; maxTokens?: number }): Record<string, unknown> {
    return openAICompatibleParams(resolveParamProfile('openai', model), opts);
}

function openAICompatibleParams(profile: ModelParamProfile, opts: { temperature?: number; maxTokens?: number }): Record<string, unknown> {
    const temperature = Number(opts.temperature ?? 0.7);
    const max = opts.maxTokens != null ? Number(opts.maxTokens) : undefined;
    return {
        ...(profile.reasoning === 'effort_none' ? { reasoning_effort: 'none' } : {}),
        temperature,
        ...(max != null ? { [profile.maxTokensParam ?? 'max_tokens']: max } : {}),
    };
}

/** Un proveedor declarado en el catálogo: los campos de OpenAI más el apagado estilo DeepSeek si el perfil lo pide. */
export function openAICompatibleChatParams(provider: string, model: string, opts: { temperature?: number; maxTokens?: number }): Record<string, unknown> {
    const profile = resolveParamProfile(provider, model);
    return {
        ...openAICompatibleParams(profile, opts),
        ...(profile.reasoning === 'thinking_disabled' ? { thinking: { type: 'disabled' } } : {}),
    };
}

/** xAI: mismos campos que OpenAI, con el perfil del modelo. */
export function xaiChatParams(model: string, opts: { temperature?: number; maxTokens?: number }): Record<string, unknown> {
    return openAICompatibleParams(resolveParamProfile('xai', model), opts);
}

/** DeepSeek: el adaptador manda temperatura y tope; aquí sólo va el apagado del razonamiento. */
export function deepseekChatExtras(model: string): Record<string, unknown> {
    return resolveParamProfile('deepseek', model).reasoning === 'thinking_disabled' ? { thinking: { type: 'disabled' } } : {};
}

/** Si ese Claude acepta `temperature`, `top_p` y `top_k` distintos de los de por defecto. */
export function anthropicAcceptsSampling(model: string): boolean {
    return resolveParamProfile('anthropic', model).sampling;
}

/** El pensamiento mínimo que acepta ese Claude, o undefined si no hay que mandar nada. */
export function anthropicThinkingParam(model: string): { type: 'disabled' | 'between_tools' } | undefined {
    const { reasoning } = resolveParamProfile('anthropic', model);
    if (reasoning === 'thinking_disabled') return { type: 'disabled' };
    if (reasoning === 'thinking_between_tools') return { type: 'between_tools' };
    return undefined;
}

/** Campos de muestreo y pensamiento de una llamada a Anthropic. */
export function anthropicRequestParams(model: string, opts: { temperature?: number }): Record<string, unknown> {
    const thinking = anthropicThinkingParam(model);
    return {
        ...(anthropicAcceptsSampling(model) ? { temperature: Number(opts.temperature ?? 0.7) } : {}),
        ...(thinking ? { thinking } : {}),
    };
}

/** Razonamiento mínimo de Gemini según el perfil del modelo. */
export function geminiThinkingConfig(model: string): Record<string, unknown> {
    return resolveParamProfile('google', model).reasoning === 'thinking_budget_zero' ? { thinkingBudget: 0 } : { thinkingLevel: 'minimal' };
}

/**
 * Familias cuyos parámetros están verificados en este archivo (ADR-0030 §4).
 * Un modelo sólo puede entrar al catálogo si su familia es conocida: uno de una
 * familia nueva (gpt-7, gemini-4, claude-6…) puede exigir o rechazar parámetros
 * que no sabemos, y fallaría con 400 en la primera llamada. Un modelo de una
 * familia desconocida entra declarando su perfil en `params` (ver arriba): la
 * llamada real de la validación lo comprueba. Agregar la familia aquí sólo
 * ahorra declararlo modelo por modelo.
 */
export type ModelFamily =
    | 'openai_classic' | 'openai_reasoning'
    | 'anthropic_sampling' | 'anthropic_no_sampling'
    | 'gemini_2' | 'gemini_3'
    | 'xai_reasoning'
    | 'deepseek'
    | 'unknown';

export function modelFamily(provider: string, model: string): ModelFamily {
    switch (provider) {
        case 'openai':
            if (/^(gpt-5|gpt-6)(?:[.-]|$)/.test(model) || /^o\d/.test(model)) return 'openai_reasoning';
            if (/^gpt-4(?:o|\.1)(?:-|$)/.test(model)) return 'openai_classic';
            return 'unknown';
        case 'anthropic': {
            const v = claudeVersion(model);
            if (!v || v.major > 5) return 'unknown';
            return claudeAcceptsSampling(model) ? 'anthropic_sampling' : 'anthropic_no_sampling';
        }
        case 'google':
            if (/^gemini-2\./.test(model)) return 'gemini_2';
            if (/^gemini-3\./.test(model)) return 'gemini_3';
            return 'unknown';
        case 'xai':
            return /^grok-4\.(?:[3-9]|\d{2})(?:-|$)/.test(model) ? 'xai_reasoning' : 'unknown';
        case 'deepseek':
            return /^deepseek-(?:flash|chat|reasoner)$/.test(model) ? 'deepseek' : 'unknown';
        default:
            return 'unknown';
    }
}
