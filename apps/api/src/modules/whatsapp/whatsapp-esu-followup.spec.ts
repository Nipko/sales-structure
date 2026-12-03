import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { InternalController } from '../internal/internal.controller';
import { AGENT_QUALITY_DEPENDENCIES_UPDATED } from '../quality/agent-quality-events';
import { WhatsappEsuFollowupService } from './services/whatsapp-esu-followup.service';
import { WhatsappTemplateService } from './services/whatsapp-template.service';
import { providerDisconnectedNumbers } from './whatsapp-provider-disconnects';
import { WHATSAPP_PROVIDER_DISCONNECTED, WHATSAPP_SIGNUP_COMPLETED } from './whatsapp-esu-events';

/**
 * ═══ WHAT THE API DOES AFTER AN EMBEDDED SIGNUP REPORT ═══
 *
 *   · starter templates: they used to be seeded only from
 *     `POST /channels/whatsapp/connect/complete`, which the dashboard never
 *     calls, so no Embedded Signup number ever got them;
 *   · a Meta-side disconnect (PARTNER_REMOVED…): the owner is emailed, and the
 *     status endpoint lists the number with Meta's reason.
 */
const TENANT = '11111111-1111-4111-8111-111111111111';
const internal = { user: { isInternalService: true } };

function controllerWith(inactive: string[] = []) {
    const events = { emit: jest.fn(() => true) };
    const prisma: any = {
        channelAccount: {
            findMany: jest.fn(async ({ where }: any) =>
                (where.accountId.in as string[]).filter(id => inactive.includes(id)).map(accountId => ({ accountId }))),
        },
    };
    const controller = new InternalController(prisma, {} as any, {} as any, events as any, {} as any);
    return { controller, events, prisma };
}

describe('POST /internal/whatsapp-signup-completed', () => {
    it('emits the seed request for the number just connected', async () => {
        const { controller, events } = controllerWith();
        await expect(controller.whatsappSignupCompleted(internal, { tenantId: TENANT, phoneNumberId: '15550001111' }))
            .resolves.toEqual({ accepted: true });
        expect(events.emit).toHaveBeenCalledWith(WHATSAPP_SIGNUP_COMPLETED, { tenantId: TENANT, phoneNumberId: '15550001111' });
    });

    it('refuses a dashboard caller, a bad tenant and a missing number', async () => {
        const { controller, events } = controllerWith();
        await expect(controller.whatsappSignupCompleted({ user: {} }, { tenantId: TENANT, phoneNumberId: '15550001111' }))
            .rejects.toBeInstanceOf(ForbiddenException);
        await expect(controller.whatsappSignupCompleted(internal, { tenantId: 'x', phoneNumberId: '15550001111' }))
            .rejects.toBeInstanceOf(BadRequestException);
        await expect(controller.whatsappSignupCompleted(internal, { tenantId: TENANT }))
            .rejects.toBeInstanceOf(BadRequestException);
        expect(events.emit).not.toHaveBeenCalled();
    });
});

