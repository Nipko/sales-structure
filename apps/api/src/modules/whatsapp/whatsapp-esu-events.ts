/**
 * Events the API raises for what the `whatsapp` service tells it about an
 * Embedded Signup connection (`POST /internal/whatsapp-signup-completed`,
 * `POST /internal/whatsapp-provider-disconnected`). The internal controller
 * only validates and emits; `WhatsappEsuFollowupService` does the work, so the
 * internal module needs no dependency on the WhatsApp module.
 */

/** A number finished Embedded Signup: seed the starter templates of its WABA. */
export const WHATSAPP_SIGNUP_COMPLETED = 'whatsapp.signup.completed';

export interface WhatsappSignupCompletedEvent {
    tenantId: string;
    phoneNumberId: string;
}

/**
 * Meta cut the connection on its side (an `account_update` the `whatsapp`
 * service already applied: channel rows `disconnected`, routing account
 * inactive). Tell the tenant's admins, who are the only ones who can reconnect.
 */
export const WHATSAPP_PROVIDER_DISCONNECTED = 'whatsapp.provider.disconnected';

/**
 * The Meta `account_update` events the service treats as "Meta disconnected
 * us". TWIN: `PROVIDER_DISCONNECT_EVENTS` in apps/whatsapp webhook.processor.ts.
 */
export const WHATSAPP_PROVIDER_DISCONNECT_EVENTS = ['PARTNER_REMOVED', 'PARTNER_APP_UNINSTALLED', 'ACCOUNT_DELETED'] as const;

export type WhatsappProviderDisconnectEvent = typeof WHATSAPP_PROVIDER_DISCONNECT_EVENTS[number];

export function isWhatsappProviderDisconnectEvent(value: unknown): value is WhatsappProviderDisconnectEvent {
    return typeof value === 'string' && (WHATSAPP_PROVIDER_DISCONNECT_EVENTS as readonly string[]).includes(value);
}

export interface WhatsappProviderDisconnectedEvent {
    tenantId: string;
    wabaId: string;
    /** The routing accounts the service deactivated. */
    phoneNumberIds: string[];
    event: WhatsappProviderDisconnectEvent;
    /** Meta's `disconnection_info.reason` (coexistence only), e.g. PRIMARY_INACTIVITY. */
    reason: string | null;
}
