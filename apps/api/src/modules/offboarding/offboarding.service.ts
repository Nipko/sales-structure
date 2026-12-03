import { metaGraphUrl } from '../../common/utils/meta-graph.util';
import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Queue } from 'bullmq';
import * as crypto from 'crypto';
import * as fs from 'fs';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { MediaService } from '../media/media.service';
import { BillingService } from '../billing/billing.service';
import { LockOwnershipLostError, OwnedLockLease } from '../../common/utils/owned-lock.util';
import {
    TENANT_LIFECYCLE_LOCK_TTL_SECONDS,
    tenantLifecycleLockKey,
    tenantPurgingFenceKey,
} from '../../common/utils/tenant-lifecycle.util';

interface PurgeChannelCredential {
    channelType: string;
    accountId: string;
    wabaId?: string;
    encryptedCredential: string;
}

interface PurgeExternalPlan {
    version: 1;
    capturedAt: string;
    channels: PurgeChannelCredential[];
    googleOAuthTokens: string[];
}

/**
 * Qué probó la respuesta del proveedor sobre un efecto remoto de la purga.
 *
 * `detached` y `moot` son pruebas: el proveedor confirmó que lo desenganchó, o
 * que la autorización de la que colgaba ya no existe. `stranded` es lo contrario
 * de una prueba — un error terminal que no dice si quedó enganchado, y que otro
 * intento va a repetir palabra por palabra. `retryable` es un fallo del camino
 * (timeout, 5xx, red), el único que otro intento sí puede resolver.
 */
type ProviderTeardownOutcome = 'detached' | 'moot' | 'stranded' | 'retryable';

/** Efecto remoto que sobrevive al borrado y hay que quitar a mano. */
export interface PurgeStrandedTeardown {
    effect: string;
    channelType: string;
    accountId: string;
    reason: string;
}

interface PurgeExternalProgressEntry {
    outcome: ProviderTeardownOutcome;
    reason: string;
}

@Injectable()
export class OffboardingService {
    private readonly logger = new Logger(OffboardingService.name);

    constructor(
        private prisma: PrismaService,
        private redis: RedisService,
        private eventEmitter: EventEmitter2,
        private mediaService: MediaService,
        private billing: BillingService,
        @InjectQueue('outbound-messages') private outboundQueue: Queue,
        @InjectQueue('broadcast-messages') private broadcastQueue: Queue,
        @InjectQueue('automation-jobs') private automationQueue: Queue,
        @InjectQueue('nurturing') private nurturingQueue: Queue,
        @InjectQueue('conversation-snooze') private snoozeQueue: Queue,
        @InjectQueue('inbound-messages') private inboundQueue: Queue,
        @InjectQueue('fiscal-invoice') private fiscalQueue: Queue,
        @InjectQueue('crm-sync') private crmSyncQueue: Queue,
        @InjectQueue('crm-import') private crmImportQueue: Queue,
        @InjectQueue('quality-scoring') private qualityQueue: Queue,
        @InjectQueue('agent-simulation') private simulationQueue: Queue,
        @InjectQueue('eval-gate') private evalGateQueue: Queue,
        @InjectQueue('agent-release-evaluation') private releaseEvaluationQueue: Queue,
    ) {}

    private tenantQueues(): Array<{ queue: Queue; name: string }> {
        return [
            { queue: this.outboundQueue, name: 'outbound-messages' },
            { queue: this.broadcastQueue, name: 'broadcast-messages' },
            { queue: this.automationQueue, name: 'automation-jobs' },
            { queue: this.nurturingQueue, name: 'nurturing' },
            { queue: this.snoozeQueue, name: 'conversation-snooze' },
            { queue: this.inboundQueue, name: 'inbound-messages' },
            { queue: this.fiscalQueue, name: 'fiscal-invoice' },
            { queue: this.crmSyncQueue, name: 'crm-sync' },
            { queue: this.crmImportQueue, name: 'crm-import' },
            { queue: this.qualityQueue, name: 'quality-scoring' },
            { queue: this.simulationQueue, name: 'agent-simulation' },
            { queue: this.evalGateQueue, name: 'eval-gate' },
            { queue: this.releaseEvaluationQueue, name: 'agent-release-evaluation' },
        ];
    }

    private containsTenantId(value: unknown, tenantId: string, depth = 0): boolean {
        if (!value || typeof value !== 'object' || depth > 6) return false;
        const record = value as Record<string, unknown>;
        const direct = record.tenantId ?? record.tenant_id;
        if (direct === tenantId) return true;
        for (const nested of Object.values(record)) {
            if (this.containsTenantId(nested, tenantId, depth + 1)) return true;
        }
        return false;
    }

    private async jobBelongsToTenant(job: any, queueName: string, tenantId: string): Promise<boolean> {
        if (this.containsTenantId(job?.data, tenantId)) return true;
        if (queueName !== 'fiscal-invoice' || !job?.data?.fiscalInvoiceId) return false;
        const invoice = await this.prisma.fiscalInvoice.findUnique({
            where: { id: String(job.data.fiscalInvoiceId) },
            select: { tenantId: true },
        });
        return invoice?.tenantId === tenantId;
    }