describe('POST /internal/whatsapp-provider-disconnected', () => {
    it('tells the owner only about numbers that really are inactive for this tenant', async () => {
        const { controller, events } = controllerWith(['15550001111']);
        await expect(controller.whatsappProviderDisconnected(internal, {
            tenantId: TENANT, wabaId: 'waba-1', phoneNumberIds: ['15550001111', '15550002222'],
            event: 'PARTNER_REMOVED', reason: 'PRIMARY_INACTIVITY',
        })).resolves.toEqual({ accepted: true });
        expect(events.emit).toHaveBeenCalledWith(WHATSAPP_PROVIDER_DISCONNECTED, {
            tenantId: TENANT, wabaId: 'waba-1', phoneNumberIds: ['15550001111'],
            event: 'PARTNER_REMOVED', reason: 'PRIMARY_INACTIVITY',
        });
        expect(events.emit).toHaveBeenCalledWith(AGENT_QUALITY_DEPENDENCIES_UPDATED, { tenantId: TENANT, source: 'channel_credential' });
    });

    it('says nothing when none of the numbers is inactive (the caller\'s word is not enough)', async () => {
        const { controller, events } = controllerWith([]);
        await expect(controller.whatsappProviderDisconnected(internal, {
            tenantId: TENANT, wabaId: 'waba-1', phoneNumberIds: ['15550001111'], event: 'PARTNER_REMOVED',
        })).resolves.toEqual({ accepted: false });
        expect(events.emit).not.toHaveBeenCalled();
    });

    it('refuses an event it does not know and drops a malformed reason', async () => {
        const { controller, events } = controllerWith(['15550001111']);
        await expect(controller.whatsappProviderDisconnected(internal, {
            tenantId: TENANT, wabaId: 'waba-1', phoneNumberIds: ['15550001111'], event: 'VERIFIED_ACCOUNT',
        })).rejects.toBeInstanceOf(BadRequestException);
        await controller.whatsappProviderDisconnected(internal, {
            tenantId: TENANT, wabaId: 'waba-1', phoneNumberIds: ['15550001111'], event: 'PARTNER_REMOVED', reason: '<b>x</b>',
        });
        expect(events.emit).toHaveBeenCalledWith(WHATSAPP_PROVIDER_DISCONNECTED, expect.objectContaining({ reason: null }));
    });
});

describe('WhatsappEsuFollowupService', () => {
    function service(options: { admins?: any[]; sendThrows?: boolean } = {}) {
        const sent: any[] = [];
        const prisma: any = {
            $queryRawUnsafe: jest.fn(async (sql: string) => (sql.includes('FROM tenants')
                ? [{ name: 'Tienda', language: 'es-CO' }]
                : options.admins ?? [{ email: 'owner@example.test', first_name: 'Ana' }])),
            channelAccount: {
                findMany: jest.fn(async () => [{ accountId: '15550001111', displayName: 'Tienda', metadata: { displayPhoneNumber: '+57 300 111' } }]),
            },
        };
        const templates = { seedTemplatesForPhoneNumber: jest.fn(async () => ({ submitted: 3, skipped: false })) };
        const email = { send: jest.fn(async (payload: any) => { if (options.sendThrows) throw new Error('smtp'); sent.push(payload); return true; }) };
        const followup = new WhatsappEsuFollowupService(prisma, templates as any, email as any);
        (followup as any).logger = { log: jest.fn(), warn: jest.fn() };
        return { followup, templates, sent };
    }

    it('seeds the starter templates of the connected number', async () => {
        const h = service();
        await h.followup.seedStarterTemplates({ tenantId: TENANT, phoneNumberId: '15550001111' });
        expect(h.templates.seedTemplatesForPhoneNumber).toHaveBeenCalledWith(TENANT, '15550001111');
    });

    it('emails each admin, in the tenant language, with Meta\'s reason', async () => {
        const h = service();
        await h.followup.notifyProviderDisconnect({
            tenantId: TENANT, wabaId: 'waba-1', phoneNumberIds: ['15550001111'], event: 'PARTNER_REMOVED', reason: 'PRIMARY_INACTIVITY',
        });
        expect(h.sent).toHaveLength(1);
        expect(h.sent[0].to).toBe('owner@example.test');
        expect(h.sent[0].subject).toBe('Meta desconectó tu número de WhatsApp de Parallly');
        expect(h.sent[0].html).toContain('+57 300 111');
        expect(h.sent[0].html).toContain('14 días');
    });

    it('never throws into the event emitter', async () => {
        const h = service({ sendThrows: true });
        await expect(h.followup.notifyProviderDisconnect({
            tenantId: TENANT, wabaId: 'waba-1', phoneNumberIds: ['15550001111'], event: 'PARTNER_REMOVED', reason: null,
        })).resolves.toBeUndefined();
    });
});

