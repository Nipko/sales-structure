import { whatsAppSenderIdentity, whatsAppStatusIdentity } from '@parallext/shared';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { Job } from 'bullmq';
import { firstValueFrom } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';
import Redis from 'ioredis';

/**
 * What a Meta `account_update` event does to `whatsapp_channels.channel_status`.
 *
 * `null` = nothing. Only events whose meaning for the channel is known change
 * it; the old default ("anything else → connected") brought disconnected
 * numbers back and hid PARTNER_REMOVED.
 *
 *   · PARTNER_REMOVED — the business removed us from its WABA, or Meta cut a
 *     coexistence number (`disconnection_info.reason`: PRIMARY_INACTIVITY after
 *     ~14 days without opening the WhatsApp Business app, ACCOUNT_DISCONNECTED
 *     when the owner disconnected us from the app, …);
 *   · PARTNER_APP_UNINSTALLED — the business revoked our app's permissions;
 *   · ACCOUNT_DELETED — the account no longer exists.
 *   Those three are a provider disconnect: routing off and the owner told.
 *   · DISABLED / FLAGGED — the legacy mappings, kept as they were.
 *   · UNFLAGGED — back to `connected`, but only from `flagged`: never revives
 *     a number that is disconnected.
 */
export type AccountUpdateEffect = {
  status: 'disconnected' | 'flagged' | 'connected';
  /** Only rows currently in this status change. */
  onlyFrom?: string;
  providerDisconnect: boolean;
};

export const PROVIDER_DISCONNECT_EVENTS: ReadonlySet<string> = new Set([
  'PARTNER_REMOVED', 'PARTNER_APP_UNINSTALLED', 'ACCOUNT_DELETED',
]);

export function accountUpdateEffect(event: unknown): AccountUpdateEffect | null {
  const name = String(event ?? '').trim().toUpperCase();
  if (PROVIDER_DISCONNECT_EVENTS.has(name)) return { status: 'disconnected', providerDisconnect: true };
  if (name === 'DISABLED') return { status: 'disconnected', providerDisconnect: false };
  if (name === 'FLAGGED') return { status: 'flagged', providerDisconnect: false };
  if (name === 'UNFLAGGED') return { status: 'connected', onlyFrom: 'flagged', providerDisconnect: false };
  return null;
}

@Processor('webhooks')
export class WebhookProcessor extends WorkerHost {
  private readonly logger = new Logger(WebhookProcessor.name);
  private readonly redis: Redis;

  constructor(
    private readonly prisma: PrismaService,
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
  ) {
    super();
    this.redis = new Redis({
      host: configService.get<string>('REDIS_HOST') || 'localhost',
      port: configService.get<number>('REDIS_PORT') || 6379,
      password: configService.get<string>('REDIS_PASSWORD') || undefined,
    });
  }

  async process(job: Job): Promise<any> {
    switch (job.name) {
      case 'process-message':
        return this.processMessage(job.data);
      case 'process-status':
        return this.processStatus(job.data);
      case 'template-status-update':
        return this.processTemplateUpdate(job.data);
      case 'account-update':
        return this.processAccountUpdate(job.data);
      case 'process-coex-echo':
        return this.processCoexEcho(job.data);
      case 'process-coex-history':
        return this.processCoexHistory(job.data);
      case 'process-coex-contacts':
        return this.processCoexContacts(job.data);
      default:
        this.logger.warn(`Unknown job type: ${job.name}`);
    }
  }

