/**
 * Numbers Meta disconnected on its side (`providerDisconnected` on
 * `GET /channels/whatsapp/status`). The typical case is a coexistence number
 * whose WhatsApp Business app was not opened for ~14 days: the number used to
 * drop out of the panel — or, before that, keep saying "Conectado" — with
 * nothing telling the owner why or what to do.
 */

export interface ProviderDisconnectedNumber {
    accountId: string;
    label: string;
    /** Meta's `account_update` event. */
    event: string;
    /** Meta's coexistence reason, when it sent one. */
    reason: string | null;
    at: string | null;
}

/** Reasons and events the panel has its own explanation for. */
export const EXPLAINED_PROVIDER_DISCONNECTS = [
    "PRIMARY_INACTIVITY",
    "ACCOUNT_DISCONNECTED",
    "PARTNER_REMOVED",
    "PARTNER_APP_UNINSTALLED",
    "ACCOUNT_DELETED",
] as const;

export type ProviderDisconnectExplanation = typeof EXPLAINED_PROVIDER_DISCONNECTS[number] | "generic";

function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

/** The provider-disconnected numbers of a status response, in either shape it comes in. */
export function readProviderDisconnected(status: unknown): ProviderDisconnectedNumber[] {
    if (!isRecord(status)) return [];
    const data = isRecord(status.data) ? status.data : status;
    const list = Array.isArray(data.providerDisconnected) ? data.providerDisconnected : [];
    const result: ProviderDisconnectedNumber[] = [];
    for (const entry of list) {
        if (!isRecord(entry) || typeof entry.accountId !== "string" || typeof entry.event !== "string") continue;
        const phone = typeof entry.displayPhoneNumber === "string" && entry.displayPhoneNumber.trim() ? entry.displayPhoneNumber.trim() : null;
        const name = typeof entry.displayName === "string" && entry.displayName.trim() ? entry.displayName.trim() : null;
        result.push({
            accountId: entry.accountId,
            label: phone && name && name !== phone ? `${name} (${phone})` : phone || name || entry.accountId,
            event: entry.event,
            reason: typeof entry.reason === "string" ? entry.reason : null,
            at: typeof entry.at === "string" ? entry.at : null,
        });
    }
    return result;
}

/** Which explanation to show: Meta's reason first (it is the more precise), then the event. */
export function providerDisconnectExplanation(entry: Pick<ProviderDisconnectedNumber, "event" | "reason">): ProviderDisconnectExplanation {
    const known = EXPLAINED_PROVIDER_DISCONNECTS as readonly string[];
    if (entry.reason && known.includes(entry.reason)) return entry.reason as ProviderDisconnectExplanation;
    if (known.includes(entry.event)) return entry.event as ProviderDisconnectExplanation;
    return "generic";
}
