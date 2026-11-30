/**
 * Precio de una llamada LLM a partir de lo que el proveedor dice que consumió (ADR-0027).
 *
 * Hasta el 9-nov-2026 todo el texto de entrada se cobraba a precio completo.
 * Del 16-sep al 8-nov OpenAI facturó $99,39 y la plataforma estimó $169,89
 * para las mismas solicitudes: el 52 % de la entrada había salido de la caché
 * de prompts, que OpenAI cobra al 25 %. Ese mismo número alimenta el tope
 * blando y el tope duro de cada tenant, así que la sobreestimación bajaba de
 * modelo o callaba a agentes que tenían dinero sin gastar.
 *
 * Convención: `promptTokens` es SIEMPRE toda la entrada, con caché o sin ella.
 * `cachedPromptTokens` y `cacheWritePromptTokens` dicen qué parte de ese total
 * se cobró a otra tarifa. Cada proveedor se normaliza aquí, en un solo lugar.
 */

export interface LLMUsage {
    /** Toda la entrada: tokens frescos + leídos de caché + escritos en caché. */
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    /** Parte de `promptTokens` leída de la caché del proveedor. */
    cachedPromptTokens?: number;
    /** Parte de `promptTokens` escrita en caché (Anthropic y OpenAI GPT-5.6+ la cobran con recargo). */
    cacheWritePromptTokens?: number;
}

export interface LLMRates {
    costInPer1k: number;
    costOutPer1k: number;
    /** Entrada leída de caché. Sin dato, se cobra como entrada normal: nunca se inventa un descuento. */
    costCachedInPer1k?: number;
    /** Entrada escrita en caché. Sin dato, se cobra como entrada normal. */
    costCacheWritePer1k?: number;
}

/**
 * Tarifa por horario (ADR-0030, paso 6). Algunos proveedores cobran menos fuera
 * de sus horas pico: DeepSeek, la mitad. Las tarifas del catálogo son SIEMPRE
 * las de hora pico; fuera de las ventanas declaradas se multiplican por
 * `offPeakMultiplier`. Así lo que se reserva antes de llamar y el máximo de un
 * plan de certificación siguen del lado conservador, y lo que se contabiliza
 * después de la llamada coincide con la factura.
 */
export interface PriceSchedule {
    /** Factor fuera de hora pico, mayor que 0 y hasta 1 (0,5 = la mitad). */
    offPeakMultiplier: number;
    /** Ventanas de hora pico en UTC. `days` usa 1 = lunes … 7 = domingo; `from` y `to` son HH:MM, sin cruzar medianoche. */
    peakUtc: Array<{ days: number[]; from: string; to: string }>;
}

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const minutesOf = (hhmm: string): number => { const m = HHMM_RE.exec(hhmm); return m ? Number(m[1]) * 60 + Number(m[2]) : NaN; };

/** Problemas de una tarifa por horario; vacío es válido. */
export function priceScheduleProblems(schedule: unknown): string[] {
    const s = schedule as Partial<PriceSchedule> | null;
    if (!s || typeof s !== 'object' || Array.isArray(s)) return ['not_object'];
    const problems: string[] = [];
    if (typeof s.offPeakMultiplier !== 'number' || !(s.offPeakMultiplier > 0) || s.offPeakMultiplier > 1) problems.push('off_peak_multiplier');
    if (!Array.isArray(s.peakUtc) || !s.peakUtc.length) return [...problems, 'peak_windows_missing'];
    for (const [i, w] of s.peakUtc.entries()) {
        const from = minutesOf(String(w?.from));
        const to = minutesOf(String(w?.to));
        if (!Array.isArray(w?.days) || !w.days.length || w.days.some(d => !Number.isInteger(d) || d < 1 || d > 7)) problems.push(`window_days:${i}`);
        if (Number.isNaN(from) || Number.isNaN(to) || from >= to) problems.push(`window_hours:${i}`);
    }
    return problems;
}

/** Si ese instante cae en una ventana de hora pico. Una tarifa mal formada cuenta como pico: nunca se inventa un descuento. */
export function isPeakAt(schedule: PriceSchedule, at: Date): boolean {
    if (priceScheduleProblems(schedule).length) return true;
    const day = at.getUTCDay() === 0 ? 7 : at.getUTCDay();
    const minute = at.getUTCHours() * 60 + at.getUTCMinutes();
    return schedule.peakUtc.some(w => w.days.includes(day) && minute >= minutesOf(w.from) && minute < minutesOf(w.to));
}