  /**
   * Procesar un mensaje entrante:
   * 1. Persiste en el tenant schema para auditoría
   * 2. Upsert contacto
   * 3. Reenvía al ConversationsService de la API para procesamiento por IA
   */
  private async processMessage(data: any) {
    const { tenantId, schemaName, phoneNumberId, message, contacts, channelAccountId,
      wabaId } = data;
    this.logger.log(`Processing message ${message.id} for tenant ${tenantId}`);

    try {
      // 1. Guardar evento de webhook para auditoría. Entra como 'received' y
      // solo pasa a 'processed' cuando el forward a la API tuvo éxito — antes
      // se estampaba 'processed' aquí mismo, así que la tabla no servía para
      // detectar mensajes persistidos cuyo turno de IA nunca corrió.
      await this.prisma.executeInTenantSchema(
        schemaName,
        `INSERT INTO whatsapp_webhook_events (event_type, payload_json, dedupe_key, processing_status)
         VALUES ($1, $2, $3, 'received')
         ON CONFLICT (dedupe_key) DO NOTHING`,
        ['message', JSON.stringify({ phoneNumberId, message, contacts }), `msg:${message.id}`],
      );

      // Not a customer turn (same rule as the API ingress): a reaction, a `system`
      // notice and a `request_welcome` are audited above but never become a contact
      // upsert or an agent turn — they used to arrive as the text "[reaction]" and
      // get an answer. sticker/contacts/order/button/unsupported keep flowing.
      if (message?.type === 'reaction' || message?.type === 'system' || message?.type === 'request_welcome') {
        await this.prisma.executeInTenantSchema(
          schemaName,
          `UPDATE whatsapp_webhook_events
              SET processing_status = 'processed', processed_at = NOW()
            WHERE dedupe_key = $1`,
          [`msg:${message.id}`],
        ).catch(() => { /* best-effort stamp */ });
        return;
      }

      // ── 2. QUIÉN ESCRIBIÓ, QUE PUEDE NO TENER TELÉFONO ────────────────────
      //
      // `message.from` es un teléfono, y con los identificadores de usuario por
      // portafolio de Meta puede no venir: el webhook trae `from_user_id` y la
      // persona escribió sin que el negocio vea ningún número.
      //
      // Acá eso fallaba distinto del otro ingreso, y no como decía este
      // comentario. `fromPhone` quedaba `undefined` y el INSERT mandaba NULL
      // a `contacts.external_id`, que es `VARCHAR(255) NOT NULL` con índice
      // único común sobre `(channel_type, external_id)` — ver
      // `apps/api/prisma/tenant-schema.sql`. Así que no nacía un contacto por
      // mensaje: nacía un 23502, la excepción subía, BullMQ reintentaba ocho
      // veces el mismo cuerpo roto y el job terminaba en el failed set. El
      // turno de IA nunca corría y el cliente nunca recibía respuesta.
      //
      // La identidad sale del mismo módulo que usa el ingreso de la API — los
      // dos caminos tienen que llegar al mismo registro — y un identificador
      // opaco se clava con su portafolio, nunca pelado y nunca por la
      // normalización de teléfonos.
      // El portafolio primero y el número sólo como respaldo: Meta acota el
      // identificador de usuario al NEGOCIO, así que dos números del mismo
      // negocio tienen que darle a la misma persona la misma clave. `wabaId`
      // viene en el job desde `webhooks.service.ts`; un comentario anterior
      // decía que no venía, y por eso esto acotaba por número.
      const identity = whatsAppSenderIdentity(message, contacts ?? [], {
        wabaId: wabaId ?? null, phoneNumberId,
      });
      if (!identity) {
        // Ni teléfono ni identificador: no hay a quién contestarle ni a quién
        // atribuirlo. Se descarta acá en vez de romper el INSERT, y el cuerpo
        // crudo ya quedó guardado arriba en `whatsapp_webhook_events`.
        this.logger.error(`[WhatsApp] mensaje SIN REMITENTE descartado — wamid=${message?.id} `
          + `phone_number_id=${phoneNumberId}`);
        return;
      }
      const contact = identity.kind === 'phone'
        ? (contacts ?? []).find((row: any) => row?.wa_id === identity.identifier)
          ?? ((contacts ?? []).length === 1 ? contacts[0] : {})
        : (contacts ?? []).find((row: any) => row?.user_id === identity.identifier) ?? {};
      const fromPhone = identity.addressKey;

      await this.prisma.executeInTenantSchema(
        schemaName,
        `INSERT INTO contacts (external_id, channel_type, name, phone, first_contact_at, last_contact_at, updated_at)
         VALUES ($1, 'whatsapp', $2, $3, NOW(), NOW(), NOW())
         ON CONFLICT (channel_type, external_id)
         DO UPDATE SET name = COALESCE(EXCLUDED.name, contacts.name), last_contact_at = NOW(), updated_at = NOW()`,
        // `phone` es el teléfono de verdad o NULL. Guardar la clave opaca ahí
        // pondría un identificador donde toda pantalla espera un número.
        [fromPhone, contact.profile?.name || null, identity.phone],
      );

      // 3. Construir NormalizedMessage y enviar a la API interna para procesamiento por IA
      await this.forwardToConversationsService({
        id: `wh-${message.id}`,
        tenantId,
        channelType: 'whatsapp',
        channelAccountId: channelAccountId || phoneNumberId,
        contactId: fromPhone,
        conversationId: '',
        direction: 'inbound',
        content: this.parseContent(message),
        timestamp: new Date(parseInt(message.timestamp) * 1000),
        status: 'pending',
        metadata: {
          waMessageId: message.id,
          contactName: contact.profile?.name,
          phoneNumberId,
          // Lo mismo que manda el ingreso de la API, para que lo que haya río
          // abajo no tenga que adivinarlo por la forma de la clave.
          senderKind: identity.kind,
          senderPhone: identity.phone,
          senderPhoneProvenance: identity.phoneProvenance,
        },
      });

      // 4. Marcar como procesado — el turno de IA quedó disparado de verdad.
      await this.prisma.executeInTenantSchema(
        schemaName,
        `UPDATE whatsapp_webhook_events
            SET processing_status = 'processed', processed_at = NOW()
          WHERE dedupe_key = $1`,
        [`msg:${message.id}`],
      ).catch(() => { /* best-effort: no reprocesar un forward exitoso por el stamp */ });

      this.logger.debug(`Message ${message.id} processed and forwarded for tenant ${tenantId}`);
    } catch (error: any) {
      this.logger.error(`Failed to process message ${message.id}: ${error.message}`);
      throw error; // Re-throw para que BullMQ haga retry
    }
  }

