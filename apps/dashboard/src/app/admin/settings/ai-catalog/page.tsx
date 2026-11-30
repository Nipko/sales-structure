"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowDown, ArrowUp, AudioLines, CheckCircle2, History, Layers, ListOrdered, Plug, Plus, Radar, RefreshCw, RotateCcw, Ruler, Save, ShieldCheck, Trash2, Upload, X } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { SuperAdminGuard } from "@/components/SuperAdminGuard";
import { TabNav } from "@/components/ui/tab-nav";
import {
    addableModels,
    apiKeyField,
    blendedPer1k,
    CATALOG_PROVIDERS,
    CUSTOM_PROVIDER_ID_RE,
    daysPreset,
    defaultPriceSchedule,
    EVERY_DAY,
    WEEKDAYS,
    isBuiltInProvider,
    paramOptionsFor,
    providerIds,
    providerUseCount,
    CATALOG_ROLES,
    CATALOG_TASKS,
    CATALOG_TIERS,
    defaultParamProfile,
    emptyModel,
    fitParamProfile,
    latestMeasurements,
    MEDIA_KINDS,
    modelUses,
    moveItem,
    parseAmount,
    per1kFromMillion,
    perMillion,
    PRICE_STALE_DAYS,
    priceAgeDays,
    sameContent,
    TRANSCRIPTION_LANGUAGE_PARAMS,
    TRANSCRIPTION_RESPONSE_FORMATS,
    visionModels,
    watchAttentionCount,
    type CatalogContent,
    type CatalogListKind,
    type CatalogMeasurement,
    type CatalogMediaModel,
    type CatalogModel,
    type CatalogProvider,
    type MediaKind,
    type CatalogValidation,
    type CatalogVersionSummary,
    type CatalogWatchReport,
    type MaxTokensParam,
    type PriceSchedule,
    type ReasoningControl,
    type TranscriptionParamProfile,
} from "@/lib/llm-catalog-draft";

type TabId = "models" | "routing" | "media" | "providers" | "watch" | "history" | "measurements";
type PriceField = "costInPer1k" | "costOutPer1k" | "costCachedInPer1k" | "costCacheWritePer1k";

const inputClass = "h-8 w-full rounded-md border border-neutral-200 bg-white px-2 text-xs text-neutral-900 outline-none focus:border-indigo-500 disabled:bg-neutral-50 disabled:text-neutral-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100 dark:disabled:bg-neutral-900";
const cardClass = "rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900";
const primaryButton = "inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50";
const secondaryButton = "inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200";
const iconButton = "rounded p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700 disabled:opacity-30 dark:hover:bg-neutral-800";

export default function AICatalogPage() {
    return (
        <SuperAdminGuard>
            <AICatalogContent />
        </SuperAdminGuard>
    );
}