/** Las tarifas que rigen en ese instante: las del catálogo en hora pico o sin horario; escaladas fuera de pico. */
export function ratesAt<T extends LLMRates & { priceSchedule?: PriceSchedule }>(rates: T, at: Date = new Date()): T {
    const schedule = rates.priceSchedule;
    if (!schedule || isPeakAt(schedule, at)) return rates;
    const k = schedule.offPeakMultiplier;
    return {
        ...rates,
        costInPer1k: rates.costInPer1k * k,
        costOutPer1k: rates.costOutPer1k * k,
        ...(rates.costCachedInPer1k != null ? { costCachedInPer1k: rates.costCachedInPer1k * k } : {}),
        ...(rates.costCacheWritePer1k != null ? { costCacheWritePer1k: rates.costCacheWritePer1k * k } : {}),
    };
}

const count = (value: unknown): number => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

export interface PromptSplit { fresh: number; cached: number; cacheWrite: number }

/**
 * Reparte la entrada entre sus tres tarifas. Un proveedor que reporte más
 * caché que entrada (no debería) no puede volver negativa la parte fresca:
 * se recorta, y lo que sobra se trata como caché, nunca al revés.
 */
export function splitPromptTokens(usage: Pick<LLMUsage, 'promptTokens' | 'cachedPromptTokens' | 'cacheWritePromptTokens'>): PromptSplit {
    const total = count(usage.promptTokens);
    const cached = Math.min(total, count(usage.cachedPromptTokens));
    const cacheWrite = Math.min(total - cached, count(usage.cacheWritePromptTokens));
    return { fresh: total - cached - cacheWrite, cached, cacheWrite };
}

/** USD de una llamada a tarifa de catálogo. */
export function usageCostUsd(rates: LLMRates, usage: LLMUsage | undefined): number {
    if (!usage) return 0;
    const { fresh, cached, cacheWrite } = splitPromptTokens(usage);
    return (fresh / 1000) * rates.costInPer1k
        + (cached / 1000) * (rates.costCachedInPer1k ?? rates.costInPer1k)
        + (cacheWrite / 1000) * (rates.costCacheWritePer1k ?? rates.costInPer1k)
        + (count(usage.completionTokens) / 1000) * rates.costOutPer1k;
}

/**
 * OpenAI, xAI y DeepSeek (API compatible con OpenAI).
 * - OpenAI y xAI: `prompt_tokens_details.cached_tokens`, incluido en `prompt_tokens`.
 * - OpenAI GPT-5.6+/GPT-6: además `prompt_tokens_details.cache_write_tokens`,
 *   también incluido en `prompt_tokens` y cobrado a 1,25× la entrada (ADR-0029;
 *   visto en la API real el 9-nov-2026: 1.206 de entrada, 1.203 escritos).
 * - DeepSeek: `prompt_cache_hit_tokens` (+ `prompt_cache_miss_tokens` = `prompt_tokens`).
 */
export function usageFromOpenAICompatible(raw: any): LLMUsage | undefined {
    if (!raw) return undefined;
    const cached = raw.prompt_tokens_details?.cached_tokens ?? raw.prompt_cache_hit_tokens;
    const written = raw.prompt_tokens_details?.cache_write_tokens;
    return {
        promptTokens: raw.prompt_tokens,
        completionTokens: raw.completion_tokens,
        totalTokens: raw.total_tokens,
        ...(count(cached) > 0 ? { cachedPromptTokens: count(cached) } : {}),
        ...(count(written) > 0 ? { cacheWritePromptTokens: count(written) } : {}),
    };
}

/**
 * Anthropic informa la entrada en tres campos que NO se solapan:
 * `input_tokens` (después del último punto de caché), `cache_read_input_tokens`
 * y `cache_creation_input_tokens`. Antes se tomaba sólo el primero, así que la
 * lectura de caché ni siquiera se contaba.
 */
export function usageFromAnthropic(raw: any): LLMUsage {
    const fresh = count(raw?.input_tokens);
    const cached = count(raw?.cache_read_input_tokens);
    const cacheWrite = count(raw?.cache_creation_input_tokens);
    const output = count(raw?.output_tokens);
    const promptTokens = fresh + cached + cacheWrite;
    return {
        promptTokens,
        completionTokens: output,
        totalTokens: promptTokens + output,
        ...(cached > 0 ? { cachedPromptTokens: cached } : {}),
        ...(cacheWrite > 0 ? { cacheWritePromptTokens: cacheWrite } : {}),
    };
}

/** Gemini: `cachedContentTokenCount` va incluido en `promptTokenCount`. */
export function usageFromGemini(meta: any): LLMUsage | undefined {
    if (!meta) return undefined;
    const cached = count(meta.cachedContentTokenCount);
    return {
        promptTokens: meta.promptTokenCount,
        completionTokens: (meta.candidatesTokenCount ?? 0) + (Number(meta.thoughtsTokenCount) || 0),
        totalTokens: meta.totalTokenCount,
        ...(cached > 0 ? { cachedPromptTokens: cached } : {}),
    };
}