  /**
   * Reenviar el mensaje normalizado al endpoint interno de la API
   * para que ConversationsService lo procese y genere respuesta de IA.
   */
  private async forwardToConversationsService(normalizedMsg: any): Promise<void> {
    const apiUrl = this.configService.get<string>('API_INTERNAL_URL') || 'http://api:3000/api/v1';
    const internalKey = this.configService.get<string>('INTERNAL_API_KEY')
      || this.configService.get<string>('INTERNAL_JWT_SECRET'); // fallback for backward compat

    if (!internalKey) {
      // Antes esto retornaba "en verde": el mensaje quedaba persistido, el job
      // completaba, y la IA jamás corría — un drop total silencioso si el
      // secret se pierde en una regeneración del .env. Fallar hace el problema
      // visible: el job cae al failed set (monitoreado) y es re-ejecutable.
      throw new Error('INTERNAL_API_KEY/INTERNAL_JWT_SECRET not configured — cannot forward inbound message to the API');
    }

    try {
      await firstValueFrom(
        this.httpService.post(
          `${apiUrl}/internal/inbound-message`,
          normalizedMsg,
          {
            headers: {
              'Content-Type': 'application/json',
              'x-internal-key': internalKey,
            },
            timeout: 5000,
          },
        ),
      );
      this.logger.log(`Forwarded message from ${normalizedMsg.contactId} to ConversationsService`);
    } catch (err: any) {
      // Re-throw so BullMQ retries the job: if the forward fails, the customer
      // never gets an AI reply (the message is effectively lost). The audit
      // insert + contact upsert above are idempotent (ON CONFLICT), and the
      // internal endpoint acks immediately (a 5s timeout means non-delivery),
      // so retrying is safe and won't double-process.
      this.logger.error(`Failed to forward message to API: ${err.message} — will retry`);
      throw err;
    }
  }

  /**
   * Procesar status update (sent, delivered, read, failed)
   *
   * This worker decided the status with its own SQL and never applied a single
   * one: it looked the wamid up in `messages.external_id` — which holds OUR
   * deduplication identity, not the provider's — and it set `updated_at`, a
   * column `messages` has never had, so every UPDATE raised 42703 inside a
   * catch that only warned. It also ranked `failed` above `delivered`/`read`,
   * so it could have told a customer's history that a message never arrived
   * after Meta confirmed it did. The rule now lives in the API, next to the
   * outbox that owns the receipt; what is left here is the forward.
   */
  private async processStatus(data: any) {
    const { tenantId, schemaName, wabaId, phoneNumberId, status } = data;
    this.logger.debug(`Processing status update: ${status.status} for message ${status.id}`);

    const dedupeKey = `status:${status.id}:${status.status}`;
    // What Meta said is on record BEFORE we try to apply it, so an event stays
    // auditable through an API outage. It becomes 'processed' only once the
    // status was really delivered, the same way processMessage does it.
    await this.prisma.executeInTenantSchema(
      schemaName,
      `INSERT INTO whatsapp_webhook_events (event_type, payload_json, dedupe_key, processing_status)
       VALUES ($1, $2, $3, 'received')
       ON CONFLICT (dedupe_key) DO NOTHING`,
      ['status_update', JSON.stringify(status), dedupeKey],
    );

    const error = status.errors?.[0] ?? null;
    const statusIdentity = whatsAppStatusIdentity(status, { wabaId, phoneNumberId });
    await this.forwardDeliveryStatus({
      tenantId,
      channelType: 'whatsapp',
      channelAccountId: phoneNumberId,
      providerMessageId: status.id,
      status: status.status,
      errorCode: error?.code ?? null,
      recipient: statusIdentity?.addressKey ?? null,
      // ── THE TWO FIELDS THAT DECIDE MONEY ──────────────────────────────────
      //
      // This worker is the road Meta's receipts actually travel, and for months
      // it forwarded a receipt with the money stripped out of it:
      //
      //   · `pricing` is Meta's own block, and `billable:false` in it is the
      //     ONE authority that can settle a delivered message at zero. Dropped
      //     here, every free delivery was billed at the reserved amount;
      //   · `errorDetail` is where Meta explains in words what the numeric code
      //     leaves generic — including the payment problem that must pause the
      //     number instead of retrying it forever.
      //
      // Forwarded verbatim and unjudged: this service keeps no opinion about a
      // receipt, and deciding what `pricing` means here would be a second copy
      // of a rule that already has an owner.
      pricing: status.pricing ?? null,
      errorDetail: error
        ? `title="${error.title ?? ''}" details="${error.error_data?.details ?? error.message ?? ''}"`
        : null,
    });

    await this.prisma.executeInTenantSchema(
      schemaName,
      `UPDATE whatsapp_webhook_events
          SET processing_status = 'processed', processed_at = NOW()
        WHERE dedupe_key = $1`,
      [dedupeKey],
    ).catch(() => { /* best-effort: no reprocesar un forward exitoso por el stamp */ });
  }

