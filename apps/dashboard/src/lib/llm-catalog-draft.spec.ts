import {
    addableModels,
    apiKeyField,
    blendedPer1k,
    daysPreset,
    defaultParamProfile,
    defaultPriceSchedule,
    fitParamProfile,
    latestMeasurements,
    modelUses,
    moveItem,
    parseAmount,
    per1kFromMillion,
    perMillion,
    priceAgeDays,
    providerIds,
    providerUseCount,
    sameContent,
    visionModels,
    watchAttentionCount,
    type CatalogContent,
    type CatalogMeasurement,
} from "./llm-catalog-draft";

const model = (id: string, extra: Partial<CatalogContent["models"][number]> = {}) => ({
    id, provider: "openai", tier: "tier_2_standard", costPer1kTokens: 0.0003, costInPer1k: 0.0001, costOutPer1k: 0.0005,
    maxContextTokens: 1000, supportsTools: true, ...extra,
});

const content: CatalogContent = {
    models: [model("a"), model("b"), model("old", { retired: true })],
    chains: { conversation: ["a", "b"], tool_calling: ["a"], classify: ["b"] },
    roles: { vision: ["b"], aux_cheap: ["a"] },
    providers: [],
    media: { transcription: [], embedding: [], imageCostUsd: {} },
};

