import { of, throwError } from 'rxjs';
import { WebhookProcessor, accountUpdateEffect } from './webhook.processor';

/**
 * ═══ account_update: ONLY KNOWN EVENTS CHANGE A CHANNEL ═══
 *
 * The processor used to write `connected` for every event that was not
 * FLAGGED or DISABLED. PARTNER_REMOVED — Meta cutting a coexistence number
 * whose WhatsApp Business app was not opened for ~14 days — therefore kept the
 * panel on "Conectado", and any routine event revived a disconnected number.
 */
describe('accountUpdateEffect', () => {
  it.each(['PARTNER_REMOVED', 'PARTNER_APP_UNINSTALLED', 'ACCOUNT_DELETED', 'partner_removed'])(
    '%s is a provider disconnect', (event) => {
      expect(accountUpdateEffect(event)).toEqual({ status: 'disconnected', providerDisconnect: true });
    });

  it('keeps the legacy mappings, and UNFLAGGED only undoes a flag', () => {
    expect(accountUpdateEffect('DISABLED')).toEqual({ status: 'disconnected', providerDisconnect: false });
    expect(accountUpdateEffect('FLAGGED')).toEqual({ status: 'flagged', providerDisconnect: false });
    expect(accountUpdateEffect('UNFLAGGED')).toEqual({ status: 'connected', onlyFrom: 'flagged', providerDisconnect: false });
  });

  it.each(['VERIFIED_ACCOUNT', 'PARTNER_ADDED', 'ACCOUNT_RECONNECTED', 'VOLUME_BASED_PRICING_TIER_UPDATE', '', undefined])(
    '%p changes nothing (it used to write connected)', (event) => {
      expect(accountUpdateEffect(event)).toBeNull();
    });
});

describe('WebhookProcessor.processAccountUpdate', () => {
  const TENANT = '11111111-1111-4111-8111-111111111111';

  function harness(options: { accounts?: Array<{ tenant_id: string; account_id: string }>; apiFails?: boolean } = {}) {
    const statements: Array<{ schema: string; sql: string; params: any[] }> = [];
    const raw: Array<{ sql: string; params: any[] }> = [];
    const posts: any[] = [];
    const audits: any[] = [];
    const processor: any = Object.create(WebhookProcessor.prototype);
    Object.assign(processor, {
      prisma: {
        $queryRaw: jest.fn(async () => [{ schema_name: 'tenant_a' }]),
        $queryRawUnsafe: jest.fn(async (sql: string, ...params: any[]) => {
          raw.push({ sql, params });
          return options.accounts ?? [];
        }),
        executeInTenantSchema: jest.fn(async (schema: string, sql: string, params: any[] = []) => {
          statements.push({ schema, sql, params });
          return [];
        }),
        auditLog: { create: jest.fn(async (args: any) => { audits.push(args.data); }) },
      },
      redis: { del: jest.fn(async () => 1) },
      httpService: {
        post: jest.fn((url: string, body: any) => {
          posts.push({ url, body });
          return options.apiFails ? throwError(() => new Error('api down')) : of({ data: { accepted: true } });
        }),
      },
      configService: { get: jest.fn((k: string) => (k === 'INTERNAL_API_KEY' ? 'key' : k === 'API_INTERNAL_URL' ? 'http://api/api/v1' : undefined)) },
      logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    });
    return { processor, statements, raw, posts, audits };
  }

  it('PARTNER_REMOVED marks the WABA disconnected, deactivates routing, audits and asks the API to tell the owner', async () => {
    const h = harness({ accounts: [{ tenant_id: TENANT, account_id: '15550001111' }] });

    await h.processor.processAccountUpdate({
      wabaId: 'waba-1', event: 'PARTNER_REMOVED',
      payload: { event: 'PARTNER_REMOVED', disconnection_info: { reason: 'PRIMARY_INACTIVITY', initiated_by: 'SYSTEM' } },
    });

    expect(h.statements[0].params).toEqual(['disconnected', 'waba-1', null]);
    expect(h.raw[0].sql).toMatch(/UPDATE public\.channel_accounts[\s\S]*is_active = false[\s\S]*disconnected_at_provider/);
    expect(h.raw[0].params[0]).toBe('waba-1');
    expect(JSON.parse(h.raw[0].params[1])).toMatchObject({ event: 'PARTNER_REMOVED', reason: 'PRIMARY_INACTIVITY', initiated_by: 'SYSTEM' });
    expect(h.processor.redis.del).toHaveBeenCalledWith('wa:tenant:15550001111');
    expect(h.audits[0]).toMatchObject({ action: 'channel_disconnected_by_provider', tenantId: TENANT });
    expect(h.posts).toEqual([{
      url: 'http://api/api/v1/internal/whatsapp-provider-disconnected',
      body: { tenantId: TENANT, wabaId: 'waba-1', phoneNumberIds: ['15550001111'], event: 'PARTNER_REMOVED', reason: 'PRIMARY_INACTIVITY' },
    }]);
  });

  it('a repeated PARTNER_REMOVED finds no active account and tells nobody twice', async () => {
    const h = harness({ accounts: [] });
    await h.processor.processAccountUpdate({ wabaId: 'waba-1', event: 'PARTNER_REMOVED', payload: {} });
    expect(h.posts).toHaveLength(0);
    expect(h.audits).toHaveLength(0);
  });

  it('an API that is down does not fail the job: the channel is already marked', async () => {
    const h = harness({ accounts: [{ tenant_id: TENANT, account_id: '15550001111' }], apiFails: true });
    await expect(h.processor.processAccountUpdate({ wabaId: 'waba-1', event: 'PARTNER_REMOVED', payload: {} }))
      .resolves.toBeUndefined();
  });

  it('an unknown event writes nothing at all', async () => {
    const h = harness();
    await h.processor.processAccountUpdate({ wabaId: 'waba-1', event: 'VERIFIED_ACCOUNT', payload: {} });
    expect(h.statements).toHaveLength(0);
    expect(h.raw).toHaveLength(0);
  });

  it('UNFLAGGED restores only rows that are flagged', async () => {
    const h = harness();
    await h.processor.processAccountUpdate({ wabaId: 'waba-1', event: 'UNFLAGGED', payload: {} });
    expect(h.statements[0].params).toEqual(['connected', 'waba-1', 'flagged']);
    expect(h.raw).toHaveLength(0);
  });
});
