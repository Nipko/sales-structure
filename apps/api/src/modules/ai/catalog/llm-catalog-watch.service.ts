import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { RedisService } from '../../redis/redis.service';
import { CronLockService } from '../../redis/cron-lock.service';
import { LlmKeyService } from '../../settings/llm-key.service';
import { LlmProviderHealthService } from '../health/llm-provider-health.service';
import { normalizedBaseUrl } from '../providers/custom-provider';
import { activeLlmCatalog, catalogProviderIds, customProvider } from '../router/llm-catalog';
import { buildWatchReport, newCandidates, type ProviderListing, type WatchReport } from './catalog-watch';

export const LLM_CATALOG_WATCH_KEY = 'llm:catalog:watch:report';
const REPORT_TTL_SEC = 8 * 24 * 3600;
const LIST_TIMEOUT_MS = 15_000;
const DAY_SEC = 24 * 3600;

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

/**
 * Daily watch of every provider's model list (ADR-0030 §6, phase 5).
 *
 * It reads; it never edits the catalogue. What it finds goes to the panel
 * (`GET admin/llm-catalog/watch`) and, when someone has to act, to the same
 * alert channel as provider health (ADR-0026):
 * - a model in use that the provider no longer lists — before the first 404;
 * - a model whose declared retirement date is near;
 * - a model the provider lists and the catalogue does not have (once per model);
 * - prices nobody has re-checked in a month.
 */
@Injectable()
export class LlmCatalogWatchService {
    private readonly logger = new Logger(LlmCatalogWatchService.name);

    constructor(
        private readonly llmKeys: LlmKeyService,
        private readonly redis: RedisService,
        private readonly cronLock: CronLockService,
        private readonly health: LlmProviderHealthService,
    ) { }

    /** 09:17 UTC, once: API and worker share the module, so the lock picks one. */
    @Cron('17 9 * * *')
    async watchCron(): Promise<void> {
        await this.cronLock.runExclusive('llm-catalog-watch', 600, () => this.runOnce());
    }

    async latest(): Promise<WatchReport | null> {
        const raw = await this.redis.get(LLM_CATALOG_WATCH_KEY).catch(() => null);
        if (!raw) return null;
        try { return JSON.parse(raw) as WatchReport; } catch { return null; }
    }

    /** Reads every configured provider's list, stores the report and raises what needs attention. */
    async runOnce(options: { alert?: boolean } = {}): Promise<WatchReport> {
        const catalog = activeLlmCatalog();
        const listings: ProviderListing[] = [];
        for (const provider of catalogProviderIds(catalog)) {
            const key = await this.llmKeys.getKey(provider).catch(() => undefined);
            if (!key) continue;
            listings.push(await this.listModels(provider, key));
        }
        const previous = await this.latest();
        const report = buildWatchReport(catalog, listings);
        await this.redis.set(LLM_CATALOG_WATCH_KEY, JSON.stringify(report), REPORT_TTL_SEC).catch(e => this.logger.warn(`Watch report not stored: ${e?.message}`));
        this.logger.log(`Catalogue watch: ${report.missing.length} missing, ${report.retiring.length} retiring, ${report.candidates.length} candidates, ${report.stalePrices.length} stale prices`);
        if (options.alert !== false) await this.alert(report, previous).catch(e => this.logger.warn(`Watch alerts failed: ${e?.message}`));
        return report;
    }