describe("LLM catalogue draft helpers", () => {
    it("converts prices between per-1k storage and per-million display without binary noise", () => {
        expect(perMillion(0.0001)).toBe(0.1);
        expect(perMillion(0.000006)).toBe(0.006);
        expect(perMillion(undefined)).toBeUndefined();
        expect(per1kFromMillion("0.1")).toBe(0.0001);
        expect(per1kFromMillion("2.50")).toBe(0.0025);
        expect(per1kFromMillion("")).toBeUndefined();
        expect(per1kFromMillion("-1")).toBeUndefined();
        expect(per1kFromMillion("abc")).toBeUndefined();
    });

    it("keeps the blended display rate as the mean of input and output", () => {
        expect(blendedPer1k(0.0001, 0.0005)).toBe(0.0003);
        expect(blendedPer1k(0.00125, 0.0025)).toBe(0.001875);
    });

    it("moves an item inside the list and never out of it", () => {
        expect(moveItem(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
        expect(moveItem(["a", "b", "c"], 1, 1)).toEqual(["a", "c", "b"]);
        expect(moveItem(["a", "b", "c"], 0, -1)).toEqual(["a", "b", "c"]);
        expect(moveItem(["a", "b", "c"], 2, 1)).toEqual(["a", "b", "c"]);
    });

    it("lists where a model is used and which models can still be added", () => {
        expect(modelUses(content, "a")).toEqual(["chains:conversation", "chains:tool_calling", "roles:aux_cheap"]);
        expect(modelUses(content, "old")).toEqual([]);
        expect(addableModels(content, "chains", "tool_calling")).toEqual(["b"]);
        expect(addableModels(content, "roles", "missing")).toEqual(["a", "b"]);
    });

    it("lists each vision model once and reads amounts from form fields", () => {
        expect(visionModels({ ...content, roles: { vision: ["b", "a"], vision_budget: ["a", "c"] } })).toEqual(["b", "a", "c"]);
        expect(visionModels({ ...content, roles: {} })).toEqual([]);
        expect(parseAmount("0.006")).toBe(0.006);
        expect(parseAmount(" ")).toBeUndefined();
        expect(parseAmount("-2")).toBeUndefined();
        expect(parseAmount("x")).toBeUndefined();
    });

    it("offers only request profiles the provider's adapter can send", () => {
        expect(defaultParamProfile("openai")).toEqual({ reasoning: "none", sampling: true, maxTokensParam: "max_tokens" });
        expect(defaultParamProfile("anthropic")).toEqual({ reasoning: "none", sampling: true });
        expect(defaultParamProfile("google")).toEqual({ reasoning: "thinking_level_minimal", sampling: true });
        // Moving a model from OpenAI to Anthropic drops the output-cap field and keeps what still applies.
        expect(fitParamProfile("anthropic", { maxTokensParam: "max_completion_tokens", reasoning: "effort_none", sampling: false }))
            .toEqual({ reasoning: "none", sampling: false });
        expect(fitParamProfile("xai", { maxTokensParam: "max_completion_tokens", reasoning: "effort_none", sampling: false }))
            .toEqual({ reasoning: "effort_none", sampling: true, maxTokensParam: "max_tokens" });
    });

    it("treats a declared provider as OpenAI-compatible and tracks where it is used", () => {
        const withGroq: CatalogContent = {
            ...content,
            providers: [{ id: "groq", label: "Groq", baseUrl: "https://api.groq.com/openai/v1" }],
            models: [...content.models, model("oss", { provider: "groq" })],
            media: { ...content.media, transcription: [{ id: "whisper-large-v3-turbo", provider: "groq" }] },
        };
        expect(providerIds(withGroq)).toEqual(["openai", "anthropic", "google", "xai", "deepseek", "groq"]);
        expect(providerUseCount(withGroq, "groq")).toBe(2);
        expect(providerUseCount(withGroq, "xai")).toBe(0);
        expect(defaultParamProfile("groq")).toEqual({ reasoning: "none", sampling: true, maxTokensParam: "max_tokens" });
        expect(fitParamProfile("groq", { reasoning: "thinking_between_tools", sampling: false })).toEqual({ reasoning: "none", sampling: true, maxTokensParam: "max_tokens" });
        expect(apiKeyField("groq")).toBe("llm.custom_groq_api_key");
        expect(apiKeyField("google")).toBe("llm.google_ai_api_key");
        expect(apiKeyField("xai")).toBe("llm.xai_api_key");
    });

    it("counts the watch findings that need action, not the candidates", () => {
        expect(watchAttentionCount(null)).toBe(0);
        expect(watchAttentionCount({
            checkedAt: "2026-12-05T09:17:00Z", catalogVersion: "4", providers: [], candidatesOmitted: 0,
            missing: [{ provider: "openai", model: "a", uses: ["chain:conversation"] }],
            candidates: [{ provider: "openai", model: "new", needsProfile: true }, { provider: "openai", model: "new2", needsProfile: false }],
            stalePrices: [{ model: "a", priceCheckedAt: null, days: null }, { model: "b", priceCheckedAt: "2026-10-01", days: 65 }],
            retiring: [{ model: "b", retiresAt: "2027-01-01", days: 27 }],
        })).toBe(4);
    });

    it("recognises the day presets of a peak window", () => {
        expect(daysPreset([5, 1, 3, 2, 4])).toBe("weekdays");
        expect(daysPreset([1, 2, 3, 4, 5, 6, 7])).toBe("everyDay");
        expect(daysPreset([6, 7])).toBe("custom");
        expect(defaultPriceSchedule()).toEqual({ offPeakMultiplier: 0.5, peakUtc: [{ days: [1, 2, 3, 4, 5], from: "01:00", to: "04:00" }] });
    });

    it("computes the age of a price check and rejects a malformed date", () => {
        const now = new Date("2026-11-30T12:00:00Z");
        expect(priceAgeDays("2026-11-09", now)).toBe(21);
        expect(priceAgeDays("2026-12-05", now)).toBe(0);
        expect(priceAgeDays("09/11/2026", now)).toBeNull();
        expect(priceAgeDays(undefined, now)).toBeNull();
    });

    it("compares catalogue content by value", () => {
        expect(sameContent(content, JSON.parse(JSON.stringify(content)))).toBe(true);
        expect(sameContent(content, { ...content, chains: { ...content.chains, classify: ["a"] } })).toBe(false);
    });

    it("keeps the newest measurement of each bench for a model", () => {
        const row = (bench: string, measured_at: string, pass: number, model_id = "a"): CatalogMeasurement => ({
            id: `${bench}-${measured_at}`, model_id, bench, n: 28, pass, pass_rate: pass / 28, cost_per_case_usd: null, catalog_version: 1, measured_at,
        });
        const latest = latestMeasurements([
            row("signed_confirmation", "2026-11-09T00:00:00Z", 20),
            row("signed_confirmation", "2026-11-12T00:00:00Z", 28),
            row("rehearsal_7t", "2026-11-10T00:00:00Z", 25),
            row("rehearsal_7t", "2026-11-11T00:00:00Z", 1, "b"),
        ], "a");
        expect(latest.signed_confirmation.pass).toBe(28);
        expect(latest.rehearsal_7t.pass).toBe(25);
    });
});
