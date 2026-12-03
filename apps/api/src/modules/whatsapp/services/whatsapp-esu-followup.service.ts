import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '../../prisma/prisma.service';
import { EmailService } from '../../email/email.service';
import { emsg } from '../../email/email-i18n';
import { whatsappProviderDisconnectedEmail } from '../../email/email-layouts';
import { WhatsappTemplateService } from './whatsapp-template.service';
import {
    WHATSAPP_PROVIDER_DISCONNECTED,
    WHATSAPP_SIGNUP_COMPLETED,
    type WhatsappProviderDisconnectedEvent,
    type WhatsappSignupCompletedEvent,
} from '../whatsapp-esu-events';

/**
 * What the API does after the `whatsapp` service reports on an Embedded
 * Signup connection. See `whatsapp-esu-events.ts`.
 */
@Injectable()
export class WhatsappEsuFollowupService {
    private readonly logger = new Logger(WhatsappEsuFollowupService.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly templates: WhatsappTemplateService,
        private readonly email: EmailService,
    ) {}

    @OnEvent(WHATSAPP_SIGNUP_COMPLETED, { async: true })
    async seedStarterTemplates(event: WhatsappSignupCompletedEvent): Promise<void> {
        try {
            const result = await this.templates.seedTemplatesForPhoneNumber(event.tenantId, event.phoneNumberId);
            this.logger.log(`[ESU] Starter templates for tenant=${event.tenantId} number=${event.phoneNumberId}: `
                + `${result.skipped ? 'nothing to submit' : `${result.submitted} submitted`}`);
        } catch (error: any) {
            // A connection that works without its starter templates still
            // answers inside the 24-hour window; the owner can create them from
            // Plantillas. Logged, never thrown into the emitter.
            this.logger.warn(`[ESU] Starter template seed failed for tenant=${event.tenantId} `
                + `number=${event.phoneNumberId}: ${error?.message}`);
        }
    }

    /**
     * Email the tenant's admins that Meta disconnected their number(s).
     *
     * The panel already shows the number as disconnected; this reaches the
     * owner who is not looking at it, which is the whole point: a coexistence
     * number cut because the WhatsApp Business app was not opened is fixed by
     * the owner, on their phone, and nobody else can do it.
     */
    @OnEvent(WHATSAPP_PROVIDER_DISCONNECTED, { async: true })
    async notifyProviderDisconnect(event: WhatsappProviderDisconnectedEvent): Promise<void> {
        try {
            const tenants = await this.prisma.$queryRawUnsafe(
                `SELECT name, language FROM tenants WHERE id = $1::uuid`, event.tenantId) as any[];
            const tenant = tenants?.[0];
            if (!tenant) return;
            const admins = await this.prisma.$queryRawUnsafe(
                `SELECT email, first_name FROM users
                  WHERE tenant_id = $1::uuid AND role = 'tenant_admin' AND is_active = true AND email IS NOT NULL
                  ORDER BY created_at ASC LIMIT 10`, event.tenantId) as any[];
            if (!admins?.length) {
                this.logger.warn(`[ESU] Provider disconnect for tenant=${event.tenantId}: no active admin to tell`);
                return;
            }
            const accounts = await this.prisma.channelAccount.findMany({
                where: { tenantId: event.tenantId, channelType: 'whatsapp', accountId: { in: event.phoneNumberIds } },
                select: { accountId: true, displayName: true, metadata: true },
            });
            const numbers = accounts.map(account => {
                const metadata = (account.metadata && typeof account.metadata === 'object' ? account.metadata : {}) as Record<string, unknown>;
                return typeof metadata.displayPhoneNumber === 'string' && metadata.displayPhoneNumber.trim()
                    ? metadata.displayPhoneNumber.trim()
                    : account.displayName || account.accountId;
            });
            const lang = String(tenant.language || 'es').slice(0, 2);
            for (const admin of admins) {
                await this.email.send({
                    to: admin.email,
                    subject: emsg(lang, 'waDisconnected.subject'),
                    html: whatsappProviderDisconnectedEmail(admin.first_name || tenant.name, numbers, event.reason || event.event, lang),
                });
            }
            this.logger.log(`[ESU] Told ${admins.length} admin(s) of tenant=${event.tenantId} that Meta `
                + `disconnected ${numbers.length} number(s) (${event.event})`);
        } catch (error: any) {
            this.logger.warn(`[ESU] Could not notify tenant=${event.tenantId} of a provider disconnect: ${error?.message}`);
        }
    }
}