    private async alert(report: WatchReport, previous: WatchReport | null): Promise<void> {
        for (const m of report.missing) {
            await this.health.alertCatalog(`missing:${m.model}`, 'warning',
                `Modelo ${m.model} ya no aparece en la lista de ${m.provider}`,
                `El proveedor <b>${escapeHtml(m.provider)}</b> dejó de listar <b>${escapeHtml(m.model)}</b>, que el catálogo usa en: ${escapeHtml(m.uses.join(', '))}.<br>`
                + '<b>Qué hacer:</b> en Configuración → IA avanzada → Catálogo de modelos, bajarlo o retirarlo en un borrador y publicar.',
                3 * DAY_SEC);
        }
        for (const r of report.retiring) {
            await this.health.alertCatalog(`retiring:${r.model}`, r.days <= 14 ? 'critical' : 'warning',
                r.days >= 0 ? `Modelo ${r.model} se retira en ${r.days} días` : `Modelo ${r.model} pasó su fecha de retiro`,
                `El catálogo declara que <b>${escapeHtml(r.model)}</b> se retira el <b>${escapeHtml(r.retiresAt)}</b>.<br>`
                + '<b>Qué hacer:</b> agregar su reemplazo en un borrador, validarlo y publicarlo antes de esa fecha.',
                7 * DAY_SEC);
        }
        const fresh = newCandidates(report, previous);
        if (fresh.length) {
            const day = report.checkedAt.slice(0, 10);
            const rows = fresh.slice(0, 20).map(c => `${escapeHtml(c.provider)}: <b>${escapeHtml(c.model)}</b>${c.needsProfile ? ' (hay que declarar sus parámetros)' : ''}`).join('<br>');
            await this.health.alertCatalog(`candidates:${day}`, 'info',
                `${fresh.length} modelo(s) nuevo(s) en las listas de los proveedores`,
                `${rows}${fresh.length > 20 ? `<br>… y ${fresh.length - 20} más` : ''}<br>`
                + 'No están en el catálogo y nada cambió: son candidatos para evaluar en Catálogo de modelos → Vigilancia.',
                DAY_SEC);
        }
        if (report.stalePrices.length) {
            await this.health.alertCatalog('stale_prices', 'info',
                `${report.stalePrices.length} precio(s) del catálogo sin revisar hace más de 30 días`,
                `${report.stalePrices.slice(0, 20).map(s => `<b>${escapeHtml(s.model)}</b>: ${s.priceCheckedAt ? escapeHtml(s.priceCheckedAt) : 'sin fecha'}`).join('<br>')}<br>`
                + '<b>Qué hacer:</b> revisar la página oficial de cada proveedor y actualizar precio y fecha en un borrador.',
                7 * DAY_SEC);
        }
    }

    /** The provider's own model list. Any failure is `ok: false`: it never becomes a finding. */
    async listModels(provider: string, key: string): Promise<ProviderListing> {
        let url: string;
        let headers: Record<string, string>;
        const bearer = { Authorization: `Bearer ${key}`, Accept: 'application/json' };
        switch (provider) {
            case 'openai': url = 'https://api.openai.com/v1/models'; headers = bearer; break;
            case 'xai': url = 'https://api.x.ai/v1/models'; headers = bearer; break;
            case 'deepseek': url = 'https://api.deepseek.com/models'; headers = bearer; break;
            case 'anthropic':
                url = 'https://api.anthropic.com/v1/models?limit=1000';
                headers = { 'x-api-key': key, 'anthropic-version': '2023-06-01', Accept: 'application/json' };
                break;
            case 'google':
                url = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000';
                headers = { 'x-goog-api-key': key, Accept: 'application/json' };
                break;
            default: {
                const declared = customProvider(provider);
                if (!declared) return { provider, ok: false, modelIds: [], error: 'unknown_provider' };
                url = `${normalizedBaseUrl(declared.baseUrl)}/models`;
                headers = bearer;
            }
        }
        try {
            const res = await fetch(url, { headers, signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
            if (!res.ok) return { provider, ok: false, modelIds: [], error: `http_${res.status}` };
            const json: any = await res.json();
            const rows: any[] = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : [];
            const modelIds = rows.map(row => String(row?.id ?? row?.name ?? '')).filter(Boolean);
            // An empty list from a working endpoint is more likely a shape we do not read than a provider without models.
            if (!modelIds.length) return { provider, ok: false, modelIds: [], error: 'empty_list' };
            return { provider, ok: true, modelIds };
        } catch (e: any) {
            return { provider, ok: false, modelIds: [], error: String(e?.name === 'TimeoutError' ? 'timeout' : e?.message ?? 'network_error').slice(0, 120) };
        }
    }
}