  /**
   * Hand the status to the API, which resolves it by
   * `(tenant, channel, account, receipt)` against the outbox.
   *
   * Same contract as `forwardToConversationsService`: with no internal key, or
   * with the API down, the job FAILS instead of completing green. A status lost
   * in silence is exactly how the "Sent" lie held up for months.
   */
  private async forwardDeliveryStatus(payload: Record<string, unknown>): Promise<void> {
    const apiUrl = this.configService.get<string>('API_INTERNAL_URL') || 'http://api:3000/api/v1';
    const internalKey = this.configService.get<string>('INTERNAL_API_KEY')
      || this.configService.get<string>('INTERNAL_JWT_SECRET');

    if (!internalKey) {
      throw new Error('INTERNAL_API_KEY/INTERNAL_JWT_SECRET not configured — cannot apply delivery status');
    }

    try {
      const response = await firstValueFrom(
        this.httpService.post(
          `${apiUrl}/internal/channel-delivery-status`,
          payload,
          {
            headers: { 'Content-Type': 'application/json', 'x-internal-key': internalKey },
            timeout: 5000,
          },
        ),
      );
      this.logger.debug(
        `Delivery status ${payload.status} for ${payload.providerMessageId}: ${response.data?.reason}`,
      );
    } catch (err: any) {
      // Meta also emits statuses the history does not model (`deleted`). A 400
      // is a definitive refusal of the body: retrying it only burns the three
      // attempts and litters the failed set. Everything else — including a 401
      // from a misconfigured key — is retried: applying a status is idempotent
      // by rank (it only moves forward) and cannot corrupt the history.
      if (err.response?.status === 400) {
        this.logger.warn(
          `Delivery status ${payload.status} for ${payload.providerMessageId} refused by the API — not retrying`,
        );
        return;
      }
      this.logger.error(`Failed to apply delivery status via API: ${err.message} — will retry`);
      throw err;
    }
  }