function AICatalogContent() {
    const t = useTranslations("aiCatalog");
    const [tab, setTab] = useState<TabId>("models");
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    const [activeVersion, setActiveVersion] = useState<string>("");
    const [sameAsSeed, setSameAsSeed] = useState(true);
    const [active, setActive] = useState<CatalogContent | null>(null);
    const [versions, setVersions] = useState<CatalogVersionSummary[]>([]);
    const [measurements, setMeasurements] = useState<CatalogMeasurement[]>([]);
    const [draftVersion, setDraftVersion] = useState<number | null>(null);
    const [saved, setSaved] = useState<CatalogContent | null>(null);
    const [working, setWorking] = useState<CatalogContent | null>(null);
    const [validation, setValidation] = useState<CatalogValidation | null>(null);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<{ type: "success" | "error"; text: string } | null>(null);
    const [reason, setReason] = useState("");
    const [unmeasured, setUnmeasured] = useState(false);
    const [publishReason, setPublishReason] = useState("");
    const [restoring, setRestoring] = useState<number | null>(null);
    const [restoreReason, setRestoreReason] = useState("");
    // Masked API keys by settings field. Keys are saved at once, outside the draft: they are secrets, not catalogue content.
    const [keys, setKeys] = useState<Record<string, string>>({});
    const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
    const [watch, setWatch] = useState<CatalogWatchReport | null>(null);

    const loadKeys = useCallback(async () => {
        const result = await api.getApiKeys();
        if (result.success && result.data) setKeys(result.data as Record<string, string>);
    }, []);

    const load = useCallback(async () => {
        const [current, list, measured, watched] = await Promise.all([
            api.getLlmCatalog(), api.listLlmCatalogVersions(), api.listLlmCatalogMeasurements(), api.getLlmCatalogWatch(),
        ]);
        if (watched.success) setWatch((watched.data as CatalogWatchReport | null) ?? null);
        if (!current.success || !current.data) {
            setLoadError(true);
            setLoading(false);
            return;
        }
        setLoadError(false);
        setActiveVersion(String(current.data.version));
        setSameAsSeed(Boolean(current.data.sameAsCodeSeed));
        setActive(current.data.snapshot as CatalogContent);
        const rows = (list.success && Array.isArray(list.data) ? list.data : []) as CatalogVersionSummary[];
        setVersions(rows);
        setMeasurements((measured.success && Array.isArray(measured.data) ? measured.data : []) as CatalogMeasurement[]);
        const draft = rows.find(row => row.status === "draft");
        if (draft) {
            const detail = await api.getLlmCatalogVersion(draft.version);
            if (detail.success && detail.data) {
                setDraftVersion(draft.version);
                setSaved(detail.data.snapshot as CatalogContent);
                setWorking(detail.data.snapshot as CatalogContent);
                setValidation((detail.data.validation as CatalogValidation | null) ?? null);
            }
        } else {
            setDraftVersion(null);
            setSaved(null);
            setWorking(null);
            setValidation(null);
        }
        setLoading(false);
    }, []);

    useEffect(() => { void load(); void loadKeys(); }, [load, loadKeys]);

    const editing = draftVersion != null && working != null;
    const shown = editing ? working : active;
    const dirty = editing && !sameContent(saved, working);

    const fail = (result: { error?: string; errorCode?: string }) =>
        setNotice({ type: "error", text: result.error || result.errorCode || t("errors.generic") });

    const run = async (action: () => Promise<void>) => {
        setBusy(true);
        setNotice(null);
        try { await action(); } finally { setBusy(false); }
    };

    const createDraft = () => run(async () => {
        const result = await api.createLlmCatalogDraft({ reason: reason.trim() });
        if (!result.success) return fail(result);
        setReason("");
        setNotice({ type: "success", text: t("notices.draftCreated") });
        await load();
    });

    const saveDraft = async (): Promise<boolean> => {
        if (draftVersion == null || !working) return false;
        const result = await api.updateLlmCatalogDraft(draftVersion, { snapshot: working });
        if (!result.success) { fail(result); return false; }
        setSaved(result.data.snapshot as CatalogContent);
        setWorking(result.data.snapshot as CatalogContent);
        setValidation(null);
        return true;
    };

    const save = () => run(async () => {
        if (await saveDraft()) setNotice({ type: "success", text: t("notices.draftSaved") });
    });

    const validate = () => run(async () => {
        if (draftVersion == null) return;
        if (dirty && !(await saveDraft())) return;
        const result = await api.validateLlmCatalogDraft(draftVersion, { unmeasured });
        if (!result.success) return fail(result);
        setValidation(result.data as CatalogValidation);
        setNotice(result.data.valid
            ? { type: "success", text: t("notices.validationPassed") }
            : { type: "error", text: t("notices.validationFailed") });
    });

    const publish = () => run(async () => {
        if (draftVersion == null) return;
        if (dirty && !(await saveDraft())) return;
        const result = await api.publishLlmCatalogDraft(draftVersion, { unmeasured, reason: publishReason.trim() || undefined });
        if (!result.success) {
            fail(result);
            // A refused publish still stores why: reload to show the blocking list.
            const detail = await api.getLlmCatalogVersion(draftVersion);
            if (detail.success && detail.data?.validation) setValidation(detail.data.validation as CatalogValidation);
            return;
        }
        setUnmeasured(false);
        setPublishReason("");
        setNotice({ type: "success", text: t("notices.published") });
        await load();
    });

    const restore = (version: number) => run(async () => {
        const result = await api.restoreLlmCatalogVersion(version, { reason: restoreReason.trim() });
        if (!result.success) return fail(result);
        setRestoring(null);
        setRestoreReason("");
        setNotice({ type: "success", text: t("notices.restored") });
        await load();
    });

    const patchModel = (index: number, patch: Partial<CatalogModel>) => {
        setWorking(prev => {
            if (!prev) return prev;
            const models = prev.models.map((model, i) => {
                if (i !== index) return model;
                const next = { ...model, ...patch };
                // A declared provider has no family to fall back on: its models always carry a profile.
                if (!next.params && !isBuiltInProvider(next.provider)) next.params = defaultParamProfile(next.provider);
                if (next.params) next.params = fitParamProfile(next.provider, next.params);
                else delete next.params;
                for (const key of ["costCachedInPer1k", "costCacheWritePer1k", "priceSourceUrl", "priceCheckedAt", "retiresAt"] as const) {
                    if (next[key] === undefined || next[key] === "") delete next[key];
                }
                if (!next.retired) delete next.retired;
                if (!next.priceSchedule) delete next.priceSchedule;
                next.costPer1kTokens = blendedPer1k(next.costInPer1k, next.costOutPer1k);
                return next;
            });
            // Renaming a model keeps its place in every chain and role.
            const before = prev.models[index].id;
            const after = models[index].id;
            if (before === after) return { ...prev, models };
            const rename = (lists: Record<string, string[]>) =>
                Object.fromEntries(Object.entries(lists).map(([name, list]) => [name, list.map(id => (id === before ? after : id))]));
            // The per-image cost follows the model under its new id.
            const imageCostUsd = Object.fromEntries(Object.entries(prev.media.imageCostUsd).map(([id, cost]) => [id === before ? after : id, cost]));
            return { ...prev, models, chains: rename(prev.chains), roles: rename(prev.roles), media: { ...prev.media, imageCostUsd } };
        });
    };

    const setPrice = (index: number, field: PriceField, value: string) => {
        const per1k = per1kFromMillion(value);
        const required = field === "costInPer1k" || field === "costOutPer1k";
        patchModel(index, { [field]: per1k ?? (required ? 0 : undefined) } as Partial<CatalogModel>);
    };

    const addModel = () => setWorking(prev => (prev ? { ...prev, models: [...prev.models, emptyModel()] } : prev));

    const removeModel = (index: number) => setWorking(prev => (prev ? { ...prev, models: prev.models.filter((_, i) => i !== index) } : prev));

    const setList = (kind: CatalogListKind, name: string, list: string[]) =>
        setWorking(prev => (prev ? { ...prev, [kind]: { ...prev[kind], [name]: list } } : prev));

    const patchMedia = (kind: MediaKind, index: number, patch: Partial<CatalogMediaModel>) =>
        setWorking(prev => {
            if (!prev) return prev;
            const list = prev.media[kind].map((model, i) => {
                if (i !== index) return model;
                const next = { ...model, ...patch };
                for (const key of ["costPerMinuteUsd", "costPer1kTokens", "priceSourceUrl", "priceCheckedAt", "retiresAt"] as const) {
                    if (next[key] === undefined || next[key] === "") delete next[key];
                }
                if (!next.params) delete next.params;
                return next;
            });
            return { ...prev, media: { ...prev.media, [kind]: list } };
        });

    const setTranscription = (change: (list: CatalogMediaModel[]) => CatalogMediaModel[]) =>
        setWorking(prev => (prev ? { ...prev, media: { ...prev.media, transcription: change(prev.media.transcription) } } : prev));

    const setImageCost = (modelId: string, value: string) =>
        setWorking(prev => {
            if (!prev) return prev;
            const imageCostUsd = { ...prev.media.imageCostUsd };
            const amount = parseAmount(value);
            if (amount === undefined) delete imageCostUsd[modelId];
            else imageCostUsd[modelId] = amount;
            return { ...prev, media: { ...prev.media, imageCostUsd } };
        });

    const setProviders = (change: (list: CatalogProvider[]) => CatalogProvider[]) =>
        setWorking(prev => (prev ? { ...prev, providers: change(prev.providers ?? []) } : prev));

    const saveKey = (provider: string) => run(async () => {
        const value = (keyDrafts[provider] ?? "").trim();
        if (!value) return;
        const result = await api.setApiKey(provider, value);
        if (!result.success) return fail(result);
        setKeyDrafts(prev => ({ ...prev, [provider]: "" }));
        setNotice({ type: "success", text: t("providers.keySaved") });
        await loadKeys();
    });

    const runWatch = () => run(async () => {
        const result = await api.runLlmCatalogWatch();
        if (!result.success) return fail(result);
        setWatch(result.data as CatalogWatchReport);
        setNotice({ type: "success", text: t("watch.ran") });
    });

    const attention = watchAttentionCount(watch);

    const tabs = useMemo(() => [
        { id: "models", label: t("tabs.models"), icon: Layers },
        { id: "routing", label: t("tabs.routing"), icon: ListOrdered },
        { id: "media", label: t("tabs.media"), icon: AudioLines },
        { id: "providers", label: t("tabs.providers"), icon: Plug },
        { id: "watch", label: t("tabs.watch"), icon: Radar, ...(attention ? { badge: attention } : {}) },
        { id: "history", label: t("tabs.history"), icon: History },
        { id: "measurements", label: t("tabs.measurements"), icon: Ruler },
    ], [t, attention]);

    if (loading) return <p className="text-sm text-neutral-500">{t("loading")}</p>;
    if (loadError || !shown) return <p className="text-sm text-red-600">{t("errors.load")}</p>;

    return (
        <div className="space-y-5">
            <div>
                <h1 className="text-xl font-semibold text-neutral-900 dark:text-neutral-100">{t("title")}</h1>
                <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">{t("subtitle")}</p>
            </div>

            <div className={cn(cardClass, "flex flex-wrap items-center gap-3 p-4")}>
                <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400">
                    {t("status.active", { version: activeVersion })}
                </span>
                <span className="text-xs text-neutral-500 dark:text-neutral-400">
                    {sameAsSeed ? t("status.sameAsSeed") : t("status.differsFromSeed")}
                </span>
                <div className="ml-auto flex flex-wrap items-center gap-2">
                    {editing ? (
                        <>
                            <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-700 dark:bg-amber-500/15 dark:text-amber-400">
                                {t("status.draft", { version: draftVersion })}{dirty ? ` · ${t("status.unsaved")}` : ""}
                            </span>
                            <button className={secondaryButton} disabled={busy || !dirty} onClick={save}><Save size={14} />{t("actions.save")}</button>
                            <button className={secondaryButton} disabled={busy} onClick={validate}><ShieldCheck size={14} />{t("actions.validate")}</button>
                            <button className={primaryButton} disabled={busy || (unmeasured && !publishReason.trim())} onClick={publish}><Upload size={14} />{t("actions.publish")}</button>
                        </>
                    ) : (
                        <>
                            <input
                                className={cn(inputClass, "w-64")}
                                value={reason}
                                onChange={e => setReason(e.target.value)}
                                placeholder={t("draft.reasonPlaceholder")}
                                aria-label={t("draft.reasonLabel")}
                            />
                            <button className={primaryButton} disabled={busy || !reason.trim()} onClick={createDraft}><Plus size={14} />{t("actions.createDraft")}</button>
                        </>
                    )}
                </div>
            </div>

            {!editing && <p className="text-xs text-neutral-500 dark:text-neutral-400">{t("draft.readOnlyHint")}</p>}

            {editing && (
                <div className={cn(cardClass, "space-y-2 p-4")}>
                    <label className="flex items-start gap-2 text-xs text-neutral-700 dark:text-neutral-300">
                        <input type="checkbox" className="mt-0.5" checked={unmeasured} onChange={e => setUnmeasured(e.target.checked)} />
                        <span>
                            <span className="font-semibold text-red-600 dark:text-red-400">{t("publish.unmeasured")}</span>
                            <span className="block text-neutral-500 dark:text-neutral-400">{t("publish.unmeasuredHint")}</span>
                        </span>
                    </label>
                    {unmeasured && (
                        <input
                            className={inputClass}
                            value={publishReason}
                            onChange={e => setPublishReason(e.target.value)}
                            placeholder={t("publish.reasonPlaceholder")}
                            aria-label={t("publish.reasonPlaceholder")}
                        />
                    )}
                </div>
            )}

            {notice && (
                <div role="status" className={cn("flex items-center justify-between rounded-lg px-4 py-2.5 text-sm",
                    notice.type === "success" ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-300" : "bg-red-50 text-red-800 dark:bg-red-500/10 dark:text-red-300")}>
                    <span className="break-all">{notice.text}</span>
                    <button className={iconButton} onClick={() => setNotice(null)} aria-label={t("actions.dismiss")}><X size={14} /></button>
                </div>
            )}

            {editing && validation && <ValidationCard validation={validation} />}

            <TabNav tabs={tabs} activeTab={tab} onTabChange={id => setTab(id as TabId)} />

            {tab === "models" && (
                <div className={cn(cardClass, "overflow-x-auto")}>
                    <table className="w-full min-w-[1600px] text-left text-xs">
                        <thead className="border-b border-neutral-200 text-[11px] uppercase tracking-wide text-neutral-500 dark:border-neutral-800">
                            <tr>
                                {["model", "provider", "tier", "priceIn", "priceCached", "priceCacheWrite", "priceOut", "schedule", "context", "tools", "params", "source", "checked", "retiresAt", "measured", "uses", "retired"].map(column => (
                                    <th key={column} className="px-3 py-2 font-medium">{t(`models.columns.${column}`)}</th>
                                ))}
                                {editing && <th className="px-3 py-2" />}
                            </tr>
                        </thead>
                        <tbody>
                            {shown.models.map((model, index) => {
                                const uses = modelUses(shown, model.id);
                                const age = priceAgeDays(model.priceCheckedAt);
                                const latest = latestMeasurements(measurements, model.id);
                                const existing = active?.models.some(m => m.id === model.id) ?? false;
                                return (
                                    <tr key={index} className={cn("border-b border-neutral-100 align-top dark:border-neutral-800/60", model.retired && "opacity-60")}>
                                        <td className="px-3 py-2">
                                            {editing && !existing
                                                ? <input className={cn(inputClass, "w-44 font-mono")} value={model.id} onChange={e => patchModel(index, { id: e.target.value.trim() })} aria-label={t("models.columns.model")} />
                                                : <span className="font-mono font-semibold text-neutral-900 dark:text-neutral-100">{model.id}</span>}
                                        </td>
                                        <td className="px-3 py-2">
                                            {editing
                                                ? <select className={cn(inputClass, "w-28")} value={model.provider} onChange={e => patchModel(index, { provider: e.target.value })} aria-label={t("models.columns.provider")}>
                                                    {providerIds(shown).map(provider => <option key={provider} value={provider}>{provider}</option>)}
                                                </select>
                                                : model.provider}
                                        </td>
                                        <td className="px-3 py-2">
                                            {editing
                                                ? <select className={cn(inputClass, "w-32")} value={model.tier} onChange={e => patchModel(index, { tier: e.target.value })} aria-label={t("models.columns.tier")}>
                                                    {CATALOG_TIERS.map(tier => <option key={tier} value={tier}>{t(`tiers.${tier}`)}</option>)}
                                                </select>
                                                : t(`tiers.${model.tier}`)}
                                        </td>
                                        {(["costInPer1k", "costCachedInPer1k", "costCacheWritePer1k", "costOutPer1k"] as const).map(field => (
                                            <td key={field} className="px-3 py-2 tabular-nums">
                                                {editing
                                                    ? <input type="number" min="0" step="any" className={cn(inputClass, "w-20")} value={perMillion(model[field]) ?? ""} onChange={e => setPrice(index, field, e.target.value)} aria-label={`${model.id} ${field}`} />
                                                    : model[field] == null ? "—" : `$${perMillion(model[field])}`}
                                            </td>
                                        ))}
                                        <td className="px-3 py-2">
                                            <PriceScheduleCell schedule={model.priceSchedule} editing={editing} onChange={priceSchedule => patchModel(index, { priceSchedule })} />
                                        </td>
                                        <td className="px-3 py-2 tabular-nums">
                                            {editing
                                                ? <input type="number" min="1" step="1" className={cn(inputClass, "w-24")} value={model.maxContextTokens} onChange={e => patchModel(index, { maxContextTokens: Math.max(1, Math.trunc(Number(e.target.value) || 1)) })} aria-label={t("models.columns.context")} />
                                                : model.maxContextTokens.toLocaleString()}
                                        </td>
                                        <td className="px-3 py-2">
                                            <input type="checkbox" checked={model.supportsTools} disabled={!editing} onChange={e => patchModel(index, { supportsTools: e.target.checked })} aria-label={t("models.columns.tools")} />
                                        </td>
                                        <td className="px-3 py-2">
                                            <ParamProfileCell model={model} editing={editing} onChange={params => patchModel(index, { params })} />
                                        </td>
                                        <td className="px-3 py-2">
                                            {editing
                                                ? <input className={cn(inputClass, "w-44")} value={model.priceSourceUrl ?? ""} onChange={e => patchModel(index, { priceSourceUrl: e.target.value.trim() })} placeholder="https://" aria-label={t("models.columns.source")} />
                                                : model.priceSourceUrl
                                                    ? <a className="text-indigo-600 underline dark:text-indigo-400" href={model.priceSourceUrl} target="_blank" rel="noreferrer">{t("models.sourceLink")}</a>
                                                    : "—"}
                                        </td>
                                        <td className="px-3 py-2">
                                            {editing
                                                ? <input type="date" className={cn(inputClass, "w-32")} value={model.priceCheckedAt ?? ""} onChange={e => patchModel(index, { priceCheckedAt: e.target.value })} aria-label={t("models.columns.checked")} />
                                                : <span>{model.priceCheckedAt ?? "—"}</span>}
                                            {age != null && age > PRICE_STALE_DAYS && !model.retired && (
                                                <span className="mt-1 block text-[11px] font-medium text-amber-600 dark:text-amber-400">{t("models.stalePrice", { days: age })}</span>
                                            )}
                                        </td>
                                        <td className="px-3 py-2">
                                            {editing
                                                ? <input type="date" className={cn(inputClass, "w-32")} value={model.retiresAt ?? ""} onChange={e => patchModel(index, { retiresAt: e.target.value })} aria-label={t("models.columns.retiresAt")} />
                                                : model.retiresAt ?? "—"}
                                        </td>
                                        <td className="px-3 py-2">
                                            {Object.values(latest).length === 0 ? "—" : Object.values(latest).map(row => (
                                                <span key={row.bench} className="block whitespace-nowrap">{t(`benches.${row.bench}`)}: {row.pass}/{row.n}</span>
                                            ))}
                                        </td>
                                        <td className="px-3 py-2 text-neutral-500 dark:text-neutral-400">
                                            {uses.length === 0 ? "—" : uses.map(use => {
                                                const [kind, name] = use.split(":");
                                                return <span key={use} className="block whitespace-nowrap">{t(`${kind}.${name}.label`)}</span>;
                                            })}
                                        </td>
                                        <td className="px-3 py-2">
                                            <input type="checkbox" checked={Boolean(model.retired)} disabled={!editing} onChange={e => patchModel(index, { retired: e.target.checked })} aria-label={t("models.columns.retired")} />
                                        </td>
                                        {editing && (
                                            <td className="px-3 py-2">
                                                {!existing && (
                                                    <button className={iconButton} onClick={() => removeModel(index)} aria-label={t("actions.remove")}><Trash2 size={14} /></button>
                                                )}
                                            </td>
                                        )}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                    <div className="flex items-center justify-between gap-3 px-3 py-3">
                        <p className="text-[11px] text-neutral-500 dark:text-neutral-400">{t("models.priceNote")}</p>
                        {editing && <button className={secondaryButton} onClick={addModel}><Plus size={14} />{t("actions.addModel")}</button>}
                    </div>
                </div>
            )}

            {tab === "routing" && (
                <div className="space-y-6">
                    {(["chains", "roles"] as const).map(kind => (
                        <section key={kind} className="space-y-3">
                            <div>
                                <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">{t(`routing.${kind}Title`)}</h2>
                                <p className="text-xs text-neutral-500 dark:text-neutral-400">{t(`routing.${kind}Hint`)}</p>
                            </div>
                            <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
                                {(kind === "chains" ? CATALOG_TASKS : CATALOG_ROLES).map(name => (
                                    <OrderedList
                                        key={name}
                                        title={t(`${kind}.${name}.label`)}
                                        description={t(`${kind}.${name}.description`)}
                                        list={shown[kind]?.[name] ?? []}
                                        addable={editing ? addableModels(shown, kind, name) : []}
                                        editing={editing}
                                        onChange={list => setList(kind, name, list)}
                                    />
                                ))}
                            </div>
                        </section>
                    ))}
                </div>
            )}

            {tab === "media" && (
                <div className="space-y-6">
                    {MEDIA_KINDS.map(kind => (
                        <section key={kind} className="space-y-3">
                            <div>
                                <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">{t(`media.${kind}.title`)}</h2>
                                <p className="text-xs text-neutral-500 dark:text-neutral-400">{t(`media.${kind}.hint`)}</p>
                            </div>
                            <div className={cn(cardClass, "overflow-x-auto")}>
                                <table className="w-full min-w-[720px] text-left text-xs">
                                    <thead className="border-b border-neutral-200 text-[11px] uppercase tracking-wide text-neutral-500 dark:border-neutral-800">
                                        <tr>
                                            <th className="px-3 py-2 font-medium">{t("models.columns.model")}</th>
                                            <th className="px-3 py-2 font-medium">{t("models.columns.provider")}</th>
                                            <th className="px-3 py-2 font-medium">{t(`media.${kind}.price`)}</th>
                                            {kind === "embedding" && <th className="px-3 py-2 font-medium">{t("media.embedding.dimensions")}</th>}
                                            {kind === "transcription" && <th className="px-3 py-2 font-medium">{t("models.columns.params")}</th>}
                                            <th className="px-3 py-2 font-medium">{t("models.columns.source")}</th>
                                            <th className="px-3 py-2 font-medium">{t("models.columns.checked")}</th>
                                            <th className="px-3 py-2 font-medium">{t("models.columns.retiresAt")}</th>
                                            {kind === "transcription" && editing && <th className="px-3 py-2" />}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {shown.media[kind].map((model, index) => {
                                            const age = priceAgeDays(model.priceCheckedAt);
                                            // Audio is priced per minute; embeddings per million tokens (stored per 1k).
                                            const price = kind === "transcription" ? model.costPerMinuteUsd : perMillion(model.costPer1kTokens);
                                            return (
                                                <tr key={index} className="border-b border-neutral-100 align-top dark:border-neutral-800/60">
                                                    <td className="px-3 py-2">
                                                        {editing && kind === "transcription" && !active?.media.transcription.some(m => m.id === model.id)
                                                            ? <input className={cn(inputClass, "w-44 font-mono")} value={model.id} onChange={e => patchMedia(kind, index, { id: e.target.value.trim() })} aria-label={t("models.columns.model")} />
                                                            : <span className="font-mono font-semibold text-neutral-900 dark:text-neutral-100">{model.id}</span>}
                                                        {index === 0 && <span className="ml-2 rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">{t("media.inUse")}</span>}
                                                    </td>
                                                    <td className="px-3 py-2">
                                                        {editing && kind === "transcription"
                                                            ? <select className={cn(inputClass, "w-28")} value={model.provider} onChange={e => patchMedia(kind, index, { provider: e.target.value })} aria-label={t("models.columns.provider")}>
                                                                {["openai", ...(shown.providers ?? []).map(p => p.id)].map(provider => <option key={provider} value={provider}>{provider}</option>)}
                                                            </select>
                                                            : model.provider}
                                                    </td>
                                                    <td className="px-3 py-2 tabular-nums">
                                                        {editing
                                                            ? <input type="number" min="0" step="any" className={cn(inputClass, "w-24")} value={price ?? ""} aria-label={`${model.id} ${t(`media.${kind}.price`)}`}
                                                                onChange={e => patchMedia(kind, index, kind === "transcription"
                                                                    ? { costPerMinuteUsd: parseAmount(e.target.value) }
                                                                    : { costPer1kTokens: per1kFromMillion(e.target.value) })} />
                                                            : price == null ? "—" : `$${price}`}
                                                    </td>
                                                    {kind === "embedding" && <td className="px-3 py-2 tabular-nums">{model.dimensions ?? "—"}</td>}
                                                    {kind === "transcription" && (
                                                        <td className="px-3 py-2">
                                                            <TranscriptionProfileCell params={model.params} editing={editing} onChange={params => patchMedia(kind, index, { params })} />
                                                        </td>
                                                    )}
                                                    <td className="px-3 py-2">
                                                        {editing
                                                            ? <input className={cn(inputClass, "w-56")} value={model.priceSourceUrl ?? ""} onChange={e => patchMedia(kind, index, { priceSourceUrl: e.target.value.trim() })} placeholder="https://" aria-label={t("models.columns.source")} />
                                                            : model.priceSourceUrl
                                                                ? <a className="text-indigo-600 underline dark:text-indigo-400" href={model.priceSourceUrl} target="_blank" rel="noreferrer">{t("models.sourceLink")}</a>
                                                                : "—"}
                                                    </td>
                                                    <td className="px-3 py-2">
                                                        {editing
                                                            ? <input type="date" className={cn(inputClass, "w-32")} value={model.priceCheckedAt ?? ""} onChange={e => patchMedia(kind, index, { priceCheckedAt: e.target.value })} aria-label={t("models.columns.checked")} />
                                                            : <span>{model.priceCheckedAt ?? "—"}</span>}
                                                        {age != null && age > PRICE_STALE_DAYS && (
                                                            <span className="mt-1 block text-[11px] font-medium text-amber-600 dark:text-amber-400">{t("models.stalePrice", { days: age })}</span>
                                                        )}
                                                    </td>
                                                    <td className="px-3 py-2">
                                                        {editing
                                                            ? <input type="date" className={cn(inputClass, "w-32")} value={model.retiresAt ?? ""} onChange={e => patchMedia(kind, index, { retiresAt: e.target.value })} aria-label={t("models.columns.retiresAt")} />
                                                            : model.retiresAt ?? "—"}
                                                    </td>
                                                    {kind === "transcription" && editing && (
                                                        <td className="whitespace-nowrap px-3 py-2">
                                                            <button className={iconButton} disabled={index === 0} onClick={() => setTranscription(list => moveItem(list, index, -1))} aria-label={t("routing.moveUp", { model: model.id })}><ArrowUp size={13} /></button>
                                                            <button className={iconButton} disabled={shown.media.transcription.length < 2} onClick={() => setTranscription(list => list.filter((_, i) => i !== index))} aria-label={t("routing.removeFrom", { model: model.id })}><Trash2 size={13} /></button>
                                                        </td>
                                                    )}
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                                <div className="flex items-center justify-between gap-3 px-3 py-3">
                                    <p className="text-[11px] text-neutral-500 dark:text-neutral-400">{t(`media.${kind}.note`)}</p>
                                    {kind === "transcription" && editing && (
                                        <button className={secondaryButton} onClick={() => setTranscription(list => [...list, { id: "", provider: "openai", params: { responseFormat: "json", languageParam: "language" } }])}>
                                            <Plus size={14} />{t("actions.addModel")}
                                        </button>
                                    )}
                                </div>
                            </div>
                        </section>
                    ))}
                    <section className="space-y-3">
                        <div>
                            <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">{t("media.image.title")}</h2>
                            <p className="text-xs text-neutral-500 dark:text-neutral-400">{t("media.image.hint")}</p>
                        </div>
                        <div className={cn(cardClass, "overflow-x-auto")}>
                            <table className="w-full min-w-[420px] text-left text-xs">
                                <thead className="border-b border-neutral-200 text-[11px] uppercase tracking-wide text-neutral-500 dark:border-neutral-800">
                                    <tr>
                                        <th className="px-3 py-2 font-medium">{t("models.columns.model")}</th>
                                        <th className="px-3 py-2 font-medium">{t("media.image.price")}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {visionModels(shown).map(id => (
                                        <tr key={id} className="border-b border-neutral-100 dark:border-neutral-800/60">
                                            <td className="px-3 py-2 font-mono font-semibold text-neutral-900 dark:text-neutral-100">{id}</td>
                                            <td className="px-3 py-2 tabular-nums">
                                                {editing
                                                    ? <input type="number" min="0" step="any" className={cn(inputClass, "w-28")} value={shown.media.imageCostUsd[id] ?? ""} onChange={e => setImageCost(id, e.target.value)} aria-label={`${id} ${t("media.image.price")}`} />
                                                    : shown.media.imageCostUsd[id] == null
                                                        ? <span className="font-medium text-red-600">{t("media.image.missing")}</span>
                                                        : `$${shown.media.imageCostUsd[id]}`}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                            <p className="px-3 py-3 text-[11px] text-neutral-500 dark:text-neutral-400">{t("media.image.note")}</p>
                        </div>
                    </section>
                </div>
            )}

            {tab === "providers" && (
                <div className="space-y-6">
                    <section className="space-y-3">
                        <div>
                            <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">{t("providers.builtInTitle")}</h2>
                            <p className="text-xs text-neutral-500 dark:text-neutral-400">{t("providers.builtInHint")}</p>
                        </div>
                        <div className={cn(cardClass, "flex flex-wrap gap-2 p-4")}>
                            {CATALOG_PROVIDERS.map(provider => (
                                <span key={provider} className={cn("rounded-full px-2.5 py-1 text-xs font-medium",
                                    keys[apiKeyField(provider)] ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400" : "bg-neutral-100 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400")}>
                                    {provider} · {keys[apiKeyField(provider)] ? t("providers.keyConfigured") : t("providers.keyMissing")}
                                </span>
                            ))}
                        </div>
                    </section>
                    <section className="space-y-3">
                        <div>
                            <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">{t("providers.customTitle")}</h2>
                            <p className="text-xs text-neutral-500 dark:text-neutral-400">{t("providers.customHint")}</p>
                        </div>
                        <div className={cn(cardClass, "overflow-x-auto")}>
                            <table className="w-full min-w-[900px] text-left text-xs">
                                <thead className="border-b border-neutral-200 text-[11px] uppercase tracking-wide text-neutral-500 dark:border-neutral-800">
                                    <tr>
                                        {["id", "label", "baseUrl", "uses", "key"].map(column => (
                                            <th key={column} className="px-3 py-2 font-medium">{t(`providers.columns.${column}`)}</th>
                                        ))}
                                        {editing && <th className="px-3 py-2" />}
                                    </tr>
                                </thead>
                                <tbody>
                                    {(shown.providers ?? []).length === 0 && <tr><td colSpan={6} className="px-3 py-6 text-center text-neutral-500">{t("providers.empty")}</td></tr>}
                                    {(shown.providers ?? []).map((provider, index) => {
                                        const published = active?.providers?.some(p => p.id === provider.id) ?? false;
                                        const uses = providerUseCount(shown, provider.id);
                                        const validId = CUSTOM_PROVIDER_ID_RE.test(provider.id) && !isBuiltInProvider(provider.id);
                                        return (
                                            <tr key={index} className="border-b border-neutral-100 align-top dark:border-neutral-800/60">
                                                <td className="px-3 py-2">
                                                    {editing && !published && uses === 0
                                                        ? <input className={cn(inputClass, "w-32 font-mono", !validId && provider.id && "border-red-400")} value={provider.id} placeholder="groq"
                                                            onChange={e => setProviders(list => list.map((p, i) => (i === index ? { ...p, id: e.target.value.trim().toLowerCase() } : p)))} aria-label={t("providers.columns.id")} />
                                                        : <span className="font-mono font-semibold text-neutral-900 dark:text-neutral-100">{provider.id}</span>}
                                                </td>
                                                <td className="px-3 py-2">
                                                    {editing
                                                        ? <input className={cn(inputClass, "w-40")} value={provider.label} onChange={e => setProviders(list => list.map((p, i) => (i === index ? { ...p, label: e.target.value } : p)))} aria-label={t("providers.columns.label")} />
                                                        : provider.label}
                                                </td>
                                                <td className="px-3 py-2">
                                                    {editing
                                                        ? <input className={cn(inputClass, "w-80 font-mono")} value={provider.baseUrl} placeholder="https://api.example.com/v1" onChange={e => setProviders(list => list.map((p, i) => (i === index ? { ...p, baseUrl: e.target.value.trim() } : p)))} aria-label={t("providers.columns.baseUrl")} />
                                                        : <span className="break-all font-mono">{provider.baseUrl}</span>}
                                                </td>
                                                <td className="px-3 py-2 tabular-nums">{uses}</td>
                                                <td className="px-3 py-2">
                                                    <span className={cn("mb-1 block text-[11px] font-medium", keys[apiKeyField(provider.id)] ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400")}>
                                                        {keys[apiKeyField(provider.id)] ? `${t("providers.keyConfigured")} ${keys[apiKeyField(provider.id)]}` : t("providers.keyMissing")}
                                                    </span>
                                                    {validId && (
                                                        <div className="flex items-center gap-2">
                                                            <input type="password" autoComplete="new-password" className={cn(inputClass, "w-48 font-mono")} value={keyDrafts[provider.id] ?? ""} placeholder={t("providers.keyPlaceholder")}
                                                                onChange={e => setKeyDrafts(prev => ({ ...prev, [provider.id]: e.target.value }))} aria-label={`${provider.id} ${t("providers.columns.key")}`} />
                                                            <button className={secondaryButton} disabled={busy || !(keyDrafts[provider.id] ?? "").trim()} onClick={() => saveKey(provider.id)}>{t("providers.saveKey")}</button>
                                                        </div>
                                                    )}
                                                </td>
                                                {editing && (
                                                    <td className="px-3 py-2">
                                                        <button className={iconButton} disabled={uses > 0} onClick={() => setProviders(list => list.filter((_, i) => i !== index))} aria-label={t("actions.remove")}><Trash2 size={14} /></button>
                                                    </td>
                                                )}
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                            <div className="flex items-center justify-between gap-3 px-3 py-3">
                                <p className="text-[11px] text-neutral-500 dark:text-neutral-400">{t("providers.keyNote")}</p>
                                {editing && <button className={secondaryButton} onClick={() => setProviders(list => [...list, { id: "", label: "", baseUrl: "" }])}><Plus size={14} />{t("providers.add")}</button>}
                            </div>
                        </div>
                    </section>
                </div>
            )}

            {tab === "watch" && (
                <div className="space-y-5">
                    <div className={cn(cardClass, "flex flex-wrap items-center gap-3 p-4")}>
                        <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">{t("watch.title")}</p>
                            <p className="text-xs text-neutral-500 dark:text-neutral-400">
                                {watch ? t("watch.checkedAt", { date: new Date(watch.checkedAt).toLocaleString(), version: watch.catalogVersion }) : t("watch.never")}
                            </p>
                        </div>
                        <button className={secondaryButton} disabled={busy} onClick={runWatch}><RefreshCw size={14} />{t("watch.runNow")}</button>
                    </div>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400">{t("watch.hint")}</p>
                    {watch && (
                        <>
                            <div className={cn(cardClass, "flex flex-wrap gap-2 p-4")}>
                                {watch.providers.length === 0 && <span className="text-xs text-neutral-500">{t("watch.noProviders")}</span>}
                                {watch.providers.map(provider => (
                                    <span key={provider.provider} className={cn("rounded-full px-2.5 py-1 text-xs font-medium",
                                        provider.ok ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400" : "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400")}>
                                        {provider.provider} · {provider.ok ? t("watch.listed", { count: provider.listed }) : t("watch.listFailed", { error: provider.error ?? "?" })}
                                    </span>
                                ))}
                            </div>
                            <WatchSection title={t("watch.missing.title")} hint={t("watch.missing.hint")} empty={t("watch.missing.empty")} tone="red"
                                rows={watch.missing.map(row => ({ key: row.model, main: row.model, detail: `${row.provider} · ${row.uses.join(", ")}` }))} />
                            <WatchSection title={t("watch.retiring.title")} hint={t("watch.retiring.hint")} empty={t("watch.retiring.empty")} tone="red"
                                rows={watch.retiring.map(row => ({ key: row.model, main: row.model, detail: row.days >= 0 ? t("watch.retiring.inDays", { date: row.retiresAt, days: row.days }) : t("watch.retiring.past", { date: row.retiresAt }) }))} />
                            <WatchSection title={t("watch.stale.title")} hint={t("watch.stale.hint")} empty={t("watch.stale.empty")} tone="amber"
                                rows={watch.stalePrices.map(row => ({ key: row.model, main: row.model, detail: row.days == null ? t("watch.stale.noDate") : t("models.stalePrice", { days: row.days }) }))} />
                            <WatchSection title={t("watch.candidates.title")} hint={t("watch.candidates.hint")} empty={t("watch.candidates.empty")} tone="neutral"
                                rows={watch.candidates.map(row => ({ key: `${row.provider}:${row.model}`, main: row.model, detail: `${row.provider} · ${row.needsProfile ? t("watch.candidates.needsProfile") : t("watch.candidates.knownFamily")}` }))}
                                footer={watch.candidatesOmitted > 0 ? t("watch.candidates.omitted", { count: watch.candidatesOmitted }) : undefined} />
                        </>
                    )}
                </div>
            )}

            {tab === "history" && (
                <div className={cn(cardClass, "overflow-x-auto")}>
                    <table className="w-full min-w-[760px] text-left text-xs">
                        <thead className="border-b border-neutral-200 text-[11px] uppercase tracking-wide text-neutral-500 dark:border-neutral-800">
                            <tr>
                                {["version", "status", "reason", "created", "published", "action"].map(column => (
                                    <th key={column} className="px-3 py-2 font-medium">{t(`history.columns.${column}`)}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {versions.length === 0 && <tr><td colSpan={6} className="px-3 py-6 text-center text-neutral-500">{t("history.empty")}</td></tr>}
                            {versions.map(row => (
                                <tr key={row.version} className="border-b border-neutral-100 align-top dark:border-neutral-800/60">
                                    <td className="px-3 py-2 font-semibold tabular-nums">
                                        {row.version}
                                        {row.parent_version != null && <span className="ml-1 font-normal text-neutral-400">← {row.parent_version}</span>}
                                    </td>
                                    <td className="px-3 py-2">
                                        {t(`history.status.${row.status}`)}
                                        {row.validation?.unmeasured && <span className="ml-2 rounded bg-red-100 px-1.5 py-0.5 text-[11px] font-semibold text-red-700 dark:bg-red-500/15 dark:text-red-400">{t("history.unmeasured")}</span>}
                                    </td>
                                    <td className="max-w-md px-3 py-2 text-neutral-600 dark:text-neutral-300">{row.reason}</td>
                                    <td className="whitespace-nowrap px-3 py-2">{new Date(row.created_at).toLocaleString()}</td>
                                    <td className="whitespace-nowrap px-3 py-2">{row.published_at ? new Date(row.published_at).toLocaleString() : "—"}</td>
                                    <td className="px-3 py-2">
                                        {row.status === "superseded" && (restoring === row.version ? (
                                            <div className="flex items-center gap-2">
                                                <input className={cn(inputClass, "w-48")} value={restoreReason} onChange={e => setRestoreReason(e.target.value)} placeholder={t("history.restoreReason")} aria-label={t("history.restoreReason")} />
                                                <button className={primaryButton} disabled={busy || !restoreReason.trim()} onClick={() => restore(row.version)}>{t("actions.confirm")}</button>
                                                <button className={iconButton} onClick={() => { setRestoring(null); setRestoreReason(""); }} aria-label={t("actions.dismiss")}><X size={14} /></button>
                                            </div>
                                        ) : (
                                            <button className={secondaryButton} disabled={busy} onClick={() => setRestoring(row.version)}><RotateCcw size={14} />{t("actions.restore")}</button>
                                        ))}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {tab === "measurements" && (
                <div className={cn(cardClass, "overflow-x-auto")}>
                    <table className="w-full min-w-[720px] text-left text-xs">
                        <thead className="border-b border-neutral-200 text-[11px] uppercase tracking-wide text-neutral-500 dark:border-neutral-800">
                            <tr>
                                {["model", "bench", "result", "rate", "costPerCase", "version", "measured"].map(column => (
                                    <th key={column} className="px-3 py-2 font-medium">{t(`measurements.columns.${column}`)}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {measurements.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-neutral-500">{t("measurements.empty")}</td></tr>}
                            {measurements.map(row => (
                                <tr key={row.id} className="border-b border-neutral-100 dark:border-neutral-800/60">
                                    <td className="px-3 py-2 font-mono">{row.model_id}</td>
                                    <td className="px-3 py-2">{t(`benches.${row.bench}`)}</td>
                                    <td className="px-3 py-2 tabular-nums">{row.pass}/{row.n}</td>
                                    <td className="px-3 py-2 tabular-nums">{(Number(row.pass_rate) * 100).toFixed(1)}%</td>
                                    <td className="px-3 py-2 tabular-nums">{row.cost_per_case_usd == null ? "—" : `$${Number(row.cost_per_case_usd).toFixed(4)}`}</td>
                                    <td className="px-3 py-2 tabular-nums">{row.catalog_version ?? "—"}</td>
                                    <td className="whitespace-nowrap px-3 py-2">{new Date(row.measured_at).toLocaleString()}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    <p className="px-3 py-3 text-[11px] text-neutral-500 dark:text-neutral-400">{t("measurements.note")}</p>
                </div>
            )}
        </div>
    );
}

/** Time-of-day pricing of a model: none, or a multiplier outside the peak windows (UTC). */
function PriceScheduleCell({ schedule, editing, onChange }: { schedule: PriceSchedule | undefined; editing: boolean; onChange: (schedule: PriceSchedule | undefined) => void }) {
    const t = useTranslations("aiCatalog");
    const dayLabel = (days: number[]) => {
        const preset = daysPreset(days);
        return preset === "custom" ? days.join(",") : t(`schedule.days.${preset}`);
    };
    if (!editing) {
        if (!schedule) return <span className="text-neutral-500 dark:text-neutral-400">—</span>;
        return (
            <span className="block space-y-0.5">
                <span className="block font-medium">{t("schedule.summary", { multiplier: schedule.offPeakMultiplier })}</span>
                {schedule.peakUtc.map((w, i) => (
                    <span key={i} className="block whitespace-nowrap text-[11px] text-neutral-500">{t("schedule.window", { days: dayLabel(w.days), from: w.from, to: w.to })}</span>
                ))}
            </span>
        );
    }
    const setWindow = (index: number, patch: Partial<PriceSchedule["peakUtc"][number]>) =>
        schedule && onChange({ ...schedule, peakUtc: schedule.peakUtc.map((w, i) => (i === index ? { ...w, ...patch } : w)) });
    return (
        <div className="w-56 space-y-1">
            <label className="flex items-center gap-1.5 text-[11px] text-neutral-600 dark:text-neutral-300">
                <input type="checkbox" checked={Boolean(schedule)} onChange={e => onChange(e.target.checked ? defaultPriceSchedule() : undefined)} />
                {t("schedule.enable")}
            </label>
            {schedule && (
                <>
                    <label className="flex items-center gap-1.5 text-[11px] text-neutral-600 dark:text-neutral-300">
                        {t("schedule.multiplier")}
                        <input type="number" min="0.01" max="1" step="0.05" className={cn(inputClass, "w-16")} value={schedule.offPeakMultiplier}
                            onChange={e => onChange({ ...schedule, offPeakMultiplier: Number(e.target.value) || 0 })} aria-label={t("schedule.multiplier")} />
                    </label>
                    <p className="text-[11px] text-neutral-500 dark:text-neutral-400">{t("schedule.peakTitle")}</p>
                    {schedule.peakUtc.map((w, i) => (
                        <div key={i} className="flex items-center gap-1">
                            <select className={cn(inputClass, "w-20")} value={daysPreset(w.days)} aria-label={t("schedule.daysLabel")}
                                onChange={e => setWindow(i, { days: e.target.value === "everyDay" ? [...EVERY_DAY] : [...WEEKDAYS] })}>
                                <option value="weekdays">{t("schedule.days.weekdays")}</option>
                                <option value="everyDay">{t("schedule.days.everyDay")}</option>
                                {daysPreset(w.days) === "custom" && <option value="custom">{w.days.join(",")}</option>}
                            </select>
                            <input type="time" className={cn(inputClass, "w-[4.75rem]")} value={w.from} onChange={e => setWindow(i, { from: e.target.value })} aria-label={t("schedule.from")} />
                            <input type="time" className={cn(inputClass, "w-[4.75rem]")} value={w.to} onChange={e => setWindow(i, { to: e.target.value })} aria-label={t("schedule.to")} />
                            <button className={iconButton} disabled={schedule.peakUtc.length < 2} onClick={() => onChange({ ...schedule, peakUtc: schedule.peakUtc.filter((_, j) => j !== i) })} aria-label={t("actions.remove")}><X size={12} /></button>
                        </div>
                    ))}
                    <button className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400" onClick={() => onChange({ ...schedule, peakUtc: [...schedule.peakUtc, { days: [...WEEKDAYS], from: "06:00", to: "10:00" }] })}>
                        {t("schedule.addWindow")}
                    </button>
                </>
            )}
        </div>
    );
}

function WatchSection({ title, hint, empty, tone, rows, footer }: {
    title: string;
    hint: string;
    empty: string;
    tone: "red" | "amber" | "neutral";
    rows: Array<{ key: string; main: string; detail: string }>;
    footer?: string;
}) {
    const toneClass = rows.length === 0 ? "text-neutral-900 dark:text-neutral-100"
        : tone === "red" ? "text-red-700 dark:text-red-400" : tone === "amber" ? "text-amber-700 dark:text-amber-400" : "text-neutral-900 dark:text-neutral-100";
    return (
        <section className={cn(cardClass, "p-4")}>
            <h2 className={cn("text-sm font-semibold", toneClass)}>{title}{rows.length > 0 && ` (${rows.length})`}</h2>
            <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">{hint}</p>
            {rows.length === 0
                ? <p className="mt-3 text-xs text-neutral-500 dark:text-neutral-400">{empty}</p>
                : (
                    <ul className="mt-3 space-y-1.5">
                        {rows.map(row => (
                            <li key={row.key} className="flex flex-wrap items-baseline gap-x-3 rounded-lg bg-neutral-50 px-2 py-1.5 text-xs dark:bg-neutral-800/60">
                                <span className="font-mono font-semibold text-neutral-900 dark:text-neutral-100">{row.main}</span>
                                <span className="text-neutral-500 dark:text-neutral-400">{row.detail}</span>
                            </li>
                        ))}
                    </ul>
                )}
            {footer && <p className="mt-2 text-[11px] text-neutral-500 dark:text-neutral-400">{footer}</p>}
        </section>
    );
}

/** The request profile of a chat model: the family's (automatic) or a declared one. */
function ParamProfileCell({ model, editing, onChange }: { model: CatalogModel; editing: boolean; onChange: (params: CatalogModel["params"]) => void }) {
    const t = useTranslations("aiCatalog");
    const options = paramOptionsFor(model.provider);
    const builtIn = isBuiltInProvider(model.provider);
    const params = model.params;
    if (!editing) {
        if (!params) return <span className="text-neutral-500 dark:text-neutral-400">{t("params.auto")}</span>;
        return (
            <span className="block space-y-0.5">
                <span className="block font-medium">{t("params.custom")}</span>
                {params.maxTokensParam && <span className="block font-mono text-[11px] text-neutral-500">{params.maxTokensParam}</span>}
                <span className="block text-[11px] text-neutral-500">{t(`params.reasoning.${params.reasoning}`)}</span>
                {!params.sampling && <span className="block text-[11px] text-neutral-500">{t("params.noSampling")}</span>}
            </span>
        );
    }
    return (
        <div className="w-44 space-y-1">
            {/* A declared provider has no family: its models are always declared. */}
            {builtIn && (
                <select className={inputClass} value={params ? "custom" : "auto"} aria-label={`${model.id} ${t("models.columns.params")}`}
                    onChange={e => onChange(e.target.value === "custom" ? defaultParamProfile(model.provider) : undefined)}>
                    <option value="auto">{t("params.auto")}</option>
                    <option value="custom">{t("params.custom")}</option>
                </select>
            )}
            {params && options && (
                <>
                    {options.maxTokensParam.length > 0 && (
                        <select className={inputClass} value={params.maxTokensParam ?? options.maxTokensParam[0]} aria-label={t("params.maxTokens")}
                            onChange={e => onChange({ ...params, maxTokensParam: e.target.value as MaxTokensParam })}>
                            {options.maxTokensParam.map(option => <option key={option} value={option}>{option}</option>)}
                        </select>
                    )}
                    <select className={inputClass} value={params.reasoning} aria-label={t("params.reasoningLabel")}
                        onChange={e => onChange({ ...params, reasoning: e.target.value as ReasoningControl })}>
                        {options.reasoning.map(option => <option key={option} value={option}>{t(`params.reasoning.${option}`)}</option>)}
                    </select>
                    {!options.samplingFixed && (
                        <label className="flex items-center gap-1.5 text-[11px] text-neutral-600 dark:text-neutral-300">
                            <input type="checkbox" checked={params.sampling} onChange={e => onChange({ ...params, sampling: e.target.checked })} />
                            {t("params.sampling")}
                        </label>
                    )}
                </>
            )}
        </div>
    );
}

/** The request profile of an audio model: the verified whisper-1 request (automatic) or a declared one. */
function TranscriptionProfileCell({ params, editing, onChange }: { params: TranscriptionParamProfile | undefined; editing: boolean; onChange: (params: TranscriptionParamProfile | undefined) => void }) {
    const t = useTranslations("aiCatalog");
    if (!editing) {
        if (!params) return <span className="text-neutral-500 dark:text-neutral-400">{t("params.auto")}</span>;
        return (
            <span className="block space-y-0.5">
                <span className="block font-medium">{t("params.custom")}</span>
                <span className="block font-mono text-[11px] text-neutral-500">{params.responseFormat}</span>
                <span className="block text-[11px] text-neutral-500">{t(`params.language.${params.languageParam}`)}</span>
            </span>
        );
    }
    return (
        <div className="w-44 space-y-1">
            <select className={inputClass} value={params ? "custom" : "auto"} aria-label={t("models.columns.params")}
                onChange={e => onChange(e.target.value === "custom" ? { responseFormat: "json", languageParam: "language" } : undefined)}>
                <option value="auto">{t("params.auto")}</option>
                <option value="custom">{t("params.custom")}</option>
            </select>
            {params && (
                <>
                    <select className={inputClass} value={params.responseFormat} aria-label={t("params.responseFormat")}
                        onChange={e => onChange({ ...params, responseFormat: e.target.value as TranscriptionParamProfile["responseFormat"] })}>
                        {TRANSCRIPTION_RESPONSE_FORMATS.map(option => <option key={option} value={option}>{option}</option>)}
                    </select>
                    <select className={inputClass} value={params.languageParam} aria-label={t("params.languageLabel")}
                        onChange={e => onChange({ ...params, languageParam: e.target.value as TranscriptionParamProfile["languageParam"] })}>
                        {TRANSCRIPTION_LANGUAGE_PARAMS.map(option => <option key={option} value={option}>{t(`params.language.${option}`)}</option>)}
                    </select>
                </>
            )}
        </div>
    );
}

function OrderedList({ title, description, list, addable, editing, onChange }: {
    title: string;
    description: string;
    list: string[];
    addable: string[];
    editing: boolean;
    onChange: (list: string[]) => void;
}) {
    const t = useTranslations("aiCatalog");
    return (
        <div className={cn(cardClass, "p-4")}>
            <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">{title}</h3>
            <p className="mt-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">{description}</p>
            <ol className="mt-3 space-y-1.5">
                {list.length === 0 && <li className="text-xs text-red-600">{t("routing.emptyList")}</li>}
                {list.map((id, index) => (
                    <li key={id} className="flex items-center gap-2 rounded-lg bg-neutral-50 px-2 py-1.5 text-xs dark:bg-neutral-800/60">
                        <span className="w-4 text-right tabular-nums text-neutral-400">{index + 1}</span>
                        <span className="flex-1 truncate font-mono text-neutral-900 dark:text-neutral-100">{id}</span>
                        {index === 0 && <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">{t("routing.head")}</span>}
                        {editing && (
                            <>
                                <button className={iconButton} disabled={index === 0} onClick={() => onChange(moveItem(list, index, -1))} aria-label={t("routing.moveUp", { model: id })}><ArrowUp size={13} /></button>
                                <button className={iconButton} disabled={index === list.length - 1} onClick={() => onChange(moveItem(list, index, 1))} aria-label={t("routing.moveDown", { model: id })}><ArrowDown size={13} /></button>
                                <button className={iconButton} onClick={() => onChange(list.filter(item => item !== id))} aria-label={t("routing.removeFrom", { model: id })}><X size={13} /></button>
                            </>
                        )}
                    </li>
                ))}
            </ol>
            {editing && addable.length > 0 && (
                <select
                    className={cn(inputClass, "mt-3")}
                    value=""
                    onChange={e => { if (e.target.value) onChange([...list, e.target.value]); }}
                    aria-label={t("routing.addModel")}
                >
                    <option value="">{t("routing.addModel")}</option>
                    {addable.map(id => <option key={id} value={id}>{id}</option>)}
                </select>
            )}
        </div>
    );
}

function ValidationCard({ validation }: { validation: CatalogValidation }) {
    const t = useTranslations("aiCatalog");
    const sections: Array<{ key: "blocking" | "warnings" | "headChanges"; tone: string }> = [
        { key: "blocking", tone: "text-red-700 dark:text-red-400" },
        { key: "warnings", tone: "text-amber-700 dark:text-amber-400" },
        { key: "headChanges", tone: "text-neutral-700 dark:text-neutral-300" },
    ];
    return (
        <div className={cn(cardClass, "space-y-3 p-4")}>
            <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                {validation.valid
                    ? <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400"><CheckCircle2 size={16} />{t("validation.valid")}</span>
                    : <span className="text-red-700 dark:text-red-400">{t("validation.invalid")}</span>}
                <span className="text-xs font-normal text-neutral-500">
                    {t("validation.checkedAt", { date: new Date(validation.checkedAt).toLocaleString(), version: validation.againstVersion })}
                </span>
            </div>
            {sections.map(({ key, tone }) => validation[key].length > 0 && (
                <div key={key}>
                    <p className={cn("text-xs font-semibold", tone)}>{t(`validation.${key}`)}</p>
                    <ul className="mt-1 space-y-0.5">
                        {validation[key].map(item => <li key={item} className="break-all font-mono text-[11px] text-neutral-600 dark:text-neutral-300">{item}</li>)}
                    </ul>
                </div>
            ))}
            {validation.probes.length > 0 && (
                <div>
                    <p className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">{t("validation.probes")}</p>
                    <ul className="mt-1 space-y-0.5">
                        {validation.probes.map(probe => (
                            <li key={probe.model} className="font-mono text-[11px] text-neutral-600 dark:text-neutral-300">
                                {probe.model}: {t(`validation.probe.${probe.turn}`)}
                                {probe.tools && ` · ${t("validation.probeTools")}: ${t(`validation.probe.${probe.tools}`)}`}
                                {probe.error && ` · ${probe.error}`}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </div>
    );
}