describe('seedTemplatesForPhoneNumber', () => {
    function templateService(existing: Array<{ name: string; language: string }>) {
        const statements: string[] = [];
        const prisma: any = {
            executeInTenantSchema: jest.fn(async (_s: string, sql: string) => {
                statements.push(sql);
                if (sql.includes('seeds_submitted FROM whatsapp_channels')) return [{ seeds_submitted: false }];
                if (sql.includes('JOIN whatsapp_channels c')) return existing;
                return [];
            }),
            tenant: { findUnique: jest.fn(async () => ({ language: 'es-CO' })) },
        };
        const connection = {
            getValidAccessToken: jest.fn(async () => ({ accessToken: 't', wabaId: 'waba-1', channelId: 'chan-1', phoneNumberId: '15550001111' })),
        };
        const service = new WhatsappTemplateService(prisma, { getSchemaName: jest.fn(async () => 'tenant_a') } as any, {} as any, connection as any);
        const created: string[] = [];
        (service as any).createTemplate = jest.fn(async (_s: string, _c: string, _w: string, _t: string, payload: any) => {
            created.push(payload.name);
            return { metaTemplateId: 'x', status: 'PENDING', category: 'UTILITY' };
        });
        return { service, created, statements, connection };
    }

    it('submits the seed templates for the WABA of that one number', async () => {
        const h = templateService([]);
        const result = await h.service.seedTemplatesForPhoneNumber(TENANT, '15550001111');
        expect(h.connection.getValidAccessToken).toHaveBeenCalledWith('tenant_a', '15550001111');
        expect(result.skipped).toBe(false);
        expect(h.created.length).toBeGreaterThan(0);
        expect(h.statements.some(sql => /SET seeds_submitted = true/.test(sql))).toBe(true);
    });

    it('skips the names Meta already holds, so a reconnection does not resubmit them', async () => {
        const first = templateService([]);
        await first.service.seedTemplatesForPhoneNumber(TENANT, '15550001111');
        // What the catalogue holds after the first run: the same names, in the
        // language the payloads were built in.
        const submitted = ((first.service as any).createTemplate.mock.calls as any[][])
            .map(call => ({ name: call[4].name, language: call[4].language }));

        const held = templateService(submitted);
        const result = await held.service.seedTemplatesForPhoneNumber(TENANT, '15550001111');
        expect(held.created).toEqual([]);
        expect(result).toEqual({ submitted: 0, skipped: true });
        expect(held.statements.some(sql => /SET seeds_submitted = true/.test(sql))).toBe(true);
    });
});

describe('providerDisconnectedNumbers', () => {
    it('lists inactive numbers Meta cut, newest first, and nothing else', () => {
        const rows = [
            { accountId: '1', displayName: 'A', isActive: false, metadata: { displayPhoneNumber: '+1', provider_disconnect: { event: 'PARTNER_REMOVED', reason: 'PRIMARY_INACTIVITY', at: '2026-11-01T00:00:00.000Z' } } },
            { accountId: '2', displayName: 'B', isActive: false, metadata: { provider_disconnect: { event: 'ACCOUNT_DELETED', at: '2026-11-20T00:00:00.000Z' } } },
            // disconnected from the panel by a person: not Meta's doing
            { accountId: '3', displayName: 'C', isActive: false, metadata: { disconnected_at_provider: true } },
            // reconnected: the stamp is cleared
            { accountId: '4', displayName: 'D', isActive: false, metadata: { provider_disconnect: null } },
            // active rows never count
            { accountId: '5', displayName: 'E', isActive: true, metadata: { provider_disconnect: { event: 'PARTNER_REMOVED' } } },
            // a value that is not a code is not shown
            { accountId: '6', displayName: 'F', isActive: false, metadata: { provider_disconnect: { event: '<script>' } } },
        ];
        expect(providerDisconnectedNumbers(rows)).toEqual([
            { accountId: '2', displayName: 'B', displayPhoneNumber: null, event: 'ACCOUNT_DELETED', reason: null, at: '2026-11-20T00:00:00.000Z' },
            { accountId: '1', displayName: 'A', displayPhoneNumber: '+1', event: 'PARTNER_REMOVED', reason: 'PRIMARY_INACTIVITY', at: '2026-11-01T00:00:00.000Z' },
        ]);
    });
});