  /**
   * ═══ A TEMPLATE BELONGS TO ONE WABA, AND ONLY ONE ═══
   *
   * Meta approves or rejects a template FOR a WhatsApp Business Account. This
   * used to take the name out of the webhook, walk EVERY tenant schema on the
   * platform, and stamp the new status on every row with that name.
   *
   * Template names are ordinary words — `recordatorio_cita`, `confirmacion`,
   * `bienvenida` — so collisions across unrelated businesses are the norm, not
   * the exception. The consequences run both ways and both are silent:
   *
   *   · a rejection on one business's WABA marked another business's approved
   *     template REJECTED, so their reminders stopped going out and their panel
   *     said Meta had refused something Meta had never seen;
   *   · an approval elsewhere marked a REJECTED template APPROVED, so the
   *     business kept sending a template Meta refuses at the door — each
   *     attempt a failure, and after October each failure a number closer to
   *     whatever Meta does about it.
   *
   * The webhook already carries the WABA id. It was simply not used. Now the
   * update is scoped by it, through the channel the template belongs to, and a
   * WABA that matches no channel changes nothing rather than everything.
   */
  private async processTemplateUpdate(data: any) {
    const wabaId = String(data?.wabaId ?? '').trim();
    this.logger.log(`Template status update for WABA ${wabaId || '(none)'}: `
      + `${data.messageTemplateName} → ${data.newStatus}`);

    if (!wabaId) {
      // Without it there is no way to know whose template this is, and
      // guessing is what the whole fix is about. Meta always sends it; a
      // payload without one is a shape we do not model.
      this.logger.warn(`Template status update with no WABA id — ignored `
        + `(${data.messageTemplateName} → ${data.newStatus})`);
      return;
    }

    try {
      // Only the tenants that actually hold this WABA. The scan is over
      // `channel_accounts`, which is global and indexed, rather than over every
      // schema in the platform.
      const tenants = await this.prisma.$queryRaw<{ schema_name: string }[]>`
        SELECT DISTINCT t.schema_name
          FROM public.tenants t
         WHERE t.schema_name IS NOT NULL
      `;

      let updated = 0;
      const unreachable: string[] = [];
      for (const tenant of tenants) {
        try {
          const rows = await this.prisma.executeInTenantSchema<any[]>(
            tenant.schema_name,
            // The join is the fix. A template is reachable only through the
            // channel that owns it, and that channel names exactly one WABA.
            `UPDATE whatsapp_templates t
                SET approval_status = $1, last_sync_at = NOW()
               FROM whatsapp_channels c
              WHERE t.channel_id = c.id
                AND c.meta_waba_id = $3
                AND t.name = $2
            RETURNING t.id`,
            [data.newStatus, data.messageTemplateName, wabaId],
          );
          updated += rows?.length ?? 0;
        } catch (error: any) {
          // ── A MISSING TABLE AND A BROKEN DATABASE ARE NOT THE SAME ──────
          //
          // This used to swallow everything with "tenant may not have this
          // template". Most tenants genuinely do not — the loop visits every
          // schema — but the same catch hid a PgBouncer timeout, and the job
          // then COMPLETED. Meta does not redeliver a template status, so the
          // catalogue kept saying PENDING for a template that had been
          // approved, or APPROVED for one Meta had rejected — and every send
          // of it failed at the door until somebody resynced by hand.
          //
          // `42P01` is "relation does not exist": that schema has no template
          // table, which is the ordinary case and really is nothing. Anything
          // else is ours, and the job must fail so BullMQ tries again.
          const code = String(error?.code ?? error?.meta?.code ?? '');
          if (code !== '42P01' && !/does not exist/i.test(String(error?.message ?? ''))) {
            unreachable.push(`${tenant.schema_name}:${error?.message}`);
          }
        }
      }

      if (unreachable.length) {
        // Thrown AFTER the loop, so one unreachable tenant does not stop the
        // other ninety-nine from being corrected. The retry re-runs all of
        // them, which is safe: the statement is idempotent by value.
        throw new Error(`template status not applied in ${unreachable.length} schema(s): `
          + unreachable.slice(0, 3).join('; '));
      }
      this.logger.log(`Updated ${updated} row(s) of template ${data.messageTemplateName} `
        + `to ${data.newStatus} on WABA ${wabaId}`);
    } catch (error: any) {
      // Re-raised, not logged away. A status update that silently did not
      // happen leaves the catalogue disagreeing with Meta, and every send of
      // that template fails at the door until somebody notices.
      this.logger.error(`Template update processing failed: ${error.message} — will retry`);
      throw error;
    }
  }

  /**
   * Account update — what a Meta `account_update` changes about our channels.
   *
   * It used to map FLAGGED → flagged, DISABLED → disconnected and EVERY other
   * event → `connected`. Meta sends PARTNER_REMOVED when a coexistence number
   * is cut (the WhatsApp Business app not opened for ~14 days, or the owner
   * disconnecting us from the app), and that wrote `connected`: the panel kept
   * saying "Conectado" for a number Meta no longer let us use, and any routine
   * event could bring a disconnected number back to life. Now only the events
   * in `accountUpdateEffect` change anything; the rest are logged.
   *
   * A provider disconnect also deactivates the routing account (the authority
   * every send checks, with `disconnected_at_provider` so reactivation knows a
   * flag flip is not enough), audits it and asks the API to tell the tenant's
   * admins. DB failures throw so BullMQ retries; the API call is best effort.
   */
  private async processAccountUpdate(data: any) {
    const wabaId = String(data?.wabaId ?? '').trim();
    const event = String(data?.event ?? '').trim().toUpperCase();
    const effect = accountUpdateEffect(event);
    this.logger.log(`Account update for WABA ${wabaId || '(none)'}: ${event || '(no event)'}`
      + (effect ? ` → ${effect.status}` : ' → no channel change'));
    if (!effect || !wabaId) return;

    const tenants = await this.prisma.$queryRaw<{ schema_name: string }[]>`
      SELECT schema_name FROM public.tenants WHERE schema_name IS NOT NULL
    `;
    for (const tenant of tenants) {
      try {
        await this.prisma.executeInTenantSchema(
          tenant.schema_name,
          `UPDATE whatsapp_channels
              SET channel_status = $1, updated_at = NOW()
            WHERE meta_waba_id = $2
              AND ($3::text IS NULL OR lower(trim(coalesce(channel_status, ''))) = $3::text)`,
          [effect.status, wabaId, effect.onlyFrom ?? null],
        );
      } catch {
        // Tenant schema without the table: nothing of this WABA lives there.
      }
    }

    if (effect.providerDisconnect) {
      await this.applyProviderDisconnect(wabaId, event, data?.payload);
    }
  }