    private async fetchWithDeadline(
        url: string,
        init: RequestInit,
        timeoutMs = 10_000,
    ): Promise<Response> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        timer.unref?.();
        try {
            return await fetch(url, { ...init, signal: controller.signal });
        } catch (error) {
            if (controller.signal.aborted) {
                throw new Error(`HTTP deadline exceeded after ${timeoutMs}ms`);
            }
            throw error;
        } finally {
            clearTimeout(timer);
        }
    }

    private async withTenantLifecycleLease<T>(
        tenantId: string,
        action: string,
        work: (assertOwned: () => Promise<void>) => Promise<T>,
    ): Promise<T> {
        const lockKey = tenantLifecycleLockKey(tenantId);
        const token = await this.redis.acquireLockToken(lockKey, TENANT_LIFECYCLE_LOCK_TTL_SECONDS);
        if (!token) {
            throw new ConflictException({ error: 'tenant_lifecycle_in_progress', tenantId, action });
        }
        const lease = new OwnedLockLease(
            this.redis,
            lockKey,
            token,
            TENANT_LIFECYCLE_LOCK_TTL_SECONDS,
            this.logger,
            `Tenant lifecycle lock lost during ${action} for ${tenantId}`,
        );
        lease.start();
        try {
            await lease.assertOwned();
            if (await this.redis.get(tenantPurgingFenceKey(tenantId))) {
                throw new ConflictException({ error: 'tenant_purge_in_progress', tenantId });
            }
            return await work(() => lease.assertOwned());
        } catch (error: unknown) {
            if (error instanceof LockOwnershipLostError || lease.hasLostOwnership()) {
                throw new ConflictException({ error: 'tenant_lifecycle_lock_lost', tenantId, action });
            }
            throw error;
        } finally {
            lease.stop();
            await this.redis.releaseLockToken(lockKey, token)
                .catch((error: any) => this.logger.warn(`Could not release ${action} lifecycle lock: ${error.message}`));
        }
    }

    /**
     * Voluntary cancellation — marks subscription as cancelled but keeps
     * the tenant active until the current billing period ends.
     */
    async voluntaryCancel(tenantId: string, reason?: string): Promise<{ cancelledAt: Date; periodEnd: Date | null }> {
        return this.withTenantLifecycleLease(tenantId, 'voluntary_cancel', (assertOwned) =>
            this.voluntaryCancelLocked(tenantId, reason, assertOwned));
    }

    private async voluntaryCancelLocked(
        tenantId: string,
        reason: string | undefined,
        assertOwned: () => Promise<void>,
    ): Promise<{ cancelledAt: Date; periodEnd: Date | null }> {
        const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
        if (!tenant) throw new NotFoundException(`Tenant ${tenantId} not found`);

        const now = new Date();

        // Use the canonical billing state machine. It preserves ACTIVE access
        // through the already-paid period, atomically fences unresolved engine
        // charges and disables future scheduling. The previous duplicate path
        // wrote tenant CANCELLED first and swallowed a subscription-update
        // failure, which both cut access immediately and could leave split
        // state.
        await assertOwned();
        await this.billing.cancelSubscription(tenantId, { immediate: false, reason });

        // Audit log
        try {
            await this.prisma.auditLog.create({
                data: {
                    tenantId,
                    action: 'voluntary_cancel',
                    resource: 'offboarding',
                    details: { reason, cancelledAt: now.toISOString() },
                },
            });
        } catch (error) {
            this.logger.warn(`Failed to create audit log for voluntary cancel: ${error}`);
        }

        await Promise.all([
            this.redis.del(`tenant_plan:${tenantId}`),
            this.redis.del(`sub_status:${tenantId}`),
        ]);

        this.logger.log(`Tenant ${tenantId} voluntarily cancelled (reason: ${reason || 'none'})`);

        return {
            cancelledAt: now,
            periodEnd: tenant.currentPeriodEnd ?? null,
        };
    }

    /**
     * Admin suspension — immediately offboards the tenant.
     */
    async adminSuspend(tenantId: string, reason: string): Promise<void> {
        await this.executeOffboarding(tenantId, 'admin_suspension', reason);
    }

    /**
     * Full offboarding pipeline — each step in try/catch so failures
     * don't prevent subsequent steps from executing.
     */
    async executeOffboarding(tenantId: string, trigger: string, reason?: string): Promise<void> {
        return this.withTenantLifecycleLease(tenantId, 'offboarding', (assertOwned) =>
            this.executeOffboardingLocked(tenantId, trigger, reason, assertOwned));
    }

    private async executeOffboardingLocked(
        tenantId: string,
        trigger: string,
        reason: string | undefined,
        assertOwned: () => Promise<void>,
    ): Promise<void> {
        this.logger.log(`Starting offboarding for tenant ${tenantId} (trigger: ${trigger}, reason: ${reason || 'none'})`);

        // Step 1: Disconnect all channels
        await assertOwned();
        try {
            await this.disconnectAllChannels(tenantId);
            this.logger.log(`[Offboarding ${tenantId}] Step 1: Channels disconnected`);
        } catch (error) {
            this.logger.error(`[Offboarding ${tenantId}] Step 1 failed (channels): ${error}`);
        }

        // Step 2: Revoke all user sessions
        await assertOwned();
        try {
            await this.revokeAllSessions(tenantId);
            this.logger.log(`[Offboarding ${tenantId}] Step 2: Sessions revoked`);
        } catch (error) {
            this.logger.error(`[Offboarding ${tenantId}] Step 2 failed (sessions): ${error}`);
        }

        // Step 3: Drain tenant queues
        await assertOwned();
        try {
            await this.drainTenantQueues(tenantId);
            this.logger.log(`[Offboarding ${tenantId}] Step 3: Queues drained`);
        } catch (error) {
            this.logger.error(`[Offboarding ${tenantId}] Step 3 failed (queues): ${error}`);
        }

        // Step 4: Deactivate tenant and all users
        await assertOwned();
        try {
            await this.prisma.tenant.update({
                where: { id: tenantId },
                data: { isActive: false, subscriptionStatus: 'cancelled' },
            });
            await this.prisma.user.updateMany({
                where: { tenantId },
                data: { isActive: false },
            });
            this.logger.log(`[Offboarding ${tenantId}] Step 4: Tenant and users deactivated`);
        } catch (error) {
            this.logger.error(`[Offboarding ${tenantId}] Step 4 failed (deactivate): ${error}`);
        }

        // Step 5: Invalidate Redis caches
        try {
            const client = this.redis.getClient();
            await this.redis.del(`tenant:${tenantId}:config`);
            await this.redis.del(`tenant:${tenantId}:schema`);
            await this.redis.del(`tenant_plan:${tenantId}`);

            // Clean up booking keys for this tenant
            let cursor = '0';
            do {
                const [nextCursor, keys] = await client.scan(cursor, 'MATCH', `booking:*`, 'COUNT', 200);
                cursor = nextCursor;
                // Booking keys don't contain tenantId directly, but we clear what we can
            } while (cursor !== '0');

            // Clean up analytics keys
            cursor = '0';
            do {
                const [nextCursor, keys] = await client.scan(cursor, 'MATCH', `analytics:${tenantId}:*`, 'COUNT', 200);
                cursor = nextCursor;
                if (keys.length > 0) {
                    await client.del(...keys);
                }
            } while (cursor !== '0');

            // Clean up channel token caches
            await this.redis.del(`wa_token:${tenantId}`);
            await this.redis.del(`instagram_token:${tenantId}`);
            await this.redis.del(`messenger_token:${tenantId}`);
            await this.redis.del(`telegram_token:${tenantId}`);
            await this.redis.del(`sms_token:${tenantId}`);

            this.logger.log(`[Offboarding ${tenantId}] Step 5: Redis caches invalidated`);
        } catch (error) {
            this.logger.error(`[Offboarding ${tenantId}] Step 5 failed (cache): ${error}`);
        }

        // Step 6: Audit log
        try {
            await this.prisma.auditLog.create({
                data: {
                    tenantId,
                    action: 'tenant_offboarded',
                    resource: 'offboarding',
                    details: { trigger, reason },
                },
            });
        } catch (error) {
            this.logger.error(`[Offboarding ${tenantId}] Step 6 failed (audit): ${error}`);
        }

        // Step 7: Emit event
        try {
            this.eventEmitter.emit('tenant.offboarded', { tenantId, trigger, reason });
            this.logger.log(`[Offboarding ${tenantId}] Step 7: Event emitted`);
        } catch (error) {
            this.logger.error(`[Offboarding ${tenantId}] Step 7 failed (event): ${error}`);
        }

        this.logger.log(`Offboarding completed for tenant ${tenantId}`);
    }

    /**
     * Disconnect all active channels for a tenant.
     * Best-effort API calls for WhatsApp (Meta) and Telegram, then bulk deactivate.
     */
    async disconnectAllChannels(tenantId: string): Promise<void> {
        const accounts = await this.prisma.channelAccount.findMany({
            // Include inactive rows: normal offboarding marks the local route
            // inactive even when the remote unlink failed, recording that fact
            // in metadata.disconnected_at_provider=false.
            where: { tenantId },
        });

        if (accounts.length === 0) {
            this.logger.log(`No active channels to disconnect for tenant ${tenantId}`);
            return;
        }

        // Resolve schema_name once for the WhatsApp lookup below
        const tenant = await this.prisma.tenant.findUnique({
            where: { id: tenantId },
            select: { schemaName: true },
        });

        // Track which channels we successfully detached at the provider so the
        // reactivate path knows whether bringing is_active=true is enough or
        // whether the user has to reconnect through OAuth again.
        const providerDisconnected: Record<string, boolean> = {};

        // Best-effort: unsubscribe WhatsApp WABAs
        for (const account of accounts) {
            if (account.channelType === 'whatsapp') {
                let unsubscribed = false;
                try {
                    // The WABA id lives in the tenant schema's whatsapp_channels
                    // table, NOT in channel_accounts.metadata (the previous
                    // implementation looked there and silently no-op'd).
                    let wabaId: string | undefined;
                    if (tenant?.schemaName) {
                        const rows = await this.prisma.executeInTenantSchema<any[]>(
                            tenant.schemaName,
                            `SELECT meta_waba_id FROM whatsapp_channels WHERE phone_number_id = $1 LIMIT 1`,
                            [account.accountId],
                        );
                        wabaId = rows?.[0]?.meta_waba_id;
                    }

                    if (wabaId) {
                        const cred = await this.prisma.whatsappCredential.findFirst({
                            where: { tenantId, credentialType: 'system_user_token' },
                            orderBy: { createdAt: 'desc' },
                        });
                        if (cred?.encryptedValue) {
                            const accessToken = this.decryptToken(cred.encryptedValue);
                            // Meta wants access_token as query param, not body
                            const res = await this.fetchWithDeadline(
                                `${metaGraphUrl()}/${wabaId}/subscribed_apps?access_token=${accessToken}`,
                                { method: 'DELETE' },
                            ).catch(() => null);
                            if (res?.ok) {
                                unsubscribed = true;
                                this.logger.log(`[Offboarding ${tenantId}] Meta WABA ${wabaId} unsubscribed`);
                            }
                        }
                    }
                } catch (error) {
                    this.logger.warn(`Failed to unsubscribe WhatsApp WABA for tenant ${tenantId}: ${error}`);
                }
                providerDisconnected[account.id] = unsubscribed;
            }

            if (account.channelType === 'telegram') {
                let unsubscribed = false;
                try {
                    const cred = await this.prisma.whatsappCredential.findFirst({
                        where: { tenantId, credentialType: 'telegram_token' },
                        orderBy: { createdAt: 'desc' },
                    });
                    if (cred?.encryptedValue) {
                        const botToken = this.decryptToken(cred.encryptedValue);
                        const res = await this.fetchWithDeadline(
                            `https://api.telegram.org/bot${botToken}/deleteWebhook?drop_pending_updates=true`,
                            { method: 'POST' },
                        ).catch(() => null);
                        if (res?.ok) unsubscribed = true;
                    }
                } catch (error) {
                    this.logger.warn(`Failed to delete Telegram webhook for tenant ${tenantId}: ${error}`);
                }
                providerDisconnected[account.id] = unsubscribed;
            }

            if (account.channelType === 'messenger') {
                let unsubscribed = false;
                try {
                    const cred = await this.prisma.whatsappCredential.findFirst({
                        where: { tenantId, credentialType: 'messenger_page_token' },
                        orderBy: { createdAt: 'desc' },
                    });
                    if (cred?.encryptedValue) {
                        const pageToken = this.decryptToken(cred.encryptedValue);
                        const res = await this.fetchWithDeadline(
                            `${metaGraphUrl()}/${account.accountId}/subscribed_apps?access_token=${pageToken}`,
                            { method: 'DELETE' },
                        ).catch(() => null);
                        if (res?.ok) unsubscribed = true;
                    }
                } catch (error) {
                    this.logger.warn(`Failed to unsubscribe Messenger app for tenant ${tenantId}: ${error}`);
                }
                providerDisconnected[account.id] = unsubscribed;
            }

            if (account.channelType === 'instagram') {
                let unsubscribed = false;
                try {
                    const cred = await this.prisma.whatsappCredential.findFirst({
                        where: { tenantId, credentialType: 'instagram_token' },
                        orderBy: { createdAt: 'desc' },
                    });
                    if (cred?.encryptedValue) {
                        const igToken = this.decryptToken(cred.encryptedValue);
                        const res = await this.fetchWithDeadline(
                            `https://graph.instagram.com/me/permissions?access_token=${igToken}`,
                            { method: 'DELETE' },
                        ).catch(() => null);
                        if (res?.ok) unsubscribed = true;
                    }
                } catch (error) {
                    this.logger.warn(`Failed to revoke Instagram permissions for tenant ${tenantId}: ${error}`);
                }
                providerDisconnected[account.id] = unsubscribed;
            }
        }

        // Per-account update so we can stamp metadata.disconnected_at_provider
        // — used by reactivate() to decide whether the channel can come back
        // online with just a flag flip or needs a full OAuth reconnect.
        for (const account of accounts) {
            const flagged = providerDisconnected[account.id] === true;
            await this.prisma.$queryRawUnsafe(
                `UPDATE channel_accounts
                   SET is_active = false,
                       metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
                           'disconnected_at', NOW()::text,
                           'disconnected_by', 'offboarding',
                           'disconnected_at_provider', $2::boolean
                       ),
                       updated_at = NOW()
                   WHERE id = $1::uuid`,
                account.id,
                flagged,
            );
        }

        // Bulk revoke credentials. Using the typed client because
        // whatsapp_credentials.tenant_id may be text (not uuid) in some
        // deployments and a raw `tenant_id = $1::uuid` crashes with
        // "operator does not exist: text = uuid".
        try {
            await this.prisma.whatsappCredential.updateMany({
                where: { tenantId },
                data: { rotationState: 'revoked' },
            });
        } catch (e: any) {
            this.logger.warn(`Failed to revoke whatsapp_credentials during offboarding for tenant ${tenantId}: ${e?.message}`);
        }

        // Deactivate calendar integrations in tenant schema
        try {
            const schemaName = await this.prisma.getTenantSchemaName(tenantId);
            await this.prisma.executeInTenantSchema(
                schemaName,
                `UPDATE calendar_integrations SET is_active = false WHERE is_active = true`,
            );
        } catch (error) {
            this.logger.warn(`Failed to deactivate calendar integrations for tenant ${tenantId}: ${error}`);
        }

        this.logger.log(`Disconnected ${accounts.length} channels for tenant ${tenantId}`);
    }

    /**
     * Revoke all user sessions by scanning Redis refresh tokens.
     */
    async revokeAllSessions(tenantId: string): Promise<void> {
        const users = await this.prisma.user.findMany({
            where: { tenantId },
            select: { id: true },
        });

        const client = this.redis.getClient();
        let totalRevoked = 0;

        for (const user of users) {
            const pattern = `refresh:${user.id}:*`;
            let cursor = '0';
            do {
                const [nextCursor, keys] = await client.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
                cursor = nextCursor;
                if (keys.length > 0) {
                    await client.del(...keys);
                    totalRevoked += keys.length;
                }
            } while (cursor !== '0');
        }

        this.logger.log(`Revoked ${totalRevoked} sessions for ${users.length} users in tenant ${tenantId}`);
    }

    /**
     * Drain BullMQ jobs belonging to this tenant from all queues.
     */
    async drainTenantQueues(tenantId: string): Promise<void> {
        for (const { queue, name } of this.tenantQueues()) {
            try {
                let removed = 0;
                const waiting = await queue.getWaiting();
                const delayed = await queue.getDelayed();
                const jobs = [...waiting, ...delayed];

                for (const job of jobs) {
                    if (await this.jobBelongsToTenant(job, name, tenantId)) {
                        await job.remove();
                        removed++;
                    }
                }

                if (removed > 0) {
                    this.logger.log(`Removed ${removed} jobs from queue ${name} for tenant ${tenantId}`);
                }
            } catch (error) {
                this.logger.warn(`Failed to drain queue ${name} for tenant ${tenantId}: ${error}`);
            }
        }
    }

    /**
     * Globally pause each relevant BullMQ queue for the short schema-drop
     * critical section, remove every non-active job owned by the tenant, and
     * prove that no active tenant job remains.  Unlike the normal offboarding
     * drain, every queue error is fatal: dropping a schema while a worker may
     * still be using it is never safe.
     */
    private async fenceQueuesForPurge(tenantId: string): Promise<() => Promise<void>> {
        const queues = this.tenantQueues();
        const paused: Array<{ queue: Queue; name: string }> = [];
        const states = ['active', 'wait', 'delayed', 'prioritized', 'paused', 'waiting-children', 'failed'] as any;

        const resumePaused = async (): Promise<void> => {
            const failures: string[] = [];
            for (const item of [...paused].reverse()) {
                try {
                    await item.queue.resume();
                } catch (error: any) {
                    failures.push(`${item.name}: ${error.message}`);
                }
            }
            if (failures.length > 0) {
                throw new Error(`Failed to release purge queue fence (${failures.join('; ')})`);
            }
        };

        const verifyAndDrain = async (): Promise<void> => {
            for (const { queue, name } of queues) {
                const jobs = await queue.getJobs(states, 0, -1, true);
                for (const job of jobs) {
                    if (!(await this.jobBelongsToTenant(job, name, tenantId))) continue;
                    const state = await job.getState();
                    if (state === 'active') {
                        throw new ConflictException({
                            error: 'tenant_purge_active_queue_job',
                            queue: name,
                            jobId: job.id,
                        });
                    }
                    await job.remove();
                }

                const remaining = await queue.getJobs(states, 0, -1, true);
                for (const job of remaining) {
                    if (await this.jobBelongsToTenant(job, name, tenantId)) {
                        throw new Error(`Queue ${name} still contains tenant job ${job.id}`);
                    }
                }
            }
        };

        try {
            for (const item of queues) {
                await item.queue.pause();
                paused.push(item);
            }
            await verifyAndDrain();
        } catch (error) {
            try {
                // Even the abort path observes queue state immediately before
                // resume; the original fencing error remains authoritative.
                await verifyAndDrain();
            } catch { /* expected when the first scan found an active job */ }
            try {
                await resumePaused();
            } catch (resumeError: any) {
                this.logger.error(`[Purge ${tenantId}] Queue fence release also failed: ${resumeError.message}`);
            }
            throw error;
        }

        // Queue pause is global, so release immediately after the public commit.
        // A mandatory second scan closes the enqueue-between-scan-and-resume gap.
        return async () => {
            let scanError: unknown;
            try {
                await verifyAndDrain();
            } catch (error) {
                scanError = error;
            }
            await resumePaused();
            if (scanError) throw scanError;
        };
    }

    /**
     * Get current offboarding status for a tenant.
     */
    async getOffboardingStatus(tenantId: string) {
        const tenant = await this.prisma.tenant.findUnique({
            where: { id: tenantId },
            select: {
                id: true,
                name: true,
                isActive: true,
                subscriptionStatus: true,
                currentPeriodEnd: true,
                updatedAt: true,
            },
        });

        if (!tenant) throw new NotFoundException(`Tenant ${tenantId} not found`);

        const channelCount = await this.prisma.channelAccount.count({
            where: { tenantId, isActive: true },
        });

        const userCount = await this.prisma.user.count({
            where: { tenantId, isActive: true },
        });

        const pastDueKey = `offboard:past_due:${tenantId}`;
        const pastDueSince = await this.redis.get(pastDueKey);

        return {
            tenantId: tenant.id,
            name: tenant.name,
            isActive: tenant.isActive,
            subscriptionStatus: tenant.subscriptionStatus,
            currentPeriodEnd: tenant.currentPeriodEnd,
            updatedAt: tenant.updatedAt,
            activeChannels: channelCount,
            activeUsers: userCount,
            pastDueSince: pastDueSince || null,
        };
    }

    /**
     * Reactivate a suspended or cancelled tenant — restores access.
     */
    async reactivate(tenantId: string) {
        return this.withTenantLifecycleLease(tenantId, 'reactivate', (assertOwned) =>
            this.reactivateLocked(tenantId, assertOwned));
    }

    private async reactivateLocked(tenantId: string, assertOwned: () => Promise<void>) {
        const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
        if (!tenant) throw new NotFoundException(`Tenant ${tenantId} not found`);
        if (!tenant.onboardingCompletedAt) {
            throw new ConflictException({
                error: 'tenant_provisioning_incomplete',
                message: 'El tenant debe terminar su provisioning antes de reactivarse.',
                tenantId,
            });
        }

        // Reactivation restores runtime infrastructure; it is not a hidden way
        // to mint a paid subscription. Prove standing before re-enabling any
        // dependent state, then prove it again under row locks at the final
        // commit. Terminal subscriptions stay terminal and must use the normal
        // billing/comp workflow instead.
        await this.assertCanonicalReactivationStanding(this.prisma, tenantId, new Date());

        // Restore dependent state while the tenant remains inactive. The
        // tenant row is the final runtime-ready commit below.
        // Re-enable channel_accounts that were turned off during offboarding,
        // BUT skip the ones we actually unsubscribed at the provider (Meta /
        // Telegram). Those need a fresh OAuth reconnect; flipping is_active
        // back to true would leave the dashboard saying "connected" while
        // Meta has already detached the webhook subscription.
        await assertOwned();
        const channelsRestored = (await this.prisma.$queryRawUnsafe(
            `UPDATE channel_accounts
               SET is_active = true,
                   metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
                       'reactivated_at', NOW()::text
                   ),
                   updated_at = NOW()
             WHERE tenant_id = $1::uuid
               AND is_active = false
               AND COALESCE((metadata->>'disconnected_at_provider')::boolean, false) = false
             RETURNING id, channel_type, account_id`,
            tenantId,
        )) as any[];
        const skippedChannels = await this.prisma.channelAccount.count({
            where: {
                tenantId,
                isActive: false,
                metadata: { path: ['disconnected_at_provider'], equals: true },
            },
        }).catch(() => 0);
        if (channelsRestored.length > 0) {
            this.logger.log(`[Reactivate ${tenantId}] Restored ${channelsRestored.length} channel_account(s)`);
        }
        if (skippedChannels > 0) {
            this.logger.warn(`[Reactivate ${tenantId}] ${skippedChannels} channel(s) need OAuth reconnect (provider unsubscribed) — left inactive`);
        }

        await assertOwned();
        await this.prisma.$transaction(async (tx: any) => {
            await tx.$queryRawUnsafe(
                'SELECT id FROM tenants WHERE id = $1::uuid FOR UPDATE',
                tenantId,
            );
            await tx.$queryRawUnsafe(
                'SELECT id FROM billing_subscriptions WHERE tenant_id = $1::uuid FOR UPDATE',
                tenantId,
            );
            await this.assertCanonicalReactivationStanding(tx, tenantId, new Date());
            await tx.user.updateMany({
                where: { tenantId },
                data: { isActive: true },
            });
            await tx.tenant.update({
                where: { id: tenantId },
                data: { isActive: true, subscriptionStatus: 'active' },
            });
        });

        // Cache cleanup is best-effort after the durable commit. A Redis outage
        // must not roll back PostgreSQL or report that a paid tenant is inactive.
        await Promise.allSettled([
            this.redis.del(`offboard:past_due:${tenantId}`),
            this.redis.del(`tenant:${tenantId}:config`),
            this.redis.del(`tenant:${tenantId}:schema`),
            this.redis.del(`tenant_plan:${tenantId}`),
            this.redis.del(`sub_status:${tenantId}`),
            this.redis.del(`plan_features:${tenantId}`),
        ]);

        // Audit log
        try {
            await this.prisma.auditLog.create({
                data: {
                    tenantId,
                    action: 'tenant_reactivated',
                    resource: 'offboarding',
                    details: { previousStatus: tenant.subscriptionStatus, previousActive: tenant.isActive },
                },
            });
        } catch (error) {
            this.logger.warn(`Failed to create audit log for reactivation: ${error}`);
        }

        this.logger.log(`Tenant ${tenantId} reactivated`);

        return {
            tenantId,
            name: tenant.name,
            isActive: true,
            subscriptionStatus: 'active',
        };
    }

    private async assertCanonicalReactivationStanding(
        db: any,
        tenantId: string,
        now: Date,
    ): Promise<void> {
        const [tenant, sub] = await Promise.all([
            db.tenant.findUnique({ where: { id: tenantId }, select: { isInternal: true } }),
            db.billingSubscription.findUnique({ where: { tenantId } }),
        ]);
        if (tenant?.isInternal === true) return;
        if (!sub) {
            throw new ConflictException({
                error: 'billing_reactivation_requires_standing',
                message: 'Reactiva la suscripción mediante un pago aprobado o una cortesía vigente.',
            });
        }
        if (['cancelled', 'expired'].includes(sub.status)) {
            throw new ConflictException({
                error: 'terminal_subscription_requires_billing_flow',
                status: sub.status,
                message: 'Una suscripción terminal no puede convertirse a activa desde offboarding.',
            });
        }
        const periodIsLive = !!sub.currentPeriodEnd && sub.currentPeriodEnd.getTime() > now.getTime();
        const isActiveComp = sub.status === 'active'
            && String(sub.cancellationReason ?? '').startsWith('comp:')
            && periodIsLive;
        if (isActiveComp) return;
        if (sub.status !== 'active' || !periodIsLive) {
            throw new ConflictException({
                error: 'billing_reactivation_requires_standing',
                status: sub.status,
                message: 'La suscripción debe recuperar standing por el flujo de cobro antes de reactivar el tenant.',
            });
        }
        const paidCycle = sub.provider === 'stripe' && sub.engine === 'provider'
            ? await this.hasPaidStripePeriod(db, tenantId, sub)
            : await db.billingChargeAttempt.findFirst({
                where: {
                    subscriptionId: sub.id,
                    status: 'succeeded',
                    purpose: { in: ['initial', 'renewal'] },
                    periodEnd: { gt: now },
                },
                select: { id: true },
            });
        if (!paidCycle) {
            throw new ConflictException({
                error: 'billing_reactivation_requires_standing',
                message: 'No existe un ciclo vigente respaldado por un cobro aprobado.',
            });
        }
    }

    /** Native Stripe invoices prove their own period; they never create Wompi attempts. */
    private async hasPaidStripePeriod(db: any, tenantId: string, sub: any): Promise<boolean> {
        if (!sub.providerSubscriptionId || !sub.currentPeriodStart || !sub.currentPeriodEnd) return false;
        const start = sub.currentPeriodStart.getTime();
        const end = sub.currentPeriodEnd.getTime();
        if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) return false;
        const invoices = await db.billingPayment.findMany({
            where: {
                tenantId, subscriptionId: sub.id, provider: 'stripe', status: 'succeeded', amountCents: { gt: 0 },
                OR: [
                    { metadata: { path: ['invoiceBillingReason'], equals: 'subscription_create' } },
                    { metadata: { path: ['invoiceBillingReason'], equals: 'subscription_cycle' } },
                ],
            },
            select: { amountCents: true, metadata: true },
        });
        return invoices.some((invoice: any) => {
            const data = invoice.metadata ?? {};
            const invoiceStart = Date.parse(data.invoicePeriodStart ?? '');
            const invoiceEnd = Date.parse(data.invoicePeriodEnd ?? '');
            return data.invoiceSubscriptionId === sub.providerSubscriptionId
                && ['subscription_create', 'subscription_cycle'].includes(data.invoiceBillingReason)
                && Number.isFinite(invoiceStart) && Number.isFinite(invoiceEnd)
                && invoiceStart <= start && invoiceEnd >= end
                && invoice.amountCents > 0
                && Number(data.refundedAmountCents ?? 0) < invoice.amountCents;
        });
    }

    /**
     * Extend trial period for a tenant by the given number of days.
     */
    async extendTrial(tenantId: string, days: number) {
        return this.withTenantLifecycleLease(tenantId, 'extend_trial', (assertOwned) =>
            this.extendTrialLocked(tenantId, days, assertOwned));
    }

    private async extendTrialLocked(tenantId: string, days: number, assertOwned: () => Promise<void>) {
        const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
        if (!tenant) throw new NotFoundException(`Tenant ${tenantId} not found`);
        if (!tenant.onboardingCompletedAt) {
            throw new ConflictException({
                error: 'tenant_provisioning_incomplete',
                message: 'El tenant debe terminar su provisioning antes de extender el trial.',
                tenantId,
            });
        }

        const sub = await this.prisma.billingSubscription.findUnique({ where: { tenantId } });
        if (sub?.provider === 'stripe' && sub.providerSubscriptionId) {
            throw new ConflictException({
                error: 'stripe_trial_extension_requires_provider',
                message: 'La prueba activa de Stripe debe modificarse en Stripe y sincronizarse antes de extender el acceso.',
            });
        }
        const currentTrialEnd = tenant.trialEndsAt || new Date();
        const baseDate = currentTrialEnd > new Date() ? currentTrialEnd : new Date();
        const newTrialEndsAt = new Date(baseDate.getTime() + days * 86_400_000);

        // Update dependent billing state first; tenant activation is the final
        // runtime-ready commit after this best-effort synchronization.
        try {
            if (sub) {
                await assertOwned();
                await this.prisma.billingSubscription.update({
                    where: { id: sub.id },
                    data: {
                        trialEndsAt: newTrialEndsAt,
                        status: 'trialing',
                    },
                });
            }
        } catch (error) {
            this.logger.warn(`Failed to update billing subscription trial extension for tenant ${tenantId}: ${error}`);
        }

        await assertOwned();
        await this.prisma.tenant.update({
            where: { id: tenantId },
            data: {
                trialEndsAt: newTrialEndsAt,
                subscriptionStatus: 'trialing',
                isActive: true,
            },
        });

        // Invalidate caches
        await this.redis.del(`tenant:${tenantId}:config`);
        await this.redis.del(`tenant_plan:${tenantId}`);

        // Audit log
        try {
            await this.prisma.auditLog.create({
                data: {
                    tenantId,
                    action: 'trial_extended',
                    resource: 'offboarding',
                    details: {
                        days,
                        previousTrialEndsAt: tenant.trialEndsAt?.toISOString() || null,
                        newTrialEndsAt: newTrialEndsAt.toISOString(),
                    },
                },
            });
        } catch (error) {
            this.logger.warn(`Failed to create audit log for trial extension: ${error}`);
        }

        this.logger.log(`Tenant ${tenantId} trial extended by ${days} days (new end: ${newTrialEndsAt.toISOString()})`);

        return {
            tenantId,
            name: tenant.name,
            trialEndsAt: newTrialEndsAt,
            subscriptionStatus: 'trialing',
        };
    }

    /**
     * AES-256-GCM decryption — same pattern as ChannelTokenService.
     */
    /** Capture all schema-backed teardown credentials without external effects. */
    private async capturePurgeExternalPlan(
        tenantId: string,
        schemaName: string,
        settings: any,
    ): Promise<PurgeExternalPlan> {
        const existing = settings?.purgeSaga?.externalPlan;
        if (existing?.version === 1 && Array.isArray(existing.channels) && Array.isArray(existing.googleOAuthTokens)) {
            return existing as PurgeExternalPlan;
        }

        const accounts = await this.prisma.channelAccount.findMany({
            // An inactive local route may still be subscribed at the provider
            // when a previous best-effort offboarding call failed remotely.
            where: { tenantId },
        });
        const credentials = await this.prisma.whatsappCredential.findMany({
            where: { tenantId },
            orderBy: { createdAt: 'desc' },
        });
        const credentialFor = (type: string): string | undefined =>
            credentials.find((credential: any) => credential.credentialType === type)?.encryptedValue;
        const channels: PurgeChannelCredential[] = [];

        for (const account of accounts) {
            const alreadyDisconnected = (account.metadata as any)?.disconnected_at_provider === true;
            if (alreadyDisconnected) continue;

            let encryptedCredential: string | undefined;
            let wabaId: string | undefined;
            if (account.channelType === 'whatsapp') {
                encryptedCredential = credentialFor('system_user_token') || account.accessToken;
                let rows: any[] = [];
                try {
                    rows = await this.prisma.executeInTenantSchema<any[]>(
                        schemaName,
                        `SELECT meta_waba_id FROM whatsapp_channels WHERE phone_number_id = $1 LIMIT 1`,
                        [account.accountId],
                    );
                } catch (error: any) {
                    // Un schema ya borrado por un intento anterior, o uno legacy
                    // sin esa tabla, no puede ser lo que impida capturar el WABA:
                    // la fila de onboarding lo sabe igual. Cualquier otro error
                    // sí frena, para no perder la credencial sin verla.
                    const missingSchemaOrTable = ['3F000', '42P01'].includes(error?.code)
                        || /does not exist/i.test(String(error?.message));
                    if (!missingSchemaOrTable) throw error;
                }
                wabaId = rows?.[0]?.meta_waba_id;
                if (!wabaId) {
                    const onboarding = await this.prisma.whatsappOnboarding.findFirst({
                        where: { tenantId, phoneNumberId: account.accountId },
                        orderBy: { createdAt: 'desc' },
                        select: { wabaId: true },
                    });
                    wabaId = onboarding?.wabaId || undefined;
                }
            } else if (account.channelType === 'telegram') {
                encryptedCredential = credentialFor('telegram_token') || account.accessToken;
            } else if (account.channelType === 'messenger') {
                encryptedCredential = credentialFor('messenger_page_token')
                    || credentialFor('messenger_token')
                    || account.accessToken;
            } else if (account.channelType === 'instagram') {
                encryptedCredential = credentialFor('instagram_token') || account.accessToken;
            } else {
                // Channels without a remote unlink API are removed from local
                // routing by the atomic public purge.
                continue;
            }

            if (!encryptedCredential || (account.channelType === 'whatsapp' && !wabaId)) {
                throw new ConflictException({
                    error: 'tenant_purge_missing_provider_credential',
                    channelType: account.channelType,
                    accountId: account.accountId,
                });
            }
            channels.push({
                channelType: account.channelType,
                accountId: account.accountId,
                wabaId,
                encryptedCredential,
            });
        }

        const googleOAuthTokens: string[] = [];
        try {
            const integrations = await this.prisma.executeInTenantSchema<any[]>(
                schemaName,
                `SELECT provider, encrypted_refresh_token FROM calendar_integrations`,
            );
            for (const integration of integrations || []) {
                if (String(integration.provider || '').toLowerCase() === 'google' && integration.encrypted_refresh_token) {
                    googleOAuthTokens.push(integration.encrypted_refresh_token);
                }
            }
        } catch (error: any) {
            // A legacy schema may predate calendar_integrations.  Any other
            // read error blocks the purge so credentials are not lost unseen.
            if (error?.code !== '42P01' && !String(error?.message).includes('does not exist')) throw error;
        }
        const gbpToken = settings?.googleBusiness?.encryptedRefreshToken;
        if (gbpToken) googleOAuthTokens.push(gbpToken);

        return {
            version: 1,
            capturedAt: new Date().toISOString(),
            channels,
            googleOAuthTokens: [...new Set(googleOAuthTokens)],
        };
    }

    /** Prove every credential can be decrypted before DROP makes it unrecoverable. */
    private preflightPurgeExternalPlan(plan: PurgeExternalPlan): void {
        const failures: string[] = [];
        for (const channel of plan.channels) {
            try {
                if (!this.decryptToken(channel.encryptedCredential).trim()) {
                    throw new Error('empty credential');
                }
            } catch (error: any) {
                failures.push(`${channel.channelType}/${channel.accountId}: ${error.message}`);
            }
        }
        plan.googleOAuthTokens.forEach((token, index) => {
            try {
                if (!this.decryptToken(token).trim()) throw new Error('empty credential');
            } catch (error: any) {
                failures.push(`google_oauth/${index}: ${error.message}`);
            }
        });
        if (failures.length > 0) {
            throw new ConflictException({
                error: 'tenant_purge_undecryptable_credential',
                failures,
            });
        }
    }

    /** El error que devolvió el proveedor, en una línea legible y sin la credencial. */
    private parseProviderError(body: string): { code?: number; subcode?: number; message?: string } {
        if (!body) return {};
        try {
            const parsed = JSON.parse(body);
            const error = parsed?.error ?? parsed;
            const code = typeof error?.code === 'number'
                ? error.code
                : (typeof error?.error_code === 'number' ? error.error_code : undefined);
            const message = typeof error?.message === 'string'
                ? error.message
                : (typeof error?.description === 'string' ? error.description : undefined);
            return {
                code,
                subcode: typeof error?.error_subcode === 'number' ? error.error_subcode : undefined,
                message,
            };
        } catch {
            return {};
        }
    }

    /**
     * La credencial viaja en la query string de estas llamadas, así que la URL
     * nunca entra en un log ni en un mensaje de error. Sólo el cuerpo.
     */
    private describeProviderError(status: number, body: string): string {
        const error = this.parseProviderError(body);
        const parts = [`HTTP ${status}`];
        if (error.code !== undefined) {
            parts.push(`code ${error.code}${error.subcode !== undefined ? `/${error.subcode}` : ''}`);
        }
        const detail = error.message ?? (error.code === undefined ? body : undefined);
        if (detail) parts.push(detail.trim().slice(0, 200));
        return parts.join(' · ');
    }

    /**
     * Qué prueba la respuesta del proveedor sobre el efecto que queríamos quitar.
     *
     * Graph API no usa 404 para "ese objeto ya no está": contesta 400 con un
     * cuerpo que dice cuál de todos los motivos fue. Mirar sólo el status —
     * perdonando 404 y 410, que Meta nunca manda— es por qué una WABA ya
     * desenganchada dejaba un tenant imposible de borrar para siempre.
     */
    private classifyProviderTeardown(
        channelType: string,
        status: number,
        body: string,
    ): { outcome: ProviderTeardownOutcome; reason: string } {
        const reason = this.describeProviderError(status, body);

        if (status >= 200 && status < 300) {
            // Telegram contesta 200 con {"ok":false} cuando rechaza la orden.
            if (/"ok"\s*:\s*false/i.test(body)) return { outcome: 'stranded', reason };
            return { outcome: 'detached', reason };
        }
        // El objeto no existe: no queda nada colgando de él.
        if (status === 404 || status === 410) return { outcome: 'detached', reason };
        // El proveedor contestó sobre sí mismo, no sobre el objeto. Otro intento sirve.
        if (status === 408 || status === 429 || status >= 500) return { outcome: 'retryable', reason };

        const error = this.parseProviderError(body);
        // La app dejó de estar autorizada sobre esa cuenta; su suscripción se fue
        // con la autorización, así que ya no hay efecto que quitar.
        if (error.code === 190 && error.subcode === 458) return { outcome: 'moot', reason };

        // Todo lo demás es terminal y ambiguo — 100/33 dice literalmente "no
        // existe, O no se puede cargar por permisos faltantes", que no prueba
        // nada—: se registra como varado en vez de afirmar una desconexión que
        // no ocurrió, y no se reintenta porque la respuesta no va a cambiar.
        return { outcome: 'stranded', reason };
    }

    /**
     * Ejecutar el teardown remoto ya capturado, marcando cada efecto por separado.
     *
     * Devuelve los efectos que quedaron varados. Lanza sólo cuando algo puede
     * salir distinto en otro intento: negarse a terminar por un error terminal
     * no desengancha nada y deja un tenant a medio borrar que ya no se puede
     * ni borrar ni reactivar.
     */
    private async executePurgeExternalPlan(
        tenantId: string,
        plan: PurgeExternalPlan,
        progress: Record<string, PurgeExternalProgressEntry>,
        recordProgress: (effect: string, entry: PurgeExternalProgressEntry) => Promise<void>,
    ): Promise<PurgeStrandedTeardown[]> {
        const retryable: string[] = [];
        const stranded: PurgeStrandedTeardown[] = [];

        const resolve = async (
            effect: string,
            run: () => Promise<{ outcome: ProviderTeardownOutcome; reason: string }>,
        ): Promise<PurgeExternalProgressEntry> => {
            // Un efecto ya resuelto no se repite: el reintento no debe volver a
            // pedir la revocación que ya consumió su propia credencial (Instagram
            // borra el permiso con el mismo token que el reintento necesitaría).
            const done = progress[effect];
            if (done?.outcome && done.outcome !== 'retryable') return done;

            let entry: PurgeExternalProgressEntry;
            try {
                entry = await run();
            } catch (error: any) {
                // No llegamos a hablar con el proveedor. Eso sí se reintenta.
                entry = { outcome: 'retryable', reason: error?.message || String(error) };
            }
            if (entry.outcome !== 'retryable') await recordProgress(effect, entry);
            return entry;
        };

        for (const channel of plan.channels) {
            const effect = `${channel.channelType}:${channel.accountId}`;
            const entry = await resolve(effect, async () => {
                const credential = this.decryptToken(channel.encryptedCredential);
                let url: string;
                let method: 'DELETE' | 'POST';
                if (channel.channelType === 'whatsapp') {
                    url = `${metaGraphUrl()}/${channel.wabaId}/subscribed_apps?access_token=${credential}`;
                    method = 'DELETE';
                } else if (channel.channelType === 'telegram') {
                    url = `https://api.telegram.org/bot${credential}/deleteWebhook?drop_pending_updates=true`;
                    method = 'POST';
                } else if (channel.channelType === 'messenger') {
                    url = `${metaGraphUrl()}/${channel.accountId}/subscribed_apps?access_token=${credential}`;
                    method = 'DELETE';
                } else {
                    url = `https://graph.instagram.com/me/permissions?access_token=${credential}`;
                    method = 'DELETE';
                }
                const response = await this.fetchWithDeadline(url, { method });
                const body = await response.text().catch(() => '');
                return this.classifyProviderTeardown(channel.channelType, response.status, body);
            });

            if (entry.outcome === 'retryable') {
                retryable.push(`${channel.channelType}/${channel.accountId}: ${entry.reason}`);
            } else if (entry.outcome === 'stranded') {
                stranded.push({
                    effect,
                    channelType: channel.channelType,
                    accountId: channel.accountId,
                    reason: entry.reason,
                });
                this.logger.error(
                    `[Purge ${tenantId}] ${channel.channelType}/${channel.accountId} quedó SIN desenganchar en el `
                    + `proveedor (${entry.reason}). El borrado sigue; hay que quitarlo a mano en el proveedor.`,
                );
            }
        }

        for (const [index, encryptedToken] of plan.googleOAuthTokens.entries()) {
            const effect = `google_oauth:${index}`;
            const entry = await resolve(effect, async () => {
                const response = await this.fetchWithDeadline('https://oauth2.googleapis.com/revoke', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: new URLSearchParams({ token: this.decryptToken(encryptedToken) }).toString(),
                });
                const body = await response.text().catch(() => '');
                // Google contesta 400 a un token que ya no es válido: revocado,
                // caducado o revocado por el usuario. No queda nada que revocar.
                if (response.status === 400) {
                    return { outcome: 'detached', reason: this.describeProviderError(400, body) };
                }
                return this.classifyProviderTeardown('google_oauth', response.status, body);
            });

            if (entry.outcome === 'retryable') {
                retryable.push(`google_oauth: ${entry.reason}`);
            } else if (entry.outcome === 'stranded') {
                stranded.push({
                    effect,
                    channelType: 'google_oauth',
                    accountId: String(index),
                    reason: entry.reason,
                });
                this.logger.error(
                    `[Purge ${tenantId}] un refresh token de Google NO pudo revocarse (${entry.reason}). `
                    + `El borrado sigue; hay que revocarlo a mano desde la cuenta de Google.`,
                );
            }
        }

        if (retryable.length > 0) {
            throw new Error(`External teardown incomplete (${retryable.join('; ')})`);
        }
        this.logger.log(
            `[Purge ${tenantId}] External provider teardown completed`
            + (stranded.length > 0 ? ` (${stranded.length} varado(s), hay que quitarlos a mano)` : ''),
        );
        return stranded;
    }

    /** Releer del saga los efectos que un intento anterior dejó varados. */
    private strandedTeardownsFromProgress(
        progress: Record<string, PurgeExternalProgressEntry>,
    ): PurgeStrandedTeardown[] {
        return Object.entries(progress || {})
            .filter(([, entry]) => entry?.outcome === 'stranded')
            .map(([effect, entry]) => {
                const separator = effect.indexOf(':');
                return {
                    effect,
                    channelType: separator > 0 ? effect.slice(0, separator) : effect,
                    accountId: separator > 0 ? effect.slice(separator + 1) : '',
                    reason: entry.reason,
                };
            });
    }

    /**
     * Marcar un efecto remoto como resuelto antes de seguir con el siguiente.
     *
     * Sin esto, el reintento repite efectos ya cumplidos, y los que consumen su
     * propia credencial (revocar el permiso de Instagram invalida el token con
     * el que se revoca) fallan para siempre en el segundo intento.
     */
    private async recordPurgeExternalProgress(
        tenantId: string,
        effect: string,
        entry: PurgeExternalProgressEntry,
    ): Promise<void> {
        await this.prisma.$executeRawUnsafe(
            `UPDATE public.tenants
                SET settings = COALESCE(settings, '{}'::jsonb) || jsonb_build_object(
                        'purgeSaga', COALESCE(settings->'purgeSaga', '{}'::jsonb) || jsonb_build_object(
                            'externalProgress',
                            COALESCE(settings->'purgeSaga'->'externalProgress', '{}'::jsonb) || $2::jsonb
                        )
                    ),
                    updated_at = NOW()
              WHERE id = $1::uuid`,
            tenantId,
            JSON.stringify({ [effect]: entry }),
        );
    }

    private decryptToken(encryptedValue: string): string {
        const encryptionKey = process.env.ENCRYPTION_KEY;
        if (!encryptionKey) throw new Error('ENCRYPTION_KEY not configured');

        const key = Buffer.from(encryptionKey, 'hex');
        const parts = encryptedValue.split(':');
        if (parts.length !== 3) throw new Error('Invalid encrypted token format');

        const iv = Buffer.from(parts[0], 'hex');
        const authTag = Buffer.from(parts[1], 'hex');
        const encrypted = Buffer.from(parts[2], 'hex');

        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(authTag);

        let decrypted = decipher.update(encrypted, undefined, 'utf8');
        decrypted += decipher.final('utf8');

        return decrypted;
    }

    /**
     * Force-reactivate channel_accounts for a tenant that was previously
     * offboarded. Used to repair tenants that lost their channels during a
     * cron run (e.g. tenant got past_due then was rescued by hand without
     * also flipping channel_accounts). This does NOT re-link the channel at
     * the provider — channels marked disconnected_at_provider=true still
     * require a fresh OAuth reconnect.
     */
    async reactivateChannels(tenantId: string): Promise<{ restored: number; needsReconnect: number }> {
        return this.withTenantLifecycleLease(tenantId, 'reactivate_channels', (assertOwned) =>
            this.reactivateChannelsLocked(tenantId, assertOwned));
    }

    private async reactivateChannelsLocked(
        tenantId: string,
        assertOwned: () => Promise<void>,
    ): Promise<{ restored: number; needsReconnect: number }> {
        const tenant = await this.prisma.tenant.findUnique({
            where: { id: tenantId },
            select: { onboardingCompletedAt: true, isActive: true },
        });
        if (!tenant?.isActive || !tenant.onboardingCompletedAt) {
            throw new ConflictException({ error: 'tenant_not_ready', tenantId });
        }
        await assertOwned();
        const restored = (await this.prisma.$queryRawUnsafe(
            `UPDATE channel_accounts
               SET is_active = true,
                   metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
                       'reactivated_at', NOW()::text,
                       'reactivated_by', 'admin_force'
                   ),
                   updated_at = NOW()
             WHERE tenant_id = $1::uuid
               AND is_active = false
               AND COALESCE((metadata->>'disconnected_at_provider')::boolean, false) = false
             RETURNING id, channel_type, account_id`,
            tenantId,
        )) as any[];
        const needsReconnect = await this.prisma.channelAccount.count({
            where: {
                tenantId,
                isActive: false,
                metadata: { path: ['disconnected_at_provider'], equals: true },
            },
        }).catch(() => 0);

        // Invalidate cache so the webhook starts seeing the channel again on the next message.
        await this.redis.del(`tenant:${tenantId}:schema`);

        try {
            await this.prisma.auditLog.create({
                data: {
                    tenantId,
                    action: 'channels_force_reactivated',
                    resource: 'offboarding',
                    details: { restored: restored.length, needsReconnect },
                },
            });
        } catch { /* non-blocking */ }

        this.logger.log(`[reactivateChannels ${tenantId}] restored=${restored.length} needsReconnect=${needsReconnect}`);
        return { restored: restored.length, needsReconnect };
    }

    private async deletePurgeRedisPatterns(tenantId: string, patterns: string[]): Promise<void> {
        const client = this.redis.getClient();
        const fenceKey = tenantPurgingFenceKey(tenantId);
        for (const pattern of [...new Set(patterns)]) {
            let cursor = '0';
            do {
                const [nextCursor, keys] = await client.scan(cursor, 'MATCH', pattern, 'COUNT', 200);
                cursor = nextCursor;
                const deletable = keys.filter((key: string) => key !== fenceKey);
                if (deletable.length > 0) await client.del(...deletable);
            } while (cursor !== '0');
        }
    }

    private async assertPurgeAccessGate(
        tenantId: string,
        userIds: string[],
        trustedTokenHashes: string[],
        conversationIds: string[],
        assertOwned: () => Promise<void>,
    ): Promise<void> {
        await assertOwned();
        if (!await this.redis.get(tenantPurgingFenceKey(tenantId))) {
            throw new ConflictException({ error: 'tenant_purge_fence_lost', tenantId });
        }
        await this.prisma.user.updateMany({
            where: { tenantId },
            data: { isActive: false },
        });
        if (userIds.length > 0) {
            await this.prisma.trustedDevice.updateMany({
                where: { userId: { in: userIds } },
                data: { isRevoked: true },
            });
        }
        await this.deletePurgeRedisPatterns(tenantId, [
            `tenant_sessions:${tenantId}`,
            `handoff:${tenantId}:*`,
            ...userIds.flatMap((userId) => [
                `refresh:${userId}:*`,
                `session:${userId}`,
                `session:${userId}:*`,
                `trusted_device:${userId}:*`,
                `device_trust:${userId}:*`,
            ]),
            ...trustedTokenHashes.map((hash) => `trust:${hash}`),
            ...conversationIds.flatMap((conversationId) => [
                `booking:${conversationId}`,
                `lock:conv:${conversationId}`,
            ]),
        ]);
        await assertOwned();
        const activeUsers = await this.prisma.user.count({ where: { tenantId, isActive: true } });
        if (activeUsers !== 0 || !await this.redis.get(tenantPurgingFenceKey(tenantId))) {
            throw new ConflictException({
                error: 'tenant_purge_access_gate_failed',
                tenantId,
                activeUsers,
            });
        }
    }

    /** Strict Redis cleanup used only after the schema has been removed. */
    private async cleanupPurgeRedis(
        tenantId: string,
        userIds: string[],
        conversationIds: string[],
        trustedTokenHashes: string[],
    ): Promise<void> {
        const tokenPrefixes = ['wa_token', 'instagram_token', 'messenger_token', 'telegram_token', 'sms_token'];
        await this.deletePurgeRedisPatterns(tenantId, [
            `tenant:${tenantId}:*`,
            `vertical:${tenantId}*`,
            `analytics:${tenantId}:*`,
            `offboard:past_due:${tenantId}`,
            `tenant_sessions:${tenantId}`,
            `handoff:${tenantId}:*`,
            `booking:services:${tenantId}`,
            ...tokenPrefixes.flatMap((prefix) => [
                `${prefix}:${tenantId}`,
                `${prefix}:${tenantId}:*`,
            ]),
            ...userIds.flatMap((userId) => [
                `refresh:${userId}:*`,
                `session:${userId}`,
                `session:${userId}:*`,
                `trusted_device:${userId}:*`,
                `device_trust:${userId}:*`,
            ]),
            ...trustedTokenHashes.map((hash) => `trust:${hash}`),
            ...conversationIds.flatMap((conversationId) => [
                `booking:${conversationId}`,
                `lock:conv:${conversationId}`,
            ]),
        ]);
    }

    private async capturePurgeConversationIds(schemaName: string): Promise<string[]> {
        try {
            const conversations = await this.prisma.executeInTenantSchema<Array<{ id: string }>>(
                schemaName,
                `SELECT id::text AS id FROM conversations`,
            );
            return (conversations || []).map((row) => row.id);
        } catch (error: any) {
            const missingSchemaOrTable = ['3F000', '42P01'].includes(error?.code)
                || /does not exist/i.test(String(error?.message));
            if (!missingSchemaOrTable) throw error;
            return [];
        }
    }

    /**
     * Re-entrant tenant purge saga.  Read-only credential capture happens
     * before DROP; every remote irreversible effect happens after the verified
     * DROP.  Public data is then removed atomically with the tenant identity
     * row last, so any failure is retryable without releasing slug/schema.
     */
    async purgeTenant(tenantId: string): Promise<{
        channelsDisconnected: number;
        publicRowsDeleted: Record<string, number>;
        schemaDropped: boolean;
        mediaFilesRemoved: number;
        usersRevoked: number;
        /** Mandato que sobrevive al borrado y hay que cancelar a mano en el proveedor. */
        strandedMandate: { provider: string; mandateId: string } | null;
        /** Canales/permisos que el proveedor no confirmó desenganchar; hay que quitarlos a mano. */
        strandedExternalTeardown: PurgeStrandedTeardown[];
    }> {
        const lockKey = tenantLifecycleLockKey(tenantId);
        const lockTtlSeconds = TENANT_LIFECYCLE_LOCK_TTL_SECONDS;
        const lockToken = await this.redis.acquireLockToken(lockKey, lockTtlSeconds);
        if (!lockToken) throw new ConflictException({ error: 'tenant_purge_in_progress' });
        const lease = new OwnedLockLease(
            this.redis,
            lockKey,
            lockToken,
            lockTtlSeconds,
            this.logger,
            `Tenant purge lock lost for ${tenantId}`,
        );
        lease.start();

        // The purging fence is deliberately durable: once the saga has mutated
        // anything it must outlive this call so a half-purged tenant stays shut
        // until an operator retries. But a failure BEFORE the first mutation
        // (classification preflight, external-plan preflight) leaves the tenant
        // completely intact — keeping a 7-day fence over it would lock a live
        // tenant out of login and fiscal invoicing over a purge that never
        // happened. Flipped immediately before the first write.
        let purgeMutationStarted = false;

        try {
            await lease.assertOwned();
            const tenant = await this.prisma.tenant.findUnique({
                where: { id: tenantId },
                select: { id: true, name: true, schemaName: true, settings: true },
            });
            if (!tenant) throw new NotFoundException(`Tenant ${tenantId} not found`);

            // Publish the hot-path fence immediately after winning the common
            // lifecycle lease. New HTTP/WS contexts now fail closed before any
            // credential capture or destructive work begins.
            await lease.assertOwned();
            await this.redis.set(tenantPurgingFenceKey(tenantId), '1', 7 * 24 * 60 * 60);

            // This classification must pass before DROP or any remote effect.
            // It is repeated transactionally by purgeTenantPublicDataAtomic.
            await lease.assertOwned();
            await this.prisma.preflightTenantPublicPurge();

            const beforeChannels = await this.prisma.channelAccount.count({ where: { tenantId } });
            const users = await this.prisma.user.findMany({ where: { tenantId }, select: { id: true } });
            let userIds = users.map((user: { id: string }) => user.id);
            const trustedDevices = userIds.length > 0
                ? await this.prisma.trustedDevice.findMany({
                    where: { userId: { in: userIds } },
                    select: { tokenHash: true },
                })
                : [];
            let trustedTokenHashes = trustedDevices.map((device: { tokenHash: string }) => device.tokenHash);
            const settings = (tenant.settings || {}) as any;
            const externalPlan = await this.capturePurgeExternalPlan(
                tenantId,
                tenant.schemaName,
                settings,
            );
            if (settings?.purgeSaga?.externalCompleted !== true) {
                this.preflightPurgeExternalPlan(externalPlan);
            }

            let conversationIds = await this.capturePurgeConversationIds(tenant.schemaName);

            // Durable, encrypted saga checkpoint + hot-path access fence.
            // From here on the tenant is mutated, so the fence must survive a
            // failure and the operator retries into it.
            await lease.assertOwned();
            purgeMutationStarted = true;
            const checkpointed = await this.prisma.$executeRawUnsafe(
                `UPDATE public.tenants
                    SET is_active = false,
                        settings = COALESCE(settings, '{}'::jsonb) || jsonb_build_object(
                            'purgeSaga', COALESCE(settings->'purgeSaga', '{}'::jsonb) || jsonb_build_object(
                                'externalPlan', $2::jsonb,
                                'startedAt', COALESCE(settings->'purgeSaga'->'startedAt', to_jsonb(NOW()::text))
                            )
                        ),
                        updated_at = NOW()
                  WHERE id = $1::uuid`,
                tenantId,
                JSON.stringify(externalPlan),
            );
            if (checkpointed !== 1) {
                throw new ConflictException({ error: 'tenant_purge_checkpoint_failed', tenantId });
            }
            await this.assertPurgeAccessGate(
                tenantId,
                userIds,
                trustedTokenHashes,
                conversationIds,
                () => lease.assertOwned(),
            );

            let releaseQueueFence: (() => Promise<void>) | null = null;
            let publicCommitted = false;
            let queueFenceReleaseError: any = null;
            let publicRowsDeleted: Record<string, number>;
            let mediaResult: { removed: number; tenantDir: string; archiveDir?: string };
            let strandedMandate: { provider: string; mandateId: string } | null = null;
            // Efectos remotos que un intento anterior ya resolvió. Se releen del
            // saga para que el reintento no repita lo cumplido ni pierda lo varado.
            const externalProgress = (settings?.purgeSaga?.externalProgress
                ?? {}) as Record<string, PurgeExternalProgressEntry>;
            let strandedExternalTeardown: PurgeStrandedTeardown[] = [];
            try {
                await lease.assertOwned();
                releaseQueueFence = await this.fenceQueuesForPurge(tenantId);
                await lease.assertOwned();
                // Close races from work that was already active when the hot
                // fence was published but completed before queues were paused.
                const latestUsers = await this.prisma.user.findMany({
                    where: { tenantId },
                    select: { id: true },
                });
                userIds = [...new Set([...userIds, ...latestUsers.map((user: { id: string }) => user.id)])];
                const latestTrusted = userIds.length > 0
                    ? await this.prisma.trustedDevice.findMany({
                        where: { userId: { in: userIds } },
                        select: { tokenHash: true },
                    })
                    : [];
                trustedTokenHashes = [...new Set([
                    ...trustedTokenHashes,
                    ...latestTrusted.map((device: { tokenHash: string }) => device.tokenHash),
                ])];
                conversationIds = [...new Set([
                    ...conversationIds,
                    ...await this.capturePurgeConversationIds(tenant.schemaName),
                ])];
                await this.assertPurgeAccessGate(
                    tenantId,
                    userIds,
                    trustedTokenHashes,
                    conversationIds,
                    () => lease.assertOwned(),
                );
                await lease.assertOwned();
                await this.prisma.preflightTenantPublicPurge();
                await lease.assertOwned();
                // A local terminal status does not prove that Mercado Pago
                // cancelled its remote mandate. The adapter/credentials are no
                // longer present, so deleting the only mandate id would make a
                // continuing debit invisible and impossible to reconcile. Stop
                // before DROP for every legacy MP id, regardless of local status;
                // operations must cancel/verify it remotely and only then clear
                // the id as part of the audited retirement procedure.
                const legacyMandate = await this.prisma.billingSubscription.findUnique({
                    where: { tenantId },
                    select: { provider: true, providerSubscriptionId: true, status: true },
                });
                if (legacyMandate?.provider === 'mercadopago' && legacyMandate.providerSubscriptionId) {
                    throw new ConflictException({
                        error: 'retired_provider_mandate_requires_verification',
                        provider: 'mercadopago',
                        mandateId: legacyMandate.providerSubscriptionId,
                        localStatus: legacyMandate.status,
                        message: 'Cancel and verify the Mercado Pago mandate remotely before purging this tenant.',
                    });
                }
                await lease.assertOwned();
                await this.prisma.dropTenantSchema(tenant.schemaName);
                this.logger.log(`[Purge ${tenantId}] Schema "${tenant.schemaName}" dropped and verified`);
                // Rows in shared tables do not go with the schema (ADR 0034).
                const sharedRowsDeleted = await this.prisma.purgeTenantSharedData(tenantId);
                this.logger.log(`[Purge ${tenantId}] Shared tables purged: ${JSON.stringify(sharedRowsDeleted)}`);

                if (settings?.purgeSaga?.externalCompleted !== true) {
                    await lease.assertOwned();
                    strandedExternalTeardown = await this.executePurgeExternalPlan(
                        tenantId,
                        externalPlan,
                        externalProgress,
                        (effect, entry) => this.recordPurgeExternalProgress(tenantId, effect, entry),
                    );
                    const subscription = await this.prisma.billingSubscription.findUnique({ where: { tenantId } });
                    if (subscription?.providerSubscriptionId && !['cancelled', 'expired'].includes(subscription.status)) {
                        await lease.assertOwned();
                        // `allowStrandedMandate`: un proveedor retirado no se
                        // puede cancelar desde acá NUNCA, y negarse a borrar no
                        // frena su cobro. Se acepta y se deja constancia; el
                        // resumen lo devuelve para que el operador lo vea.
                        const cancelled = await this.billing.cancelSubscription(tenantId, {
                            immediate: true,
                            reason: 'tenant_purge',
                            allowStrandedMandate: true,
                        });
                        strandedMandate = cancelled.strandedMandate;
                    }
                    await lease.assertOwned();
                    await this.prisma.$executeRawUnsafe(
                        `UPDATE public.tenants
                            SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb),
                                '{purgeSaga,externalCompleted}', 'true'::jsonb, true),
                                updated_at = NOW()
                          WHERE id = $1::uuid`,
                        tenantId,
                    );
                } else {
                    // El teardown ya se había dado por terminado en un intento
                    // anterior. Lo varado entonces sigue varado ahora: el resumen
                    // tiene que decirlo igual, o el operador cierra el caso
                    // creyendo que no quedó nada enganchado en el proveedor.
                    strandedExternalTeardown = this.strandedTeardownsFromProgress(externalProgress);
                }

                // All remaining irreversible local cleanup precedes the public
                // DB commit; the queue fence and Redis purge fence remain held.
                await lease.assertOwned();
                mediaResult = await this.mediaService.deleteAllTenantFiles(tenantId);
                if (mediaResult.tenantDir && fs.existsSync(mediaResult.tenantDir)) {
                    throw new Error(`Tenant media directory still exists after wipe: ${mediaResult.tenantDir}`);
                }
                if (mediaResult.archiveDir && fs.existsSync(mediaResult.archiveDir)) {
                    throw new Error(`Tenant cold archive still exists after wipe: ${mediaResult.archiveDir}`);
                }
                await lease.assertOwned();
                await this.cleanupPurgeRedis(
                    tenantId,
                    userIds,
                    conversationIds,
                    trustedTokenHashes,
                );
                await lease.assertOwned();
                publicRowsDeleted = await this.prisma.purgeTenantPublicDataAtomic(
                    tenantId,
                    { name: tenant.name, schemaName: tenant.schemaName },
                );
                publicCommitted = true;
            } finally {
                if (releaseQueueFence) {
                    try {
                        await releaseQueueFence();
                    } catch (error: any) {
                        if (!publicCommitted) {
                            queueFenceReleaseError = error;
                        } else {
                            this.logger.error(`[Purge ${tenantId}] Post-commit queue release failed: ${error.message}`);
                        }
                    }
                }
            }
            if (queueFenceReleaseError !== null) throw queueFenceReleaseError;

            // The identity row is already committed away here, so no further
            // ownership assertion may turn a completed purge into a false
            // failure.  Notification is downstream/best-effort only.
            try {
                this.eventEmitter.emit('tenant.purged', {
                    tenantId,
                    tenantName: tenant.name,
                    schemaName: tenant.schemaName,
                    purgedAt: new Date(),
                });
            } catch (error: any) {
                this.logger.error(`[Purge ${tenantId}] Post-commit event failed: ${error.message}`);
            }
            return {
                channelsDisconnected: beforeChannels,
                publicRowsDeleted,
                schemaDropped: true,
                mediaFilesRemoved: mediaResult.removed,
                usersRevoked: userIds.length,
                strandedMandate,
                strandedExternalTeardown,
            };
        } catch (error: any) {
            // Nothing was mutated: the tenant is still whole, so the fence must
            // not outlive this failed attempt. Releasing it is safe precisely
            // because no destructive step ran; leaving it would shut a live
            // tenant out for 7 days over a purge that never started.
            if (!purgeMutationStarted) {
                await this.redis.del(tenantPurgingFenceKey(tenantId))
                    .catch((releaseError: any) => this.logger.error(
                        `[Purge ${tenantId}] Preflight failed AND the purge fence could not be released: `
                        + `${releaseError.message}. The tenant stays fenced until the key expires.`,
                    ));
            }
            throw error;
        } finally {
            lease.stop();
            await this.redis.releaseLockToken(lockKey, lockToken)
                .catch((error: any) => this.logger.warn(`Could not release tenant purge lock: ${error.message}`));
        }
    }
}
