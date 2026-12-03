/**
 * ═══ NUMBERS META DISCONNECTED ON ITS SIDE ═══
 *
 * When Meta sends an `account_update` that cuts a WABA (PARTNER_REMOVED — for
 * coexistence, typically the WhatsApp Business app not opened for ~14 days —,
 * PARTNER_APP_UNINSTALLED, ACCOUNT_DELETED), the `whatsapp` service marks the
 * channel `disconnected`, deactivates its `channel_accounts` row and stamps
 * `metadata.provider_disconnect = { event, reason, initiated_by, at }`.
 *
 * `GET /channels/whatsapp/status` lists only active accounts, so such a number
 * simply vanished from the panel with nothing saying why. This projection is
 * what the status endpoint adds (`providerDisconnected`) so the panel can say
 * "Meta disconnected this number, and here is how to bring it back". A
 * reconnection clears the stamp (and reactivates the row), so it disappears.
 */

export interface ProviderDisconnectedNumber {
    readonly accountId: string;
    readonly displayName: string;
    readonly displayPhoneNumber: string | null;
    /** Meta's `account_update` event, e.g. PARTNER_REMOVED. */
    readonly event: string;
    /** Meta's `disconnection_info.reason` (coexistence), e.g. PRIMARY_INACTIVITY. */
    readonly reason: string | null;
    readonly at: string | null;
}

export interface InactiveAccountRow {
    readonly accountId: string;
    readonly displayName: string | null;
    readonly isActive: boolean | null;
    readonly metadata: unknown;
}

const CODE = /^[A-Z_]{1,64}$/;

function code(value: unknown): string | null {
    return typeof value === 'string' && CODE.test(value) ? value : null;
}

/** The provider-disconnected numbers among `rows`, newest first. Pure. */
export function providerDisconnectedNumbers(rows: readonly InactiveAccountRow[]): ProviderDisconnectedNumber[] {
    const result: Array<ProviderDisconnectedNumber & { sortKey: number }> = [];
    for (const row of rows) {
        if (row.isActive !== false) continue;
        const metadata = (row.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Record<string, unknown>;
        const marker = metadata.provider_disconnect;
        if (!marker || typeof marker !== 'object' || Array.isArray(marker)) continue;
        const event = code((marker as Record<string, unknown>).event);
        if (!event) continue;
        const atRaw = (marker as Record<string, unknown>).at;
        const at = typeof atRaw === 'string' && !Number.isNaN(Date.parse(atRaw)) ? new Date(atRaw).toISOString() : null;
        const phone = typeof metadata.displayPhoneNumber === 'string' && metadata.displayPhoneNumber.trim()
            ? metadata.displayPhoneNumber.trim() : null;
        result.push({
            accountId: row.accountId,
            displayName: row.displayName || phone || row.accountId,
            displayPhoneNumber: phone,
            event,
            reason: code((marker as Record<string, unknown>).reason),
            at,
            sortKey: at ? Date.parse(at) : 0,
        });
    }
    return result
        .sort((a, b) => b.sortKey - a.sortKey)
        .map(({ sortKey: _sortKey, ...entry }) => entry);
}