  /** Routing off, cache off, audit, and the owner told — for a WABA Meta cut on its side. */
  private async applyProviderDisconnect(wabaId: string, event: string, payload: any) {
    const info = payload?.disconnection_info;
    const marker = {
      event,
      reason: typeof info?.reason === 'string' ? info.reason : null,
      initiated_by: typeof info?.initiated_by === 'string' ? info.initiated_by : null,
      at: new Date().toISOString(),
    };
    const accounts = await this.prisma.$queryRawUnsafe(
      `UPDATE public.channel_accounts
          SET is_active = false,
              metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
                  'disconnected_at', NOW()::text,
                  'disconnected_at_provider', true,
                  'provider_disconnect', $2::jsonb
              ),
              updated_at = NOW()
        WHERE channel_type = 'whatsapp'
          AND is_active = true
          AND metadata->>'wabaId' = $1
      RETURNING tenant_id, account_id`,
      wabaId, JSON.stringify(marker),
    ) as Array<{ tenant_id: string; account_id: string }>;
    if (!accounts?.length) {
      this.logger.log(`Provider disconnect (${event}) for WABA ${wabaId}: no active routing account — nothing to do`);
      return;
    }

    const byTenant = new Map<string, string[]>();
    for (const account of accounts) {
      const tenantId = String(account.tenant_id);
      byTenant.set(tenantId, [...(byTenant.get(tenantId) ?? []), String(account.account_id)]);
      await this.redis.del(`wa:tenant:${account.account_id}`).catch(() => undefined);
    }

    for (const [tenantId, phoneNumberIds] of byTenant) {
      this.logger.warn(`Meta disconnected WABA ${wabaId} (${event}${marker.reason ? `/${marker.reason}` : ''}) — `
        + `tenant ${tenantId}: ${phoneNumberIds.length} number(s) marked disconnected`);
      try {
        await this.prisma.auditLog.create({
          data: {
            action: 'channel_disconnected_by_provider',
            tenantId,
            userId: 'system',
            resource: `whatsapp_waba:${wabaId}`,
            details: { source: 'whatsapp-service', wabaId, phoneNumberIds, ...marker } as any,
          },
        });
      } catch (error: any) {
        this.logger.warn(`Audit of provider disconnect failed for tenant ${tenantId}: ${error?.message}`);
      }
      await this.notifyProviderDisconnect(tenantId, wabaId, phoneNumberIds, event, marker.reason);
    }
  }

  private async notifyProviderDisconnect(
    tenantId: string, wabaId: string, phoneNumberIds: string[], event: string, reason: string | null,
  ) {
    const apiUrl = this.configService.get<string>('API_INTERNAL_URL') || 'http://api:3000/api/v1';
    const internalKey = this.configService.get<string>('INTERNAL_API_KEY')
      || this.configService.get<string>('INTERNAL_JWT_SECRET');
    if (!internalKey) return;
    try {
      await firstValueFrom(this.httpService.post(
        `${apiUrl}/internal/whatsapp-provider-disconnected`,
        { tenantId, wabaId, phoneNumberIds, event, ...(reason ? { reason } : {}) },
        { headers: { 'x-internal-key': internalKey }, timeout: 5000 },
      ));
    } catch (error: any) {
      // The channel is already marked; the panel shows it. Only the email is lost.
      this.logger.warn(`Could not ask the API to notify tenant ${tenantId} of the disconnect: ${error?.message}`);
    }
  }

  // ═══════════════════════════════════════════════════════════════════
  //  COEXISTENCE PROCESSORS
  //  Handle data from WhatsApp Business App ↔ Cloud API coexistence:
  //  - Echo messages (real-time outbound from the app)
  //  - History sync (up to 6 months of past chats)
  //  - Contact sync (address book from the app)
  // ═══════════════════════════════════════════════════════════════════

  /**
   * Process a message echo — a message the business sent from their
   * WhatsApp Business App AFTER coexistence was activated.
   *
   * Key behavior:
   * - Stored as outbound message with source='waba_echo'
   * - Shown in platform inbox timeline
   * - Does NOT trigger AI, automations, or 24h session window
   * - Creates contact/conversation if they don't exist
   */
  private async processCoexEcho(data: any) {
    const { tenantId, schemaName, phoneNumberId, echo } = data;
    const to = echo.to;
    const from = echo.from;

    this.logger.log(`[CoexEcho] Processing echo ${echo.id} from ${from} to ${to}`);

    try {
      await this.prisma.executeInTenantSchema(
        schemaName,
        `INSERT INTO whatsapp_webhook_events (event_type, payload_json, dedupe_key, processing_status, processed_at)
         VALUES ($1, $2, $3, 'processed', NOW())
         ON CONFLICT (dedupe_key) DO NOTHING`,
        ['coex_echo', JSON.stringify(echo), `echo:${echo.id}`],
      );

      await this.prisma.executeInTenantSchema(
        schemaName,
        `INSERT INTO contacts (external_id, channel_type, phone, first_contact_at, last_contact_at, updated_at)
         VALUES ($1, 'whatsapp', $2, NOW(), NOW(), NOW())
         ON CONFLICT (channel_type, external_id)
         DO UPDATE SET last_contact_at = NOW(), updated_at = NOW()`,
        [to, to],
      );

      // Forward as outbound echo — the API stores it in the conversation
      // timeline but skips AI processing when metadata.source = 'waba_echo'
      await this.forwardToConversationsService({
        id: `echo-${echo.id}`,
        tenantId,
        channelType: 'whatsapp',
        channelAccountId: phoneNumberId,
        contactId: to,
        conversationId: '',
        direction: 'outbound',
        content: this.parseContent(echo),
        timestamp: new Date(parseInt(echo.timestamp) * 1000),
        status: 'sent',
        metadata: {
          waMessageId: echo.id,
          phoneNumberId,
          source: 'waba_echo',
        },
      });
    } catch (error: any) {
      this.logger.error(`[CoexEcho] Failed echo ${echo.id}: ${error.message}`);
      throw error;
    }
  }

  /**
   * Process a history sync chunk from the coexistence onboarding.
   *
   * Meta delivers history in phases:
   *   Phase 0 = last 24 hours
   *   Phase 1 = days 1–90
   *   Phase 2 = days 90–180
   *
   * Each phase arrives in numbered chunks (may be out of order).
   * progress=100 means sync is complete for all phases.
   *
   * Text messages: up to 180 days.
   * Media (with media_id): only last 14 days.
   * Media older than 14d: metadata only (type, timestamp), no file.
   */
  private async processCoexHistory(data: any) {
    const { tenantId, schemaName, phoneNumberId, phase, chunkOrder, progress, threads } = data;

    this.logger.log(
      `[CoexHistory] Processing phase=${phase} chunk=${chunkOrder} progress=${progress}% ` +
      `(${threads.length} threads) for tenant ${tenantId}`,
    );

    let totalMessages = 0;

    try {
      for (const thread of threads) {
        const contactPhone = thread.id;
        const messages = thread.messages || [];

        // Upsert the contact
        await this.prisma.executeInTenantSchema(
          schemaName,
          `INSERT INTO contacts (external_id, channel_type, phone, first_contact_at, last_contact_at, updated_at)
           VALUES ($1, 'whatsapp', $2, NOW(), NOW(), NOW())
           ON CONFLICT (channel_type, external_id)
           DO UPDATE SET last_contact_at = GREATEST(contacts.last_contact_at, NOW()), updated_at = NOW()`,
          [contactPhone, contactPhone],
        );

        for (const msg of messages) {
          const isFromBusiness = msg.from === phoneNumberId || msg.from !== contactPhone;
          const direction = isFromBusiness ? 'outbound' : 'inbound';

          // Forward each historical message to API for storage.
          // metadata.source = 'historical' tells the API to store it
          // without triggering AI, automations, or session logic.
          await this.forwardToConversationsService({
            id: `hist-${msg.id || `${contactPhone}-${msg.timestamp}`}`,
            tenantId,
            channelType: 'whatsapp',
            channelAccountId: phoneNumberId,
            contactId: contactPhone,
            conversationId: '',
            direction,
            content: this.parseContent(msg),
            timestamp: new Date(parseInt(msg.timestamp) * 1000),
            status: msg.history_context?.status || 'read',
            metadata: {
              waMessageId: msg.id,
              phoneNumberId,
              source: 'historical',
              historyPhase: phase,
              historyChunk: chunkOrder,
            },
          });

          totalMessages++;
        }
      }

      // Audit log for the chunk
      await this.prisma.executeInTenantSchema(
        schemaName,
        `INSERT INTO whatsapp_webhook_events (event_type, payload_json, dedupe_key, processing_status, processed_at)
         VALUES ($1, $2, $3, 'processed', NOW())
         ON CONFLICT (dedupe_key) DO NOTHING`,
        [
          'coex_history',
          JSON.stringify({ phase, chunkOrder, progress, threadCount: threads.length, messageCount: totalMessages }),
          `hist:${phoneNumberId}:p${phase}:c${chunkOrder}`,
        ],
      );

      // Update sync progress in Redis
      if (progress === 100) {
        await this.redis.setex(
          `coex:sync:${tenantId}:${phoneNumberId}`,
          86400,
          JSON.stringify({ phase, chunkOrder, progress: 100, completedAt: new Date().toISOString() }),
        );
        this.logger.log(`[CoexHistory] Sync COMPLETE for tenant ${tenantId}`);
      }

      this.logger.log(`[CoexHistory] Stored ${totalMessages} messages from ${threads.length} threads`);
    } catch (error: any) {
      this.logger.error(`[CoexHistory] Failed phase=${phase} chunk=${chunkOrder}: ${error.message}`);
      throw error;
    }
  }

  /**
   * Process contact sync from the WhatsApp Business App.
   *
   * Actions:
   * - 'add': New contact from the app's address book
   * - 'update': Contact name or details changed in the app
   * - 'remove': Contact deleted from the app (we keep it, mark inactive)
   *
   * After initial batch, incremental updates arrive in real-time.
   */
  private async processCoexContacts(data: any) {
    const { tenantId, schemaName, contacts } = data;
    this.logger.log(`[CoexContacts] Processing ${contacts.length} contact(s) for tenant ${tenantId}`);

    let added = 0;
    let updated = 0;

    try {
      for (const entry of contacts) {
        const contact = entry.contact || {};
        const action = entry.action;
        const phone = contact.phone_number;
        const fullName = contact.full_name || contact.first_name || null;

        if (!phone) continue;

        if (action === 'add' || action === 'update') {
          await this.prisma.executeInTenantSchema(
            schemaName,
            `INSERT INTO contacts (external_id, channel_type, name, phone, first_contact_at, last_contact_at, updated_at)
             VALUES ($1, 'whatsapp', $2, $3, NOW(), NOW(), NOW())
             ON CONFLICT (channel_type, external_id)
             DO UPDATE SET
               name = COALESCE(EXCLUDED.name, contacts.name),
               updated_at = NOW()`,
            [phone, fullName, phone],
          );
          if (action === 'add') added++;
          else updated++;
        }
        // 'remove': we don't delete — the contact may have conversations.
        // A future enhancement could set an is_active flag.
      }

      await this.prisma.executeInTenantSchema(
        schemaName,
        `INSERT INTO whatsapp_webhook_events (event_type, payload_json, dedupe_key, processing_status, processed_at)
         VALUES ($1, $2, $3, 'processed', NOW())
         ON CONFLICT (dedupe_key) DO NOTHING`,
        [
          'coex_contacts',
          JSON.stringify({ count: contacts.length, added, updated }),
          `contacts:${tenantId}:${Date.now()}`,
        ],
      );

      this.logger.log(`[CoexContacts] Done: ${added} added, ${updated} updated`);
    } catch (error: any) {
      this.logger.error(`[CoexContacts] Failed: ${error.message}`);
      throw error;
    }
  }

  private parseContent(message: any): any {
    switch (message.type) {
      case 'text':
        return { type: 'text', text: message.text?.body || '' };
      case 'image':
        return { type: 'image', mediaUrl: message.image?.id, caption: message.image?.caption, mimeType: message.image?.mime_type };
      case 'audio':
        return { type: 'audio', mediaUrl: message.audio?.id, mimeType: message.audio?.mime_type };
      case 'video':
        return { type: 'video', mediaUrl: message.video?.id, caption: message.video?.caption, mimeType: message.video?.mime_type };
      case 'document':
        return { type: 'document', mediaUrl: message.document?.id, filename: message.document?.filename, mimeType: message.document?.mime_type };
      case 'location':
        return { type: 'location', latitude: message.location?.latitude, longitude: message.location?.longitude, text: message.location?.name };
      case 'button':
        return { type: 'text', text: message.button?.text || '' };
      case 'interactive':
        // WhatsApp Flow completion (opt-in one-step booking): forward the submitted
        // fields so the booking engine can fast-forward to confirm. Mirrors the API's
        // whatsapp.adapter parseMessageContent — sentinel text + interactiveReply.data.
        if (message.interactive?.type === 'nfm_reply') {
          let flowData: Record<string, unknown> = {};
          try {
            flowData = JSON.parse(message.interactive.nfm_reply?.response_json || '{}');
          } catch { /* malformed Flow payload → empty → text fallback downstream */ }
          return {
            type: 'text',
            text: '__flow_response__',
            interactiveReply: {
              type: 'flow_response',
              flowToken: (flowData as any)?.flow_token || message.interactive.nfm_reply?.flow_token,
              data: flowData,
            },
          };
        }
        return { type: 'text', text: message.interactive?.button_reply?.title || message.interactive?.list_reply?.title || '' };
      default:
        return { type: 'text', text: `[${message.type}]` };
    }
  }
}
