/**
 * Parallext API Client
 * 
 * Centralized HTTP client for all dashboard → API communication.
 * Handles JWT auth headers, token refresh, and error handling.
 */

import type { VerticalDefinitions } from "./vertical-catalog";
import type { ReadinessCurrentResponse, ReadinessHistoryEntry } from "@/lib/readiness-panel";
import type { GoLiveStatus } from "@/lib/go-live";
import type {
    BusinessFactDefault, BusinessFactVersion, BusinessFactWriteResponse, RequirementDetailResponse,
} from "@/lib/readiness-forms";
import type { NotifySummary, PendingFilter, PendingList, PendingQuestion, PendingStoreResponse } from "@/lib/pending-knowledge";
import type { RehearsalRun, RehearsalRunDetail } from "@/lib/rehearsal";
import type { CopilotApproveResponse, CopilotFilter, CopilotProposal, CopilotProposalList, CopilotRunSummary } from "@/lib/onboarding-copilot";
import type { AgentAssessment, AgentConfigurationChange, AgentConfigurationProposal, AgentContentProposal, AppliedAgentConfiguration, AppliedAgentContentObject, AgentOperationAvailability, AgentQualityAttentionSummary, AgentQualityOverview, AgentQualitySignal, GuidedTourId, AgentConfigurationWorkspace, SaveAgentDraftRequest, SavedAgentDraft } from "@parallext/shared";
import type { QualityAssistantTarget } from "@/lib/quality-assistant-contract";
import type { LearningImport, LearningReviewHistory, LearningWorkspaceData } from "@/lib/agent-learning";
import type { KnowledgeConflictOverview, KnowledgeConflictReview } from "@/lib/knowledge-conflicts";
import type { ToolApprovalItem } from "@/lib/tool-approvals";
import type { OperationalNotice, OperationalNoticeList, NoticeReviewRequest } from './operational-notices';
import type { DiscardAgentDraftRequest } from '@parallext/shared';
import type { AgentReleaseDetail, AgentReleaseListItem, AgentReleaseRequest, AgentReleaseReviewRequest } from './agent-release-review';
import type { AgentPublicationHistory, AgentPublicationReceipt, PublishAgentConfigurationRequest, RollbackAgentConfigurationRequest } from './agent-publication';
import type { DispatchReconciliationQueue, DispatchResolution, DispatchResolutionExport, DispatchResolutionReceipt, DispatchRolloutRequest, DispatchRolloutState } from './dispatch-operations';
import type { NotificationPreferences } from './notification-preferences';
import type { CommunicationDraft, CommunicationLanguage, CommunicationPage, CommunicationRecipient, PlatformCommunication } from "./platform-communications";

const BASE_URL = process.env.NEXT_PUBLIC_API_URL || "https://api.parallly-chat.cloud/api/v1";

// Settings uses form names; the CRM service accepts a camelCase DTO and returns
// database column names. Keep that boundary here for settings and Inbox readers.
function customAttributeInput(data: Record<string, unknown>) {
    return {
        entityType: data.entityType ?? data.entity_type,
        attributeKey: data.attributeKey ?? data.attribute_key,
        attributeLabel: data.attributeLabel ?? data.label,
        attributeType: data.attributeType ?? data.data_type,
        options: data.options,
        required: data.required ?? data.is_required,
    };
}

function customAttributeView(row: Record<string, unknown>) {
    return {
        ...row,
        key: row.attribute_key ?? row.key,
        label: row.attribute_label ?? row.label,
        data_type: row.attribute_type ?? row.data_type,
        is_required: row.required ?? row.is_required,
    };
}

/**
 * Payment operators the platform can NAME. 'mercadopago' sobrevive como valor
 * LEGADO de solo lectura (historial de pagos/suscripciones viejas y el
 * enlace-de-pago del tenant): esta RETIRADO como PSP de plataforma y el ruteo
 * jamas lo devuelve para un cobro nuevo.
 */
export type PaymentProviderName = 'mercadopago' | 'stripe' | 'wompi' | 'mock';

export type PaymentProviderRefunds = 'full' | 'void_only' | 'none';

/** What an operator can actually do — the UI branches on capabilities, never on the name. */
export type PaymentProviderCapabilities = {
    nativeSubscriptions: boolean;
    storedPaymentSources: boolean;
    planCatalog: boolean;
    changePlanInPlace: boolean;
    pauseResume: boolean;
    nativeProration: boolean;
    refunds: PaymentProviderRefunds;
    asyncSettlement: boolean;
    /** Empty array = no known restriction. */
    currencies: string[];
    unattendedMethods: string[];
    requiresAcceptanceTokens: boolean;
    /** ISO-3166-1 alpha-2. Empty array = unrestricted. */
    countries: string[];
};

/** Wompi methods that ship behind independent runtime flags. */
export type WompiMethodFlags = {
    card: boolean;
    nequi: boolean;
    bancolombiaTransfer: boolean;
};

/** The editable part of the operator switch (L0 + L1 + method flags). */
export type ProviderRoutingSettings = {
    providersEnabled: Record<PaymentProviderName, boolean>;
    /** ISO-2 country → provider, plus the '*' catch-all row. */
    defaultByCountry: Record<string, PaymentProviderName>;
    wompiMethods: WompiMethodFlags;
};

/**
 * GET and PUT /billing-admin/providers both answer with this shape: the settings
 * plus `available` (adapter registration + capabilities per provider).
 */
export type ProviderRoutingConfig = ProviderRoutingSettings & {
    available: Array<{
        name: PaymentProviderName;
        registered: boolean;
        capabilities: PaymentProviderCapabilities;
    }>;
};

export type ProviderRoutingPatch = {
    providersEnabled?: Partial<Record<PaymentProviderName, boolean>>;
    /**
     * ISO-2 country → provider. `null` deletes that country rule, which makes the
     * country resolve through '*'. The '*' row itself cannot be deleted: sending
     * `"*": null` answers 400 `catch_all_required`.
     */
    defaultByCountry?: Record<string, PaymentProviderName | null>;
    wompiMethods?: Partial<WompiMethodFlags>;
};

export type IntegrationRailStatus = {
    certified: string[];
    registered: string[];
    certifiedWithoutAdapter: string[];
    adapterWithoutCertification: string[];
};

export type IntegrationOutboxAttention = {
    id: string;
    provider: string;
    operation: string;
    status: string;
    attempts: number;
    lastError?: string;
    createdAt: string;
};

export type IntegrationOutboxOverview = {
    tenants: Array<{
        tenantId: string;
        tenantName: string;
        byStatus: Record<string, number>;
        attention: IntegrationOutboxAttention[];
    }>;
};

export type PaymentProviderStatusEntry = {
    enabled: boolean;
    registered: boolean;
    countries: string[];
    currencies: string[];
    nativeSubscriptions: boolean;
    refunds: PaymentProviderRefunds;
    /** Credential state for Wompi and Stripe; environment is reported by Wompi. */
    environment?: 'sandbox' | 'production' | 'unconfigured';
    configured?: boolean;
    webhookConfigured?: boolean;
};

/** GET /billing-admin/provider-status. */
export type PaymentProvidersStatus = {
    providers: Partial<Record<PaymentProviderName, PaymentProviderStatusEntry>>;
    routing: {
        defaultByCountry: Record<string, PaymentProviderName>;
        wompiMethods: WompiMethodFlags;
    };
};

/**
 * GET /billing/public/config — the checkout contract resolved at REQUEST time.
 *
 * This is the only authority on which operator the browser must talk to and
 * with which publishable key: `NEXT_PUBLIC_*` values are baked into the bundle
 * at build time, so a form reading its key from env could never follow a
 * runtime operator switch.
 */
export type BillingPublicConfig = {
    provider: PaymentProviderName;
    /** Country the routing actually resolved (never null — defaults to CO). */
    country: string;
    /** Publishable key only. Null when the operator has no credentials loaded. */
    publicKey: string | null;
    environment: 'sandbox' | 'production' | 'unconfigured' | null;
    /** Enabled methods, named as in the switch flags: `card`, `nequi`, `bancolombiaTransfer`. */
    methods: string[];
    /** Charges settle asynchronously — the UI shows a pending state instead of assuming success. */
    asyncSettlement: boolean;
    requiresAcceptanceTokens: boolean;
};

export type BillingMarket = {
    country: string | null;
    provider: 'wompi' | 'stripe' | null;
    source: 'edge' | 'unknown';
    supportedCountries: string[];
};

export type PaymentSourceKind = 'card' | 'nequi' | 'bancolombia_transfer' | 'daviplata';

export type PaymentSourceStatus = 'available' | 'pending_auth' | 'declined' | 'voided' | 'error';

/** A reusable instrument stored by the API. Provider ids never reach the browser. */
export type StoredPaymentSource = {
    id: string;
    kind: PaymentSourceKind;
    status: PaymentSourceStatus;
    brand?: string | null;
    last4?: string | null;
    expMonth?: number | null;
    expYear?: number | null;
    phoneMasked?: string | null;
    isDefault: boolean;
    createdAt: string;
};

/**
 * Habeas data contracts (Colombian law) the checkout must display, with a
 * checkbox each, before it may store any payment method. Permalinks and their
 * versions travel to the browser; provider acceptance tokens stay server-side
 * behind a one-use, tenant-bound consent id.
 */
export type PaymentAcceptanceContracts = {
    provider: PaymentProviderName;
    /** One-use, tenant/provider-bound proof that these exact contract versions were shown. */
    consentId: string;
    expiresAt: string;
    endUserPolicy: { permalink: string; type: string; version: string };
    personalDataAuth: { permalink: string; type: string; version: string };
};

export type AddPaymentSourceResult = {
    id: string;
    status: PaymentSourceStatus;
    /** Wallets are approved out of band (the customer taps accept in their bank app). */
    requiresAuthorization: boolean;
    authorizationUrl?: string;
};

export type BillingCheckoutHandoff = {
    status: 'pending_auth' | 'trialing' | 'active';
    requiresPaymentMethod: boolean;
    planSlug: string;
    billingCycle: 'monthly' | 'annual';
};

export type CompleteOnboardingResult = {
    accessToken?: string;
    refreshToken?: string;
    user?: { tenantId?: string; [key: string]: unknown };
    verticalConfig?: unknown;
    coupon?: { applied: boolean; freeMonths?: number };
    billingCheckout?: BillingCheckoutHandoff;
};

export type TenantPaymentProvider = "mercadopago" | "wompi";

export type TenantPaymentProviderConfig = {
    provider: TenantPaymentProvider;
    connected: boolean;
    /** Ready means new links may be created; existing payment state remains readable otherwise. */
    ready: boolean;
    /** The remote merchant/account credentials were checked by the backend. */
    verified: boolean;
    /** Secrets are never returned; booleans and masked markers only drive the UI. */
    webhookConfigured: boolean;
    /** Credentials and callback URL are complete enough for an explicit activation step. */
    activationReady?: boolean;
    /** The admin explicitly confirmed that the callback URL was installed at the provider. */
    webhookAcknowledged?: boolean;
    /**
     * When a webhook from this provider last authenticated. Unlike
     * `webhookAcknowledged` — which the admin self-declares by clicking
     * Activate — this is provider evidence. Absent while acknowledged means the
     * rail looks configured and no event has ever actually arrived.
     */
    lastWebhookAt?: string;
    publicKey?: string;
    accountEmail?: string;
    merchantName?: string;
    environment?: "sandbox" | "production";
    webhookUrl?: string;
    verifiedAt?: string;
    accessToken?: "***";
    webhookSecret?: "***";
    privateKey?: "***";
    eventsSecret?: "***";
};

/** Un anticipo NO es una venta cobrada: por eso son cuatro números y no uno. */
export interface SalesMoneySummary {
    currency: string;
    collectedCents: number;
    refundedCents: number;
    netCents: number;
    fromDepositsCents: number;
    fromFullPaymentsCents: number;
    outstandingCents: number;
    inProgressCents: number;
    lostCents: number;
    counts: { paid: number; withDeposit: number; inProgress: number; lost: number };
}

export type TenantPaymentsConfig = {
    version?: 2;
    provider?: TenantPaymentProvider;
    activeProvider?: TenantPaymentProvider;
    connected: boolean;
    ready?: boolean;
    verified?: boolean;
    publicKey?: string;
    accountEmail?: string;
    environment?: "sandbox" | "production";
    webhookUrl?: string;
    /** Legacy top-level projection of the active provider. */
    webhookConfigured?: boolean;
    /**
     * The backend spreads the active provider's state at the top level too, so
     * these arrive flat. Declared because consumers legitimately read them when
     * there is no providers map (v1 payloads).
     */
    activationReady?: boolean;
    webhookAcknowledged?: boolean;
    providers?: Partial<Record<TenantPaymentProvider, TenantPaymentProviderConfig>>;
};

export type MercadoPagoTenantPaymentConfigInput = {
    provider: "mercadopago";
    activate?: boolean;
    accessToken?: string;
    publicKey?: string;
    webhookSecret?: string;
};

export type WompiTenantPaymentConfigInput = {
    provider: "wompi";
    activate?: boolean;
    environment?: "sandbox" | "production";
    publicKey?: string;
    privateKey?: string;
    eventsSecret?: string;
};

export type TenantPaymentConfigInput =
    | MercadoPagoTenantPaymentConfigInput
    | WompiTenantPaymentConfigInput;

export type ResourceRentalType = "vehicle_rental" | "pet_boarding";
export type ResourceRentalStatus =
    | "pending_review"
    | "reserved"
    | "picked_up"
    | "returned"
    | "checked_in"
    | "checked_out"
    | "rejected"
    | "cancelled";

export type RentalEligibilityStatus = "pending" | "verified" | "rejected" | "not_required";
export type RentalEligibilityDimension = "identity" | "driverLicense" | "insurance" | "payment";

export interface ResourceRentalEvent {
    id: string;
    event_type: string;
    from_status?: ResourceRentalStatus | null;
    to_status?: ResourceRentalStatus | null;
    actor_type: "tenant_user" | "agent" | "customer" | "system";
    payload?: Record<string, unknown>;
    created_at: string;
}

export interface ResourceRentalInspection {
    id: string;
    inspection_type: "pickup" | "return";
    odometer: number;
    fuel_percent?: number | null;
    condition_notes: string;
    media_ids: string[];
    handoff_method: "otp" | "signature" | "manual";
    handoff_evidence_ref: string;
    created_at: string;
}

export interface ResourceRentalDamage {
    id: string;
    inspection_id?: string | null;
    description: string;
    status: "reported" | "acknowledged" | "charged" | "resolved" | "dismissed";
    amount_cents?: number | null;
    currency?: string | null;
    media_ids: string[];
    created_at: string;
}

export interface ResourceRental {
    id: string;
    rental_type: ResourceRentalType;
    resource_id: string;
    service_id?: string | null;
    contact_id?: string | null;
    customer_name?: string | null;
    customer_phone?: string | null;
    start_date: string;
    end_date: string;
    status: ResourceRentalStatus;
    version: number;
    notes?: string | null;
    created_at: string;
    updated_at: string;
    resource_name?: string | null;
    vehicle_make?: string | null;
    vehicle_model?: string | null;
    vehicle_year?: number | null;
    pet_name?: string | null;
    pet_species?: string | null;
    service_name?: string | null;
    service_category?: string | null;
    contact_name?: string | null;
    contact_phone?: string | null;
    /**
     * Los datos operativos, con forma declarada.
     *
     * Vivían sueltos en `metadata` y cada llamador los escribía distinto —el
     * panel `driverName`, un import `driver_name`, el agente ninguno—, así que
     * no había dos filas con la misma forma sobre la cual construir pantalla.
     */
    metadata?: {
        details?: {
            driver?: { name: string; licenseNumber?: string; licenseExpiresAt?: string; declaredAge?: number; phone?: string; licenseCountry?: string; licenseClass?: string };
            deposit?: { amountCents: number; currency: string; status: string; withheldReason?: string; evidenceRef?: string };
            contract?: { documentUrl?: string; signed: boolean; signedAt?: string; signatureMethod?: "otp" | "signature" | "manual"; evidenceRef?: string };
            eligibility?: Record<RentalEligibilityDimension, { status: RentalEligibilityStatus; evidenceRef?: string; reason?: string; checkedAt?: string; checkedBy?: string }>;
            pickup?: { scheduledAt?: string; location?: string };
            dropoff?: { scheduledAt?: string; location?: string };
            extras?: string[];
            odometerOut?: number;
            odometerIn?: number;
            unitLabel?: string;
            compatibility?: "social" | "group_only" | "solo";
            groupLabel?: string;
            mealsPerDay?: number;
            belongings?: string[];
        };
    } | null;
    events?: ResourceRentalEvent[];
    inspections?: ResourceRentalInspection[];
    damages?: ResourceRentalDamage[];
}

export interface CreateResourceRentalInput {
    type: ResourceRentalType;
    resourceId: string;
    serviceId?: string;
    contactId?: string;
    customerName?: string;
    customerPhone?: string;
    startDate: string;
    endDate: string;
    notes?: string;
    metadata?: Record<string, unknown>;
}

export type RepairOrderStatus =
    | "intake"
    | "estimating"
    | "awaiting_approval"
    | "approved"
    | "in_progress"
    | "ready"
    | "delivered"
    | "rejected"
    | "cancelled";

export interface RepairLineItem {
    description: string;
    quantity: number;
    unitAmountCents: number;
}

export interface RepairOrderEvent {
    id: string;
    event_type: string;
    from_status?: RepairOrderStatus | null;
    to_status?: RepairOrderStatus | null;
    actor_type: "tenant_user" | "agent" | "system";
    payload?: Record<string, unknown> | null;
    created_at: string;
}

export interface RepairOrder {
    id: string;
    contact_id: string;
    vehicle_id: string;
    appointment_id?: string | null;
    opportunity_id?: string | null;
    conversation_id?: string | null;
    customer_concern: string;
    reported_symptoms: string[];
    inspection?: Record<string, unknown> | null;
    diagnosis_summary?: string | null;
    estimate_line_items: RepairLineItem[];
    estimate_amount_cents?: number | null;
    final_line_items: RepairLineItem[];
    final_amount_cents?: number | null;
    currency: string;
    approval_status: "not_requested" | "pending" | "approved" | "rejected";
    status: RepairOrderStatus;
    assigned_technician_id?: string | null;
    assigned_technician_name?: string | null;
    promised_at?: string | null;
    version: number;
    created_at: string;
    updated_at: string;
    make: string;
    model: string;
    year?: number | null;
    vin?: string | null;
    license_plate?: string | null;
    color?: string | null;
    vehicle_mileage_km?: number | null;
    contact_name?: string | null;
    contact_phone?: string | null;
    events?: RepairOrderEvent[];
}

export interface RepairOrderSummary {
    open: number;
    awaitingApproval: number;
    readyForDelivery: number;
    deliveredLast30Days: number;
}

export interface CreateRepairOrderInput {
    contactId: string;
    vehicle: {
        make: string;
        model: string;
        year?: number;
        vin?: string;
        licensePlate?: string;
        color?: string;
        mileageKm?: number;
    };
    customerConcern: string;
    reportedSymptoms?: string[];
}

// ============================================
// Core fetch with auth + refresh mutex
// ============================================

let refreshPromise: Promise<string | null> | null = null;
export const AUTH_REFRESH_EVENT = "parallly:auth-refreshed";

/** A refresh may rotate credentials, but must never switch the acting session. */
function authSessionIdentity(): string | null {
    if (typeof window === "undefined") return null;
    let user: any = null;
    let claims: any = null;
    try { user = JSON.parse(localStorage.getItem("user") || "null"); } catch { /* legacy cache */ }
    try {
        const payload = localStorage.getItem("accessToken")?.split(".")[1];
        if (payload) claims = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
    } catch { /* Non-JWT test/legacy credentials still have the stored user. */ }
    const userId = claims?.sub ?? user?.id;
    return userId ? JSON.stringify([userId, claims?.sid ?? null, claims?.impersonationSid ?? null]) : null;
}

export async function authFetch(endpoint: string, options: RequestInit = {}, redirectOnUnauthorized = true): Promise<Response> {
    const token = typeof window !== "undefined" ? localStorage.getItem("accessToken") : null;
    const identity = authSessionIdentity();

    const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(options.headers as Record<string, string> || {}),
    };

    if (token) {
        headers["Authorization"] = `Bearer ${token}`;
    }

    const res = await fetch(`${BASE_URL}${endpoint}`, {
        ...options,
        headers,
    });

    if (res.status === 401 && token) {
        if (authSessionIdentity() !== identity) throw new Error("Session changed during request");
        const refreshed = await refreshAccessToken(token);
        if (authSessionIdentity() !== identity) throw new Error("Session changed during request");
        if (refreshed) {
            headers["Authorization"] = `Bearer ${refreshed}`;
            const retried = await fetch(`${BASE_URL}${endpoint}`, { ...options, headers });
            if (retried.status !== 401) return retried;
            if (authSessionIdentity() !== identity || localStorage.getItem("accessToken") !== refreshed) {
                throw new Error("Session changed during request");
            }
            if (!redirectOnUnauthorized) return retried;
        } else if (localStorage.getItem("accessToken") !== token) {
            throw new Error("Session changed during request");
        }
        if (redirectOnUnauthorized && typeof window !== "undefined") {
            localStorage.removeItem("accessToken");
            localStorage.removeItem("refreshToken");
            localStorage.removeItem("user");
            localStorage.removeItem("verticalConfig");
            window.location.href = "/login?expired=1";
        }
    }

    return res;
}

/** All refresh callers share rotation, including the heartbeat and other tabs. */
export async function refreshAccessToken(staleAccessToken?: string | null): Promise<string | null> {
    if (typeof window === "undefined") return null;
    if (refreshPromise) return refreshPromise;

    const expected = staleAccessToken ?? localStorage.getItem("accessToken");
    const identity = authSessionIdentity();
    const rotate = async () => {
        const current = localStorage.getItem("accessToken");
        if (authSessionIdentity() !== identity) throw new Error("Session changed while waiting for refresh");
        // Another request/tab already renewed the credential while this one
        // waited. Rotating the same single-use refresh token revokes sessions.
        if (current && expected && current !== expected) {
            if (!identity) throw new Error("Unknown session changed while waiting for refresh");
            return current;
        }
        return doRefresh();
    };
    refreshPromise = typeof navigator !== "undefined" && navigator.locks?.request
        ? Promise.resolve(navigator.locks.request("parallly-auth-refresh", rotate))
        : rotate();
    try {
        return await refreshPromise;
    } finally {
        refreshPromise = null;
    }
}

async function doRefresh(): Promise<string | null> {
    const refreshToken = typeof window !== "undefined" ? localStorage.getItem("refreshToken") : null;
    if (!refreshToken) return null;

    const res = await fetch(`${BASE_URL}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken }),
    });

    // Logout, a different login or an impersonation swap won while this request
    // was in flight. Never restore its tokens or expire the newer session.
    if (localStorage.getItem("refreshToken") !== refreshToken) {
        throw new Error("Session changed during token refresh");
    }
    if (res.status === 401) return null;
    if (!res.ok) throw new Error("Session refresh temporarily unavailable");

    const data = await res.json();
    if (localStorage.getItem("refreshToken") !== refreshToken) {
        throw new Error("Session changed during token refresh");
    }
    if (data.success && typeof data.data?.accessToken === "string" && data.data.accessToken) {
        localStorage.setItem("accessToken", data.data.accessToken);
        if (data.data.refreshToken) {
            localStorage.setItem("refreshToken", data.data.refreshToken);
        }
        window.dispatchEvent(new CustomEvent(AUTH_REFRESH_EVENT, { detail: data.data }));
        return data.data.accessToken;
    }
    // A broken/partial response is not evidence that the session was revoked.
    throw new Error("Invalid session refresh response");
}

// ============================================
// Public API methods
// ============================================

export const api = {
    getNotificationPreferences: () => apiGet<NotificationPreferences>('/push/preferences'),
    updateNotificationPreferences: (preferences: NotificationPreferences) =>
        apiPut<NotificationPreferences>('/push/preferences', preferences),
    getOperationalNotices: (tenantId:string,filters:{state?:string;conversationId?:string;cursor?:string}={}) => {
        const query=new URLSearchParams(Object.entries(filters).filter((entry):entry is [string,string]=>!!entry[1]));
        return apiGet<OperationalNoticeList>(`/operational-notices/${tenantId}${query.size?`?${query}`:''}`);
    },
    getOperationalNotice: (tenantId:string,noticeId:string) => apiGet<OperationalNotice>(`/operational-notices/${tenantId}/${noticeId}`),
    reviewOperationalNotice: (tenantId:string,noticeId:string,body:NoticeReviewRequest) => apiPost<{reviewId:string;idempotentReplay:boolean;notice:OperationalNotice}>(`/operational-notices/${tenantId}/${noticeId}/reviews`,body),
    getAgentReleases: (tenantId: string, agentId: string) => apiGet<AgentReleaseListItem[]>(`/agent-releases/${tenantId}/agents/${agentId}`),
    getAgentRelease: (tenantId: string, agentId: string, candidateId: string) => apiGet<AgentReleaseDetail>(`/agent-releases/${tenantId}/agents/${agentId}/${candidateId}`),
    prepareAgentRelease: (tenantId: string, agentId: string, body: AgentReleaseRequest) => apiPost<AgentReleaseDetail>(`/agent-releases/${tenantId}/agents/${agentId}`, body),
    reviewAgentRelease: (tenantId: string, agentId: string, candidateId: string, body: AgentReleaseReviewRequest) => apiPost<AgentReleaseDetail>(`/agent-releases/${tenantId}/agents/${agentId}/${candidateId}/review`, body),

    // Publication of an approved candidate, and its rollback. Both are
    // compare-and-swap: the body carries what the caller believes is serving,
    // so a stale expectation answers 409 instead of overwriting somebody else.
    getAgentPublications: (tenantId: string, agentId: string, limit = 20) =>
        apiGet<AgentPublicationHistory>(`/agent-publications/${tenantId}/agents/${agentId}?limit=${limit}`),
    publishAgentConfiguration: (tenantId: string, agentId: string, candidateId: string, body: PublishAgentConfigurationRequest) =>
        apiPost<AgentPublicationReceipt>(`/agent-publications/${tenantId}/agents/${agentId}/candidates/${candidateId}`, body),
    rollbackAgentConfiguration: (tenantId: string, agentId: string, body: RollbackAgentConfigurationRequest) =>
        apiPost<AgentPublicationReceipt>(`/agent-publications/${tenantId}/agents/${agentId}/rollback`, body),

    // --- Durable dispatch rollout, kill switch and reconciliation (super_admin,
    //     platform-wide). How replies leave the system is never a tenant setting,
    //     so these carry no active-tenant context: the queue is read per tenant
    //     from an explicit picker. ---
    getDispatchRollout: () => apiGet<DispatchRolloutState>(`/dispatch-rollout`),
    setDispatchRollout: (body: DispatchRolloutRequest) => apiPut<DispatchRolloutState>(`/dispatch-rollout`, body),
    disableDispatchRollout: () => apiPost<DispatchRolloutState>(`/dispatch-rollout/disable`, {}),
    getDispatchReconciliation: (tenantId: string, params?: { search?: string; limit?: number }) => {
        const query = new URLSearchParams();
        if (params?.search) query.set("search", params.search);
        query.set("limit", String(params?.limit ?? 50));
        return apiGet<DispatchReconciliationQueue>(`/dispatch-rollout/reconciliation/${tenantId}?${query}`);
    },
    resolveDispatchReconciliation: (tenantId: string, dispatchId: string,
        body: { resolution: DispatchResolution; evidence: string; receipt?: string }) =>
        apiPost<DispatchResolutionReceipt>(`/dispatch-rollout/reconciliation/${tenantId}/${dispatchId}`, body),
    // La decisión ya está guardada junto al efecto cuando esto corre: acá sólo
    // se ponen al día las copias al registro global que una exportación previa
    // no completó.
    exportDispatchResolutions: (tenantId: string) =>
        apiPost<DispatchResolutionExport>(`/dispatch-rollout/reconciliation/${tenantId}/export`, {}),

    // --- Auth ---
    login: (email: string, password: string) =>
        apiPost("/auth/login", { email, password }),

    exchangeOAuthCode: (code: string) =>
        apiPost("/auth/exchange-code", { code }),

    googleLogin: (idToken: string) =>
        apiPost("/auth/google", { idToken }),
    forgotPassword: (email: string) =>
        apiPost("/auth/forgot-password", { email }),
    resetPassword: (email: string, code: string, newPassword: string) =>
        apiPost("/auth/reset-password", { email, code, newPassword }),
    changePassword: (currentPassword: string, newPassword: string) =>
        apiPost("/auth/change-password", { currentPassword, newPassword }),
    get2FAStatus: () => apiGet("/auth/2fa/status"),
    setup2FA: () => apiPost("/auth/2fa/setup", {}),
    verifySetup2FA: (code: string) => apiPost("/auth/2fa/verify-setup", { code }),
    disable2FA: (password: string) => apiPost("/auth/2fa/disable", { password }),
    verify2FALogin: (twoFAToken: string, code: string, method: 'totp' | 'email' | 'backup', rememberMe?: boolean) =>
        apiPost("/auth/2fa/verify", { twoFAToken, code, method, rememberMe }),
    send2FAEmail: (twoFAToken: string) => apiPost("/auth/2fa/send-email", { twoFAToken }),
    send2FASms: (twoFAToken: string) => apiPost("/auth/2fa/send-sms", { twoFAToken }),
    regenerateBackupCodes: (password: string) => apiPost("/auth/2fa/backup-codes", { password }),

    listTrustedDevices: () => apiGet("/auth/trusted-devices"),
    revokeTrustedDevice: (deviceId: string) => apiPost(`/auth/trusted-devices/${deviceId}/revoke`, {}),
    revokeAllTrustedDevices: () => apiPost("/auth/trusted-devices/revoke-all", {}),

    checkSso: (email: string) => apiGet<{ ssoAvailable: boolean; tenantId?: string; forceSso?: boolean }>(`/auth/saml/check?email=${encodeURIComponent(email)}`),
    getSsoConfig: () => apiGet("/auth/saml/config"),
    updateSsoConfig: (config: Record<string, any>) => apiPut("/auth/saml/config", config),

    setupPassword: (password: string) =>
        apiPost("/auth/setup-password", { password }),

    sendVerification: () =>
        apiPost("/auth/send-verification", {}),

    verifyEmail: (code: string) =>
        apiPost("/auth/verify-email", { code }),

    // Corregir un correo mal tipeado mientras la cuenta sigue sin verificar.
    changePendingEmail: (email: string) =>
        apiPatch<{ email: string; verificationEmailSent: boolean }>("/auth/pending-email", { email }),

    completeOnboarding: (data: any) =>
        apiPost<CompleteOnboardingResult>("/auth/complete-onboarding", data),

    me: () => apiPost("/auth/me", {}),

    updateProfile: (data: { firstName?: string; lastName?: string; phone?: string; jobTitle?: string }) =>
        apiPost("/auth/update-profile", data),

    // --- Tenant Timezone ---
    getTenantTimezone: () => apiGet("/auth/tenant/timezone"),
    updateTenantTimezone: (timezone: string) => apiPost("/auth/tenant/timezone", { timezone }),

    // --- Setup Wizard ---
    getPersonaTemplates: (tenantId?: string) =>
        apiGet(`/persona/templates${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`),

    // markCompleted:false guarda el agente sin cerrar el asistente (autoguardado del
    // paso "Personalizar", para que el chat de prueba use el agente real).
    applySetupTemplate: (tenantId: string, data: { templateId?: string; customizations?: any; selectedChannels?: string[]; deferredChannel?: string; channelConnectSkippedAt?: string; stage?: string; stageOnly?: boolean; markCompleted?: boolean }) =>
        apiPost(`/persona/${tenantId}/setup-wizard`, data),
    skipSetupWizard: (tenantId: string) =>
        apiPost(`/persona/${tenantId}/setup-wizard/skip`, {}),

    getSetupStatus: (tenantId: string) =>
        apiGet(`/persona/${tenantId}/setup-status`),
    setDemoLinkUsageMode: (tenantId: string, usageMode: 'trial' | 'operational') =>
        apiPost(`/persona/${tenantId}/demo-link/usage-mode`, { usageMode }),
    recordOnboardingEvents: (tenantId: string, data: {
        sessionId: string;
        events: Array<{
            event: 'wizard_step_viewed' | 'wizard_step_advanced' | 'channel_connect_started' | 'channel_connect_abandoned' | 'channel_connect_later';
            step?: 'agent' | 'connect' | 'done' | 'business' | 'test' | 'channel' | 'first_conversations';
            channelType?: 'whatsapp' | 'instagram' | 'messenger' | 'telegram' | 'web_widget';
            detail?: string;
        }>;
    }) => apiPost(`/persona/${tenantId}/onboarding-events`, data),

    // --- Tenants ---
    // Default limit raised from the backend's 20 so super admin views and the
    // tenant selector see every tenant (backend clamps at 500).
    getTenants: (params?: { page?: number; limit?: number }) =>
        apiGet(`/tenants?page=${params?.page ?? 1}&limit=${params?.limit ?? 500}`),
    getTenant: (id: string) => apiGet(`/tenants/${id}`),
    getTenantProvisioningPlans: () =>
        apiGet<Array<'emprendedor' | 'starter' | 'pro' | 'enterprise' | 'custom'>>('/tenants/provisioning-plans'),
    getVerticalDefinitions: () =>
        apiGet<VerticalDefinitions>('/verticals/definitions/all'),
    getTenantUsers: (tenantId: string) => apiGet(`/tenants/${tenantId}/users`),

    // --- Casos de un estudio ---
    // Un caso ES una oportunidad del embudo; lo que cambia es el vocabulario
    // con el que se lee. Sólo lectura: abrir y mover un caso pasa por el motor
    // de transiciones, con las reglas que el estudio configuro.
    listProfessionalCases: (tenantId: string, status?: "open" | "closed" | "all") =>
        apiGet(`/professional-cases/${tenantId}${status && status !== "all" ? `?status=${status}` : ""}`),

    // --- Identidad regional ---
    // El perfil viaja con la PROCEDENCIA de cada valor. Sin ella el dueño ve
    // "Colombia" y no puede distinguir lo que declaró de lo que el sistema
    // puso para poder seguir — que es la diferencia entre un teléfono que se
    // normaliza y uno que no.
    getRegionalProfile: (tenantId: string) => apiGet(`/tenants/${tenantId}/regional/profile`),
    getRegionalReviews: (tenantId: string, status?: string) =>
        apiGet(`/tenants/${tenantId}/regional/reviews${status ? `?status=${status}` : ""}`),
    refreshRegionalReviews: (tenantId: string) =>
        apiPost(`/tenants/${tenantId}/regional/reviews/refresh`, {}),
    resolveRegionalReview: (tenantId: string, reviewId: string, value: string) =>
        apiPost(`/tenants/${tenantId}/regional/reviews/${reviewId}/resolve`, { value }),
    declareRegionalValue: (tenantId: string, field: string, value: string) =>
        apiPost(`/tenants/${tenantId}/regional/declare`, { field, value }),
    adminResetPassword: (userId: string, newPassword: string) =>
        apiPost("/auth/admin/reset-password", { userId, newPassword }),

    // --- Agent Console ---
    getInbox: (tenantId: string, filter?: string) =>
        apiGet(`/agent-console/inbox/${tenantId}${filter ? `?filter=${filter}` : ""}`),
    reopenConversation: (tenantId: string, conversationId: string) =>
        apiPost(`/agent-console/conversation/${tenantId}/${conversationId}/reopen`, {}),

    getConversation: (tenantId: string, id: string) =>
        apiGet(`/agent-console/conversation/${tenantId}/${id}`),

    getToolApprovals: (tenantId: string, conversationId: string) =>
        apiGet<ToolApprovalItem[]>(`/tool-approvals/${tenantId}?conversationId=${encodeURIComponent(conversationId)}&limit=100`),
    decideToolApproval: (tenantId: string, ticketId: string, decision: 'approved' | 'rejected', reason?: string) =>
        apiPost(`/tool-approvals/${tenantId}/${ticketId}/decision`, { decision, reason }),
    resumeToolApproval: (tenantId: string, ticketId: string) =>
        apiPost(`/tool-approvals/${tenantId}/${ticketId}/resume`, {}),

    /**
     * `idempotencyKey` names the PRESS, not the words.
     *
     * Without it the outbox mints a fresh identity per call, so a request the
     * server received but whose answer never arrived becomes a second message
     * on the customer's phone when the agent presses Send again. With it, the
     * retry collides onto the row that already exists.
     *
     * Deliberately not derived from the content: two deliberate "ok"s are two
     * messages, and a key computed from the words would swallow the second.
     */
    sendMessage: (tenantId: string, id: string, content: string, idempotencyKey?: string) =>
        apiPost(`/agent-console/conversation/${tenantId}/${id}/message`,
            idempotencyKey ? { content, idempotencyKey } : { content }),

    assignConversation: (tenantId: string, id: string, agentId: string) =>
        apiPut(`/agent-console/conversation/${tenantId}/${id}/assign`, { agentId }),

    claimConversation: (tenantId: string, id: string) =>
        apiPut(`/agent-console/conversation/${tenantId}/${id}/claim`, {}),

    resolveConversation: (tenantId: string, id: string) =>
        apiPut(`/agent-console/conversation/${tenantId}/${id}/resolve`, {}),

    // "Devolver al bot": unassigns the conversation and hands it back to the AI.
    returnConversationToAI: (tenantId: string, id: string) =>
        apiPut(`/agent-console/conversation/${tenantId}/${id}/return-to-ai`, {}),

    // Contact card of the inbox side panel (empresa, ciudad, redes, notas rapidas).
    updateInboxContactMetadata: (tenantId: string, conversationId: string, metadata: Record<string, string>) =>
        apiPut(`/agent-console/conversation/${tenantId}/${conversationId}/contact-metadata`, { metadata }),

    addNote: (tenantId: string, id: string, content: string) =>
        apiPost(`/agent-console/conversation/${tenantId}/${id}/note`, { content }),

    getStats: (tenantId: string, agentId: string) =>
        apiGet(`/agent-console/stats/${tenantId}/${agentId}`),

    getCannedResponses: (tenantId: string) =>
        apiGet(`/agent-console/canned/${tenantId}`),

    getAISuggestion: (tenantId: string, id: string) =>
        apiGet(`/agent-console/conversation/${tenantId}/${id}/suggest`),

    // --- Pipeline ---
    getKanban: (tenantId: string) =>
        apiGet(`/pipeline/kanban/${tenantId}`),

    getAutoProgress: (tenantId: string) => apiGet(`/pipeline/auto-progress/${tenantId}`),
    setAutoProgress: (tenantId: string, enabled: boolean) => apiPut(`/pipeline/auto-progress/${tenantId}`, { enabled }),
    resyncDeals: (tenantId: string) => apiPost(`/pipeline/resync/${tenantId}`, {}),

    getStages: (tenantId: string) =>
        apiGet(`/pipeline/stages/${tenantId}`),

    createDeal: (tenantId: string, data: any) =>
        apiPost(`/pipeline/deals/${tenantId}`, data),

    createOpportunity: (tenantId: string, data: any) =>
        apiPost(`/crm/opportunities/${tenantId}`, data),

    moveDeal: (tenantId: string, dealId: string, stageId: string) =>
        apiPut(`/pipeline/deals/${tenantId}/${dealId}/move`, { stageId }),

    updateDeal: (tenantId: string, dealId: string, data: any) =>
        apiPut(`/pipeline/deals/${tenantId}/${dealId}`, data),

    // --- Pipelines (multi) ---
    listPipelines: (tenantId: string) =>
        apiGet(`/pipeline/pipelines/${tenantId}`),
    createPipeline: (tenantId: string, data: { name: string; description?: string }) =>
        apiPost(`/pipeline/pipelines/${tenantId}`, data),
    updatePipeline: (tenantId: string, pipelineId: string, data: { name?: string; description?: string }) =>
        apiPut(`/pipeline/pipelines/${tenantId}/${pipelineId}`, data),
    deletePipeline: (tenantId: string, pipelineId: string) =>
        apiDelete(`/pipeline/pipelines/${tenantId}/${pipelineId}`),
    getKanbanByPipeline: (tenantId: string, pipelineId: string) =>
        apiGet(`/pipeline/kanban/${tenantId}?pipelineId=${pipelineId}`),
    getStagesByPipeline: (tenantId: string, pipelineId: string) =>
        apiGet(`/pipeline/stages/${tenantId}?pipelineId=${pipelineId}`),

    // --- Automation ---
    getAutomationRules: (tenantId: string) =>
        apiGet(`/automation/rules/${tenantId}`),

    createRule: (tenantId: string, data: any) =>
        apiPost(`/automation/rules/${tenantId}`, data),

    toggleRule: (tenantId: string, ruleId: string, isActive?: boolean) =>
        apiPut(`/automation/rules/${tenantId}/${ruleId}/toggle`, { isActive }),

    deleteRule: (tenantId: string, ruleId: string) =>
        apiDelete(`/automation/rules/${tenantId}/${ruleId}`),

    updateRule: (tenantId: string, ruleId: string, data: any) =>
        apiPut(`/automation/rules/${tenantId}/${ruleId}`, data),

    getRuleExecutions: (tenantId: string, ruleId: string) =>
        apiGet(`/automation/rules/${tenantId}/${ruleId}/executions`),

    getNurturingConfig: (tenantId: string) =>
        apiGet(`/automation/nurturing/${tenantId}`),

    updateNurturingConfig: (tenantId: string, data: any) =>
        apiPut(`/automation/nurturing/${tenantId}`, data),

    // --- Drip Sequences ---
    listDripSequences: (tenantId: string) =>
        apiGet(`/automation/drip-sequences/${tenantId}`),
    getDripSequence: (tenantId: string, id: string) =>
        apiGet(`/automation/drip-sequences/${tenantId}/${id}`),
    createDripSequence: (tenantId: string, data: any) =>
        apiPost(`/automation/drip-sequences/${tenantId}`, data),
    updateDripSequence: (tenantId: string, id: string, data: any) =>
        apiPut(`/automation/drip-sequences/${tenantId}/${id}`, data),
    deleteDripSequence: (tenantId: string, id: string) =>
        apiDelete(`/automation/drip-sequences/${tenantId}/${id}`),
    toggleDripSequence: (tenantId: string, id: string, isActive: boolean) =>
        apiPost(`/automation/drip-sequences/${tenantId}/${id}/toggle`, { isActive }),
    enrollDripContact: (tenantId: string, id: string, data: { contactId: string; conversationId?: string }) =>
        apiPost(`/automation/drip-sequences/${tenantId}/${id}/enroll`, data),
    enrollDripSegment: (tenantId: string, id: string, data: { segmentId: string; cap?: number }) =>
        apiPost(`/automation/drip-sequences/${tenantId}/${id}/enroll-segment`, data),
    unenrollDripContact: (tenantId: string, id: string, contactId: string) =>
        apiPost(`/automation/drip-sequences/${tenantId}/${id}/unenroll`, { contactId }),
    getDripEnrollments: (tenantId: string, id: string, status?: string) =>
        apiGet(`/automation/drip-sequences/${tenantId}/${id}/enrollments${status ? `?status=${status}` : ''}`),

    // --- Public API Keys ---
    listPublicApiKeys: (tenantId: string) =>
        apiGet(`/public-api/keys/${tenantId}`),
    createPublicApiKey: (tenantId: string, data: { name: string; scopes: string[]; expiresAt?: string }) =>
        apiPost(`/public-api/keys/${tenantId}`, data),
    revokePublicApiKey: (tenantId: string, keyId: string) =>
        apiDelete(`/public-api/keys/${tenantId}/${keyId}`),
    rotatePublicApiKey: (tenantId: string, keyId: string) =>
        apiPost(`/public-api/keys/${tenantId}/${keyId}/rotate`, {}),

    // --- Automation Templates ---
    listAutomationTemplates: (category?: string, industry?: string) =>
        apiGet(`/automation/templates${category || industry ? `?${category ? `category=${category}` : ''}${category && industry ? '&' : ''}${industry ? `industry=${industry}` : ''}` : ''}`),
    getAutomationTemplate: (id: string) =>
        apiGet(`/automation/templates/${id}`),
    installAutomationTemplate: (tenantId: string, templateId: string, variables?: Record<string, string>) =>
        apiPost(`/automation/templates/${tenantId}/install`, { templateId, variables }),

    // --- Persona / Agent Config ---
    // --- Onboarding helpers ---
    getWhatsappStatus: () => apiGet(`/channels/whatsapp/status`),
    crawlUrl: (url: string, title?: string, category?: string) => apiPost(`/knowledge/documents/crawl`, { url, title, category }),
    createKnowledgeDoc: (name: string, content: string, category?: string) => apiPost(`/knowledge/documents`, { name, content, category }),
    getActivationMetrics: () => apiGet(`/financials/activation`),

    // --- Multi-Agent ---
    getAgentToolConfigurationSummary: (tenantId: string) => apiGet<import('@parallext/shared').AgentToolConfigurationSummary>(`/persona/${tenantId}/tool-configuration-summary`),
    listAgents: (tenantId: string) => apiGet(`/persona/${tenantId}/agents`),
    // Disconnect ONE specific connected account of a channel type (multi-account).
    disconnectChannelAccount: (channelType: string, accountId: string) =>
        apiDelete(`/channels/${channelType}/account/${encodeURIComponent(accountId)}`),
    getAgent: (tenantId: string, agentId: string) => apiGet(`/persona/${tenantId}/agents/${agentId}`),
    getAgentConfiguration: (tenantId: string, agentId: string) => apiGet<AgentConfigurationWorkspace>(`/persona/${tenantId}/agents/${agentId}/configuration`),
    saveAgentDraft: (tenantId: string, agentId: string, data: SaveAgentDraftRequest) => apiPut<SavedAgentDraft>(`/persona/${tenantId}/agents/${agentId}/configuration/draft`, data),
    /** `immediate` (default): saves reach the serving agent at once. `reviewed`: saves are drafts that go through review and publication. */
    getAgentReviewMode: (tenantId: string) => apiGet<{ mode: "immediate" | "reviewed" }>(`/persona/${tenantId}/agent-review-mode`),
    setAgentReviewMode: (tenantId: string, mode: "immediate" | "reviewed") => apiPost<{ mode: string }>(`/persona/${tenantId}/agent-review-mode`, { mode }),
    discardAgentDraft: (tenantId: string, agentId: string, data: DiscardAgentDraftRequest) => apiPost<AgentConfigurationWorkspace>(`/persona/${tenantId}/agents/${agentId}/configuration/draft/discard`, data),
    createAgent: (tenantId: string, data: any) => apiPost(`/persona/${tenantId}/agents`, data),
    updateAgent: (tenantId: string, agentId: string, data: any) => apiPut(`/persona/${tenantId}/agents/${agentId}`, data),
    deleteAgent: (tenantId: string, agentId: string) => apiDelete(`/persona/${tenantId}/agents/${agentId}`),
    duplicateAgent: (tenantId: string, agentId: string) => apiPost(`/persona/${tenantId}/agents/${agentId}/duplicate`, {}),
    saveAgentAsTemplate: (tenantId: string, agentId: string, name: string, description: string) => apiPost(`/persona/${tenantId}/agents/${agentId}/save-template`, { name, description }),
    listAgentTemplates: (tenantId: string, industry?: string) => apiGet(`/persona/${tenantId}/agent-templates${industry ? `?industry=${encodeURIComponent(industry)}` : ''}`),
    deleteAgentTemplate: (tenantId: string, templateId: string) => apiDelete(`/persona/${tenantId}/agent-templates/${templateId}`),
    getPlanFeatures: (tenantId: string) => apiGet(`/persona/${tenantId}/plan-features`),

    // --- Agent Availability ---
    getAgentLearning: (tenantId: string, agentId: string) => apiGet<LearningWorkspaceData>(`/learning/${tenantId}/${agentId}`),
    importAgentLearning: (tenantId: string, agentId: string, input: LearningImport) => apiPost(`/learning/${tenantId}/${agentId}/import`, input),
    importInboxLearning: (tenantId: string, agentId: string, conversationId: string) => apiPost(`/learning/${tenantId}/${agentId}/inbox`, { conversationId }),
    getLearningOriginal: (tenantId: string, agentId: string, sourceId: string) => apiGet(`/learning/${tenantId}/${agentId}/sources/${sourceId}/original`),
    analyzeLearningExample: (tenantId: string, agentId: string, exampleId: string) => apiPost(`/learning/${tenantId}/${agentId}/examples/${exampleId}/analyze`, {}),
    getLearningReviewHistory: (tenantId: string, agentId: string, exampleId: string) =>
        apiGet<LearningReviewHistory>(`/learning/${tenantId}/${agentId}/examples/${exampleId}/reviews`),
    reviewLearningExample: (tenantId: string, agentId: string, exampleId: string, input: { decision: "approved" | "rejected"; revision: number; note: string; privacyChecked: boolean; correctnessChecked: boolean }) => apiPost(`/learning/${tenantId}/${agentId}/examples/${exampleId}/review`, input),
    reviseLearningExample: (tenantId: string, agentId: string, exampleId: string, revision: number, responsePattern: string) => apiPut(`/learning/${tenantId}/${agentId}/examples/${exampleId}/revision`, { revision, responsePattern }),
    createLearningRelease: (tenantId: string, agentId: string, exampleIds: string[]) => apiPost(`/learning/${tenantId}/${agentId}/releases`, { exampleIds }),
    evaluateLearningRelease: (tenantId: string, agentId: string, releaseId: string) => apiPost(`/learning/${tenantId}/${agentId}/releases/${releaseId}/evaluate`, {}),
    publishLearningRelease: (tenantId: string, agentId: string, releaseId: string, trafficPercent: number) => apiPost(`/learning/${tenantId}/${agentId}/releases/${releaseId}/publish`, { trafficPercent }),
    rollbackLearningRelease: (tenantId: string, agentId: string, releaseId: string) => apiPost(`/learning/${tenantId}/${agentId}/releases/${releaseId}/rollback`, {}),
    withdrawLearningSource: (tenantId: string, agentId: string, sourceId: string) => apiDelete(`/learning/${tenantId}/${agentId}/sources/${sourceId}`),

    updateAgentStatus: (userId: string, status: string) =>
        apiPut(`/agent-console/status/${userId}`, { status }),
    getAgentsWithStatus: (tenantId: string) =>
        apiGet(`/agent-console/agents/${tenantId}/status`),

    // --- Snooze ---
    snoozeConversation: (tenantId: string, convId: string, snoozeUntil: string) =>
        apiPut(`/agent-console/conversation/${tenantId}/${convId}/snooze`, { snoozeUntil }),
    unsnoozeConversation: (tenantId: string, convId: string) =>
        apiPut(`/agent-console/conversation/${tenantId}/${convId}/unsnooze`, {}),

    // --- Archive & Delete ---
    archiveConversation: (tenantId: string, conversationId: string) =>
        apiPut(`/agent-console/conversation/${tenantId}/${conversationId}/archive`, {}),
    deleteConversation: (tenantId: string, conversationId: string) =>
        apiDelete(`/agent-console/conversation/${tenantId}/${conversationId}`),
    deleteMessage: (tenantId: string, conversationId: string, messageId: string) =>
        apiDelete(`/agent-console/conversation/${tenantId}/${conversationId}/message/${messageId}`),
    bulkArchiveConversations: (tenantId: string, ids: string[]) =>
        apiPost(`/agent-console/conversations/${tenantId}/bulk-archive`, { conversationIds: ids }),
    /**
     * Los objetos operativos abiertos del contacto de una conversación: el
     * mismo contrato acotado que recibe el agente en cada turno.
     */
    /** Los callejones sin salida de la navegación. Fire-and-forget. */
    recordNavigationTelemetry: (tenantId: string, events: unknown[]) =>
        apiPost(`/analytics/navigation-telemetry/${tenantId}`, { events }),
    getConversationActiveObjects: (tenantId: string, conversationId: string) =>
        apiGet<{ items: any[] }>(`/conversations/${tenantId}/${conversationId}/active-objects`),
    bulkDeleteConversations: (tenantId: string, ids: string[]) =>
        apiPost(`/agent-console/conversations/${tenantId}/bulk-delete`, { conversationIds: ids }),

    // --- Macros ---
    getMacros: (tenantId: string) => apiGet(`/agent-console/macros/${tenantId}`),
    createMacro: (tenantId: string, data: any) => apiPost(`/agent-console/macros/${tenantId}`, data),
    updateMacro: (tenantId: string, macroId: string, data: any) =>
        apiPut(`/agent-console/macros/${tenantId}/${macroId}`, data),
    executeMacro: (tenantId: string, macroId: string, conversationId: string) =>
        apiPost(`/agent-console/macros/${tenantId}/${macroId}/execute`, { conversationId }),

    // --- Custom Attributes ---
    getCustomAttributes: async (tenantId: string, entityType?: string) => {
        const result = await apiGet(`/crm/custom-attributes/${tenantId}${entityType ? `?entityType=${entityType}` : ''}`);
        return result.success && Array.isArray(result.data)
            ? { ...result, data: result.data.map(customAttributeView) }
            : result;
    },
    createCustomAttribute: (tenantId: string, data: any) =>
        apiPost(`/crm/custom-attributes/${tenantId}`, customAttributeInput(data)),
    updateCustomAttribute: (tenantId: string, id: string, data: any) =>
        apiPut(`/crm/custom-attributes/${tenantId}/${id}`, customAttributeInput(data)),

    // --- Contact Segments ---
    getSegments: (tenantId: string) => apiGet(`/crm/segments/${tenantId}`),
    createSegment: (tenantId: string, data: any) => apiPost(`/crm/segments/${tenantId}`, data),
    updateSegment: (tenantId: string, segmentId: string, data: any) =>
        apiPut(`/crm/segments/${tenantId}/${segmentId}`, data),
    getSegmentContacts: (tenantId: string, segmentId: string, page?: number) =>
        apiGet(`/crm/segments/${tenantId}/${segmentId}/contacts?page=${page || 1}`),

    // --- Scoring Config ---
    getScoringConfig: (tenantId: string) => apiGet(`/crm/scoring-config/${tenantId}`),
    saveScoringConfig: (tenantId: string, data: any) => apiPost(`/crm/scoring-config/${tenantId}`, data),

    // --- Web Chat Widget ---
    // La página del widget hacía `fetch` a mano leyendo el token de
    // localStorage["token"], una clave que NO existe: el cliente guarda el suyo en
    // "accessToken". Mandaba `Bearer null` en cada llamada, así que siempre recibía
    // 401 — y como el catch estaba vacío, se veía como "no tienes widgets" y como un
    // botón de crear que no hacía nada. Pasando por acá se usa la clave correcta y
    // además se hereda el refresh de token.
    listWidgets: (tenantId: string) => apiGet(`/widgets/${tenantId}`),
    createWidget: (tenantId: string, data: any) => apiPost(`/widgets/${tenantId}`, data),
    updateWidget: (tenantId: string, widgetId: string, data: any) =>
        apiPut(`/widgets/${tenantId}/${widgetId}`, data),
    deleteWidget: (tenantId: string, widgetId: string) =>
        apiDelete(`/widgets/${tenantId}/${widgetId}`),
    getWidgetTriggers: (widgetConfigId: string, tenantId?: string) =>
        apiGet(`/widget/triggers/${widgetConfigId}${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`),

    // --- Identity ---
    getMergeSuggestions: (tenantId: string) =>
        apiGet(`/identity/${tenantId}/suggestions`),

    approveMerge: (tenantId: string, suggestionId: string) =>
        apiPost(`/identity/${tenantId}/suggestions/${suggestionId}/approve`, {}),

    rejectMerge: (tenantId: string, suggestionId: string) =>
        apiPost(`/identity/${tenantId}/suggestions/${suggestionId}/reject`, {}),

    getCustomerProfile: (tenantId: string, profileId: string) =>
        apiGet(`/identity/${tenantId}/profiles/${profileId}`),

    getSLAViolations: (tenantId: string) =>
        apiGet(`/pipeline/automation/${tenantId}/sla-violations`),

    // --- Inventory ---
    getInventoryOverview(tenantId: string) {
        return apiGet<any>(`/inventory/overview/${tenantId}`);
    },
    getInventoryProducts(tenantId: string) {
        return apiGet<any[]>(`/inventory/products/${tenantId}`);
    },
    createInventoryProduct(tenantId: string, data: any) {
        return apiPost(`/inventory/products/${tenantId}`, data);
    },
    updateInventoryProduct(tenantId: string, productId: string, data: any) {
        return apiPut(`/inventory/products/${tenantId}/${productId}`, data);
    },
    adjustInventoryStock(tenantId: string, productId: string, data: { type: 'in' | 'out' | 'adjustment', quantity: number, reason: string }) {
        return apiPost(`/inventory/products/${tenantId}/${productId}/stock`, data);
    },
    createInventoryCategory(tenantId: string, data: { name: string, color: string }) {
        return apiPost(`/inventory/categories/${tenantId}`, data);
    },

    // --- Orders ---
    getOrdersOverview(tenantId: string) {
        return apiGet<any>(`/orders/overview/${tenantId}`);
    },
    getOrderContacts(tenantId: string, params?: { search?: string; limit?: number; offset?: number }) {
        const qs = new URLSearchParams();
        Object.entries(params || {}).forEach(([key, value]) => {
            if (value !== undefined && value !== '') qs.set(key, String(value));
        });
        const query = qs.toString();
        return apiGet<{ items: any[]; total: number; limit: number; offset: number; hasMore: boolean }>(
            `/orders/contacts/${tenantId}${query ? `?${query}` : ''}`,
        );
    },
    createOrder(tenantId: string, data: any) {
        return apiPost(`/orders/${tenantId}`, data);
    },
    quoteOrder(tenantId:string,data:any){
        return apiPost<any>(`/orders/quote/${tenantId}`,data);
    },
    recordOrderStockEvidence(tenantId:string,orderId:string,data:{expectedVersion:number;source:string;reason:string;lines:{lineId:string;stockDeducted:number}[]}){
        return apiPost(`/orders/${tenantId}/${orderId}/stock-evidence`,data);
    },
    updateOrderStatus(tenantId: string, orderId: string, status: string,expectedVersion:number) {
        return apiPut(`/orders/${tenantId}/${orderId}/status`, { status,expectedVersion });
    },

    // --- Broadcast ---
    getCampaigns(tenantId: string) {
        return apiGet<any[]>(`/broadcast/campaigns`);
    },
    createCampaign(tenantId: string, data: Record<string, any>) {
        return apiPost<{ id: string }>(`/broadcast/campaigns`, data);
    },
    sendCampaign(tenantId: string, campaignId: string) {
        return apiPost(`/broadcast/campaigns/${campaignId}/launch`, {});
    },
    getAbVariants(tenantId: string, campaignId: string) {
        return apiGet(`/broadcast/campaigns/${campaignId}/variants`);
    },
    selectAbWinner(tenantId: string, campaignId: string, variantId: string) {
        return apiPost(`/broadcast/campaigns/${campaignId}/winner`, { variantId });
    },

    // --- Analytics ---
    /** Commercial overview — real data: leads, hot, ready-to-close, handoffs, LLM cost */
    getCommercialOverview: (tenantId: string) =>
        apiGet<{
            leadsToday: number;
            leadsHot: number;
            leadsReadyToClose: number;
            conversations: number;
            handoffs: number;
            llmCostToday: number;
            messagesProcessed: number;
        }>(`/analytics/commercial-overview/${tenantId}`),

    /** Dashboard overview — includes recentActivity, modelUsage, and agent stats */
    getOverviewStats: (tenantId: string) =>
        apiGet(`/analytics/overview/${tenantId}`),

    /** Dashboard executive metrics — conversations, handoffs, messages, LLM cost, hourly volume */
    getDashboardMetrics: (tenantId: string) =>
        apiGet(`/analytics/dashboard/${tenantId}`),

    getPipelineFunnel: (tenantId: string) =>
        apiGet(`/analytics/pipeline/${tenantId}`),

    getConversationMetrics: (tenantId: string, days = 30) =>
        apiGet(`/analytics/conversations/${tenantId}?days=${days}`),

    getAgentLeaderboard: (tenantId: string) =>
        apiGet(`/analytics/agents/${tenantId}`),

    getCSATResponses: (tenantId: string) =>
        apiGet(`/analytics/csat/${tenantId}`),

    getCSATDistribution: (tenantId: string) =>
        apiGet(`/analytics/csat/${tenantId}/distribution`),

    submitCSAT: (tenantId: string, data: any) =>
        apiPost(`/analytics/csat/${tenantId}`, data),

    // --- Settings ---
    getSettings: () => apiGet("/settings"),
    updateSettings: (updates: Record<string, string>) =>
        apiPut("/settings", updates),
    getApiKeys: () => apiGet("/settings/api-keys"),
    setApiKey: (provider: string, key: string) =>
        apiPost("/settings/api-keys", { provider, key }),
    deleteApiKey: (provider: string) =>
        apiDelete(`/settings/api-keys/${provider}`),
    
    // --- Channels ---
    getWhatsappConfig: () => apiGet("/channels/whatsapp/config"),
    getWhatsappBusinessProfile: (phoneNumberId?: string) => apiGet(
        `/channels/whatsapp/business-profile${phoneNumberId ? `?phoneNumberId=${encodeURIComponent(phoneNumberId)}` : ""}`,
    ),
    updateWhatsappBusinessProfile: (data: {
        about?: string; address?: string; description?: string;
        email?: string; websites?: string[]; vertical?: string; phoneNumberId?: string;
    }) => apiPost("/channels/whatsapp/business-profile", data),
    uploadWhatsappProfilePhoto: async (file: File, phoneNumberId?: string) => {
        const formData = new FormData();
        formData.append("file", file);
        const token = typeof window !== "undefined" ? localStorage.getItem("accessToken") : null;
        const query = phoneNumberId ? `?phoneNumberId=${encodeURIComponent(phoneNumberId)}` : "";
        const res = await fetch(`${BASE_URL}/channels/whatsapp/business-profile/photo${query}`, {
            method: "POST",
            headers: token ? { Authorization: `Bearer ${token}` } : {},
            body: formData,
        });
        return res.json();
    },
    deleteWhatsappProfilePhoto: (phoneNumberId?: string) => apiPost(
        "/channels/whatsapp/business-profile/photo/delete",
        { phoneNumberId },
    ),
    messengerOAuthConnect: (userAccessToken: string) =>
        apiPost("/channels/messenger/oauth-connect", { userAccessToken }),
    instagramOAuthConnect: (code: string) =>
        apiPost("/channels/instagram/oauth-connect", { code }),
    // The envelope, not `api.fetch`: a refused key comes back as
    // `errorCode: 'invalid_bot_key'` (or `email_not_verified`,
    // `channel_not_available`, `telegram_unavailable`) for the panel to build
    // its card from, where `api.fetch` kept only the server's sentence.
    connectTelegram: (botToken: string) =>
        apiPost<{ botUsername?: string; botName?: string }>("/channels/telegram/connect", { botToken }),

    // --- Users ---
    getUsers: () => apiGet("/auth/users"),

    registerUser: (data: { email: string; password: string; firstName: string; lastName: string; role?: string; tenantId?: string }) =>
        apiPost("/auth/register", data),

    updateUser: (userId: string, data: any) =>
        apiPatch(`/auth/users/${userId}`, data),

    deleteUser: (userId: string) =>
        apiDelete(`/auth/users/${userId}`),

    updateUserSkills: (userId: string, skillTags: string[]) =>
        apiPut(`/auth/users/${userId}/skills`, { skillTags }),

    // --- Tenant CRUD ---
    createTenant: (data: { name: string; slug: string; industry: string; subType?: string | null; language?: string; plan?: string; isInternal?: boolean; ownerEmail: string; ownerFirstName: string; ownerLastName?: string }) =>
        apiPost("/tenants", data),

    updateTenant: (id: string, data: any) =>
        apiPatch(`/tenants/${id}`, data),

    deactivateTenant: (id: string) =>
        apiPost(`/tenants/${id}/deactivate`, {}),

    getTenantEngagement: (tenantId: string) =>
        apiGet(`/tenants/${tenantId}/engagement`),

    // --- Platform Stats (super_admin) ---
    getPlatformStats: () => apiGet("/tenants/stats"),
    getPlatformBilling: () => apiGet("/tenants/platform-billing"),
    getPlatformUsage: () => apiGet("/tenants/platform-usage"),
    getPlatformHealth: () => apiGet("/tenants/health"),
    getIntegrationRail: () => apiGet<IntegrationRailStatus>("/integrations/rail"),
    getIntegrationOutboxOverview: () => apiGet<IntegrationOutboxOverview>("/integrations/outbox"),
    getIntegrationOutbox: (tenantId: string) =>
        apiGet<{ byStatus: Record<string, number>; attention: IntegrationOutboxAttention[] }>(
            `/integrations/outbox/${encodeURIComponent(tenantId)}`,
        ),
    getStorageOverview: () => apiGet("/health/storage/overview"),
    getLlmProviderStatus: () => apiGet("/health/llm-providers/status"),
    // LLM catalogue (ADR-0030): versioned, edited as a draft, validated and published without a deploy.
    getLlmCatalog: () => apiGet("/admin/llm-catalog"),
    listLlmCatalogVersions: (limit = 50) => apiGet(`/admin/llm-catalog/versions?limit=${limit}`),
    getLlmCatalogVersion: (version: number) => apiGet(`/admin/llm-catalog/versions/${version}`),
    createLlmCatalogDraft: (body: { reason: string; fromVersion?: number }) => apiPost("/admin/llm-catalog/drafts", body),
    updateLlmCatalogDraft: (version: number, body: { snapshot?: unknown; reason?: string }) =>
        apiPut(`/admin/llm-catalog/drafts/${version}`, body),
    validateLlmCatalogDraft: (version: number, body: { unmeasured?: boolean }) =>
        apiPost(`/admin/llm-catalog/drafts/${version}/validate`, body),
    publishLlmCatalogDraft: (version: number, body: { unmeasured?: boolean; reason?: string }) =>
        apiPost(`/admin/llm-catalog/drafts/${version}/publish`, body),
    restoreLlmCatalogVersion: (version: number, body: { reason: string }) =>
        apiPost(`/admin/llm-catalog/versions/${version}/restore`, body),
    listLlmCatalogMeasurements: (limit = 200) => apiGet(`/admin/llm-catalog/measurements?limit=${limit}`),
    getLlmCatalogWatch: () => apiGet("/admin/llm-catalog/watch"),
    runLlmCatalogWatch: () => apiPost("/admin/llm-catalog/watch/run", {}),
    getStorageTenants: () => apiGet("/health/storage/tenants"),
    getStorageHistory: (days?: number, tenantId?: string) =>
        apiGet(`/health/storage/history?days=${days ?? 30}${tenantId ? `&tenantId=${encodeURIComponent(tenantId)}` : ""}`),
    runMediaCleanup: (dryRun: boolean) => apiPost(`/health/media-cleanup?dryRun=${dryRun}`, {}),
    getIncidents: (status?: string, severity?: string) =>
        apiGet(`/health/incidents?${status ? `status=${status}` : ""}${severity ? `&severity=${severity}` : ""}`),
    getIncidentsSummary: () => apiGet("/health/incidents/summary"),
    ackIncident: (id: string) => apiPost(`/health/incidents/${id}/ack`, {}),
    resolveIncident: (id: string) => apiPost(`/health/incidents/${id}/resolve`, {}),
    getAlertConfig: () => apiGet("/health/alert-config"),
    saveAlertConfig: (config: any) => apiPut("/health/alert-config", config),
    runHealthChecks: () => apiPost("/health/checks/run", {}),

    // --- Tenant management (super_admin) ---
    suspendTenant: (tenantId: string, reason: string) =>
        apiPost(`/offboarding/${tenantId}/suspend`, { reason }),
    reactivateTenant: (tenantId: string) =>
        apiPost(`/offboarding/${tenantId}/reactivate`, {}),
    extendTrial: (tenantId: string, days: number) =>
        apiPost(`/offboarding/${tenantId}/extend-trial`, { days }),
    impersonateTenant: (tenantId: string, access: { reason: string; ticketId?: string }) =>
        apiPost(`/auth/impersonate/${tenantId}`, access),
    exitImpersonation: (payload: { tenantId: string; sessionId?: string; impersonatedUserId?: string }) =>
        apiPost(`/auth/impersonate/exit`, payload),
    purgeTenant: (tenantId: string) =>
        apiDelete(`/offboarding/${tenantId}/purge`),
    reactivateChannels: (tenantId: string) =>
        apiPost(`/offboarding/${tenantId}/reactivate-channels`, {}),
    getTenantQuotaOverrides: (tenantId: string) =>
        apiGet(`/tenants/${tenantId}/quota-overrides`),
    getTenantFeatureFlags: (tenantId: string) =>
        apiGet(`/tenants/${tenantId}/feature-flags`),
    setTenantFeatureFlags: (tenantId: string, flags: Record<string, boolean>) =>
        apiPut(`/tenants/${tenantId}/feature-flags`, { flags }),
    setTenantQuotaOverrides: (tenantId: string, data: {
        automation?: number; outbound?: number; broadcast?: number;
        maxAgents?: number; maxCalendars?: number;
        priority?: number; maxPendingJobs?: number;
        reason?: string;
    }) => apiPut(`/tenants/${tenantId}/quota-overrides`, data),
    getMediaProcessingUsage: (tenantId: string) =>
        apiGet(`/media-processing/${tenantId}/usage`),
    getComplianceAdminOverview: () => apiGet("/compliance/admin/overview"),
    getOnboardingFunnel: (days = 30) => apiGet(`/tenants/onboarding-funnel?days=${days}`),
    getQueueJobs: (queueName: string, state: string, limit = 50) =>
        apiGet(`/tenants/queue-jobs/${queueName}/${state}?limit=${limit}`),
    getQueueJobDetail: (queueName: string, jobId: string) =>
        apiGet(`/tenants/queue-jobs/${queueName}/job/${jobId}`),
    removeQueueJob: (queueName: string, jobId: string) =>
        apiDelete(`/tenants/queue-jobs/${queueName}/job/${jobId}`),
    retryQueueJob: (queueName: string, jobId: string) =>
        apiPost(`/tenants/queue-jobs/${queueName}/job/${jobId}/retry`, {}),
    cleanQueue: (queueName: string, data: { state: string; olderThanMs?: number; limit?: number }) =>
        apiPost(`/tenants/queue-jobs/${queueName}/clean`, data),
    exportContactData: (tenantId: string, contactId: string) =>
        apiPost(`/compliance/admin/export-contact-data/${tenantId}/${contactId}`, {}),
    getWebhookTap: (params?: { channelType?: string; status?: string; limit?: number }) => {
        const qs = new URLSearchParams();
        if (params?.channelType) qs.set("channelType", params.channelType);
        if (params?.status) qs.set("status", params.status);
        if (params?.limit) qs.set("limit", String(params.limit));
        const q = qs.toString();
        return apiGet(`/webhook-tap${q ? `?${q}` : ""}`);
    },
    getLlmStats: (params?: { days?: number; tenantId?: string }) => {
        const qs = new URLSearchParams();
        if (params?.days) qs.set("days", String(params.days));
        if (params?.tenantId) qs.set("tenantId", params.tenantId);
        const q = qs.toString();
        return apiGet(`/tenants/llm-stats${q ? `?${q}` : ""}`);
    },
    getAiUsage: (params?: { months?: number; tenantId?: string }) => {
        const qs = new URLSearchParams();
        if (params?.months) qs.set("months", String(params.months));
        if (params?.tenantId) qs.set("tenantId", params.tenantId);
        const q = qs.toString();
        return apiGet(`/tenants/ai-usage${q ? `?${q}` : ""}`);
    },
    // Platform-wide maintenance banner (public read, super_admin write)
    getPlatformMaintenance: () => apiGet("/platform-status"),
    setPlatformMaintenance: (data: {
        enabled: boolean;
        message: string;
        severity: "info" | "warning" | "critical";
        expiresAt?: string | null;
    }) => apiPut("/platform-status", data),

    getAuditLogs: (filters?: { tenantId?: string; action?: string; since?: string; limit?: number; offset?: number }) => {
        const qs = new URLSearchParams();
        if (filters?.tenantId) qs.set("tenantId", filters.tenantId);
        if (filters?.action) qs.set("action", filters.action);
        if (filters?.since) qs.set("since", filters.since);
        if (filters?.limit) qs.set("limit", String(filters.limit));
        if (filters?.offset) qs.set("offset", String(filters.offset));
        const q = qs.toString();
        return apiGet(`/tenants/audit-logs${q ? `?${q}` : ""}`);
    },

    // --- Copilot ---
    copilotChat: (data: {
        message: string;
        page: string;
        locale: string;
        history: { role: "user" | "assistant"; content: string }[];
        target?: QualityAssistantTarget;
    }) =>
        apiPost<{
            reply: string;
            proposal?: AgentConfigurationProposal;
            /** A content object Assist offers to create; reviewed and applied separately. */
            contentProposal?: AgentContentProposal;
            actions?: Array<{
                code: "open_quality_center" | "open_quality_action" | "start_guided_tour";
                labelKey: "openCenter" | "resolvePriority" | "showMe";
                href: string;
                tourId?: GuidedTourId;
            }>;
        }>("/copilot/chat", data),

    // Conversation copilot (inbox)
    proposeAgentConfiguration: (tenantId: string, data: { agentId: string; changes: AgentConfigurationChange[]; requestKey: string }) =>
        apiPost<AgentConfigurationProposal>(`/copilot/configuration/${tenantId}/proposals`, data),
    applyAgentConfiguration: (tenantId: string, proposalId: string, digest: string) =>
        apiPost<AppliedAgentConfiguration>(`/copilot/configuration/${tenantId}/proposals/${proposalId}/apply`, { digest }),

    // Content objects Assist can create: a FAQ, a legal text, a course, a
    // bookable service. Everything that would reach a customer is declared a
    // route to the screen that owns it instead, so there is nothing to apply.
    listAgentOperations: (tenantId: string) =>
        apiGet<AgentOperationAvailability[]>(`/copilot/operations/${tenantId}`),
    proposeAgentContent: (tenantId: string, data: { operation: string; input: unknown; requestKey: string }) =>
        apiPost<AgentContentProposal>(`/copilot/operations/${tenantId}/proposals`, data),
    applyAgentContent: (tenantId: string, proposalId: string, digest: string) =>
        apiPost<AppliedAgentContentObject>(`/copilot/operations/${tenantId}/proposals/${proposalId}/apply`, { digest }),

    getCopilotSuggestions: (conversationId: string) =>
        apiGet(`/copilot/${conversationId}/suggestions`),
    getCopilotSummary: (conversationId: string) =>
        apiGet(`/copilot/${conversationId}/summary`),
    rewriteCopilotReply: (conversationId: string, draft: string, tone: string) =>
        apiPost<{ text: string }>(`/copilot/${conversationId}/rewrite`, { draft, tone }),

    // --- Media ---
    uploadMedia: async (tenantId: string, file: File, entityType?: string, entityId?: string) => {
        const formData = new FormData();
        formData.append("file", file);
        let url = `/media/upload/${tenantId}`;
        const params = new URLSearchParams();
        if (entityType) params.set("entityType", entityType);
        if (entityId) params.set("entityId", entityId);
        if (params.toString()) url += `?${params}`;
        const token = typeof window !== "undefined" ? localStorage.getItem("accessToken") : null;
        const res = await fetch(`${BASE_URL}${url}`, {
            method: "POST",
            headers: token ? { Authorization: `Bearer ${token}` } : {},
            body: formData,
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) return { success: false, error: json?.message || json?.error || `Error ${res.status}` };
        return json;
    },
    uploadLogo: async (tenantId: string, file: File) => {
        const formData = new FormData();
        formData.append("file", file);
        const token = typeof window !== "undefined" ? localStorage.getItem("accessToken") : null;
        const res = await fetch(`${BASE_URL}/media/logo/${tenantId}`, {
            method: "POST",
            headers: token ? { Authorization: `Bearer ${token}` } : {},
            body: formData,
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) return { success: false, error: json?.message || json?.error || `Error ${res.status}` };
        return json;
    },
    getMediaList: (tenantId: string, entityType?: string) =>
        apiGet(`/media/list/${tenantId}${entityType ? `?entityType=${entityType}` : ""}`),
    updateMedia: (tenantId: string, fileId: string, data: { label?: string; description?: string; tags?: string[] }) =>
        apiPut(`/media/update/${tenantId}/${fileId}`, data),
    getMediaTags: (tenantId: string) =>
        apiGet(`/media/tags/${tenantId}`),
    deleteMedia: (tenantId: string, fileId: string) =>
        apiDelete(`/media/delete/${tenantId}/${fileId}`),
    mediaHealth: () => apiGet('/media/health'),

    // --- Email Templates ---
    getEmailTemplates: (tenantId: string) =>
        apiGet(`/email-templates/${tenantId}`),
    getEmailTemplate: (tenantId: string, templateId: string) =>
        apiGet(`/email-templates/${tenantId}/${templateId}`),
    saveEmailTemplate: (tenantId: string, templateId: string, data: any) =>
        apiPut(`/email-templates/${tenantId}/${templateId}`, data),
    createEmailTemplate: (tenantId: string, data: any) =>
        apiPost(`/email-templates/${tenantId}`, data),
    deleteEmailTemplate: (tenantId: string, templateId: string) =>
        apiDelete(`/email-templates/${tenantId}/${templateId}`),
    testEmailTemplate: (tenantId: string, templateId: string, to: string) =>
        apiPost(`/email-templates/${tenantId}/${templateId}/test`, {
            to,
            requestKey: globalThis.crypto.randomUUID(),
        }),

    // --- Compliance / Opt-Outs ---
    getOptOuts: (tenantId: string, status?: string, page?: number) =>
        apiGet(`/compliance/opt-outs/${tenantId}${status ? `?status=${status}` : ''}${page ? `&page=${page}` : ''}`),
    getOptOutStats: (tenantId: string) =>
        apiGet(`/compliance/opt-outs/${tenantId}/stats`),
    confirmOptOut: (tenantId: string, recordId: string, notes?: string) =>
        apiPut(`/compliance/opt-outs/${tenantId}/${recordId}/confirm`, { notes }),
    rejectOptOut: (tenantId: string, recordId: string, notes?: string) =>
        apiPut(`/compliance/opt-outs/${tenantId}/${recordId}/reject`, { notes }),
    createManualOptOut: (tenantId: string, data: any) =>
        apiPost(`/compliance/opt-outs/${tenantId}`, data),
    getLegalTexts: (tenantId: string) =>
        apiGet(`/compliance/legal-texts/${tenantId}`),
    createLegalText: (tenantId: string, data: any) =>
        apiPost(`/compliance/legal-texts/${tenantId}`, data),
    updateLegalText: (tenantId: string, id: string, data: any) =>
        apiPut(`/compliance/legal-texts/${tenantId}/${id}`, data),
    deleteLegalText: (tenantId: string, id: string) =>
        apiDelete(`/compliance/legal-texts/${tenantId}/${id}`),
    getComplianceAuditLog: (tenantId: string) =>
        apiGet(`/compliance/audit-log/${tenantId}`),
    getConsents: (tenantId: string, leadId?: string) =>
        apiGet(`/compliance/consents/${tenantId}${leadId ? `?leadId=${leadId}` : ''}`),
    revokeConsent: (tenantId: string, consentId: string) =>
        apiPut(`/compliance/consents/${tenantId}/${consentId}/revoke`, {}),
    getDeletionRequests: (tenantId: string) =>
        apiGet(`/compliance/deletion-requests/${tenantId}`),
    createDeletionRequest: (tenantId: string, data: any) =>
        apiPost(`/compliance/deletion-requests/${tenantId}`, data),
    processDeletionRequest: (tenantId: string, id: string) =>
        apiPut(`/compliance/deletion-requests/${tenantId}/${id}/process`, {}),

    // --- Bookable Services ---
    getServices: (tenantId: string) =>
        apiGet(`/appointments/${tenantId}/services`),
    createService: (tenantId: string, data: any) =>
        apiPost(`/appointments/${tenantId}/services`, data),
    updateService: (tenantId: string, serviceId: string, data: any) =>
        apiPut(`/appointments/${tenantId}/services/${serviceId}`, data),
    deleteService: (tenantId: string, serviceId: string) =>
        apiDelete(`/appointments/${tenantId}/services/${serviceId}`),

    // --- Staff directory (staff_members) ---
    // El mismo directorio que usa la agenda; lo consume también el despacho de
    // servicios a domicilio para asignar el técnico por id en vez de por texto.
    listStaff: (tenantId: string) => apiGet(`/staff/${tenantId}`),

    // --- Service-Staff Assignment ---
    getServiceStaff: (tenantId: string, serviceId: string) =>
        apiGet(`/appointments/${tenantId}/services/${serviceId}/staff`),
    assignServiceStaff: (tenantId: string, serviceId: string, userId: string, isPrimary = false) =>
        apiPost(`/appointments/${tenantId}/services/${serviceId}/staff`, { userId, isPrimary }),
    removeServiceStaff: (tenantId: string, serviceId: string, userId: string) =>
        apiDelete(`/appointments/${tenantId}/services/${serviceId}/staff/${userId}`),

    // --- Recurring Appointments ---
    createRecurringAppointment: (tenantId: string, data: any) =>
        apiPost(`/appointments/${tenantId}/recurring`, data),
    getRecurringSeries: (tenantId: string, groupId: string) =>
        apiGet(`/appointments/${tenantId}/recurring/${groupId}`),
    cancelRecurringSeries: (tenantId: string, groupId: string, reason?: string) =>
        apiPut(`/appointments/${tenantId}/recurring/${groupId}/cancel`, { reason }),

    // --- Appointment Analytics ---
    getAppointmentAnalytics: (tenantId: string, start: string, end: string) =>
        apiGet(`/dashboard-analytics/appointments/${tenantId}?start=${start}&end=${end}`),

    // --- Calendar Integrations ---
    getCalendarIntegrations: (tenantId: string) =>
        apiGet(`/appointments/${tenantId}/calendar/integrations?all=true`),
    getCalendarEvents: (tenantId: string, startDate: string, endDate: string) =>
        apiGet(`/appointments/${tenantId}/calendar/events?startDate=${startDate}&endDate=${endDate}`),
    syncCalendar: (tenantId: string, startDate: string, endDate: string) =>
        apiPost(`/appointments/${tenantId}/calendar/sync?startDate=${startDate}&endDate=${endDate}`, {}),
    connectGoogleCalendar: (tenantId: string, assignmentType?: string, assignmentId?: string) => {
        const params = new URLSearchParams();
        if (assignmentType) params.set('assignmentType', assignmentType);
        if (assignmentId) params.set('assignmentId', assignmentId);
        const qs = params.toString();
        return apiGet(`/appointments/${tenantId}/calendar/google/connect${qs ? `?${qs}` : ''}`);
    },
    connectMicrosoftCalendar: (tenantId: string, assignmentType?: string, assignmentId?: string) => {
        const params = new URLSearchParams();
        if (assignmentType) params.set('assignmentType', assignmentType);
        if (assignmentId) params.set('assignmentId', assignmentId);
        const qs = params.toString();
        return apiGet(`/appointments/${tenantId}/calendar/microsoft/connect${qs ? `?${qs}` : ''}`);
    },
    disconnectCalendar: (tenantId: string, integrationId: string) =>
        apiDelete(`/appointments/${tenantId}/calendar/${integrationId}`),
    updateCalendarAssignment: (tenantId: string, integrationId: string, data: { label?: string; assignmentType?: string; assignmentId?: string }) =>
        apiPut(`/appointments/${tenantId}/calendar/${integrationId}/assignment`, data),
    getBookableSlots: (tenantId: string, date: string, serviceId: string, userId?: string) =>
        apiGet(`/appointments/${tenantId}/bookable-slots?date=${date}&serviceId=${serviceId}${userId ? `&userId=${userId}` : ''}`),

    // --- Appointments ---
    getAppointments: (tenantId: string, params?: string) =>
        apiGet(`/appointments/${tenantId}${params ? `?${params}` : ""}`),
    createAppointment: (tenantId: string, data: any) =>
        apiPost(`/appointments/${tenantId}`, data),
    updateAppointment: (tenantId: string, appointmentId: string, data: any) =>
        apiPut(`/appointments/${tenantId}/${appointmentId}`, data),
    cancelAppointment: (tenantId: string, appointmentId: string, reason?: string) =>
        apiPut(`/appointments/${tenantId}/${appointmentId}/cancel`, { reason }),
    getAvailability: (tenantId: string, userId?: string) =>
        apiGet(`/appointments/${tenantId}/availability${userId ? `?userId=${userId}` : ""}`),
    saveAvailability: (tenantId: string, data: any) =>
        apiPost(`/appointments/${tenantId}/availability`, data),
    getBlockedDates: (tenantId: string) =>
        apiGet(`/appointments/${tenantId}/blocked-dates`),
    saveBlockedDate: (tenantId: string, data: any) =>
        apiPost(`/appointments/${tenantId}/blocked-dates`, data),
    deleteBlockedDate: (tenantId: string, dateId: string) =>
        apiDelete(`/appointments/${tenantId}/blocked-dates/${dateId}`),

    // --- Dashboard Analytics V2 ---
    getDashboardKPIs: (tenantId: string, start: string, end: string) =>
        apiGet(`/dashboard-analytics/overview-kpis/${tenantId}?start=${start}&end=${end}`),

    getDashboardVolume: (tenantId: string, start: string, end: string) =>
        apiGet(`/dashboard-analytics/conversations-volume/${tenantId}?start=${start}&end=${end}`),

    getDashboardChannelAccounts: (tenantId: string, start: string, end: string, channelType?: string) =>
        apiGet(`/dashboard-analytics/channel-accounts/${tenantId}?start=${start}&end=${end}${channelType ? `&channelType=${encodeURIComponent(channelType)}` : ""}`),

    getDashboardResponseTimes: (tenantId: string, start: string, end: string) =>
        apiGet(`/dashboard-analytics/response-times/${tenantId}?start=${start}&end=${end}`),

    getDashboardAIMetrics: (tenantId: string, start: string, end: string) =>
        apiGet(`/dashboard-analytics/ai-metrics/${tenantId}?start=${start}&end=${end}`),

    getDashboardHeatmap: (tenantId: string, start: string, end: string) =>
        apiGet(`/dashboard-analytics/heatmap/${tenantId}?start=${start}&end=${end}`),

    exportDashboardCSV: (tenantId: string, start: string, end: string) =>
        apiGetBlob(`/dashboard-analytics/export/${tenantId}?start=${start}&end=${end}`),

    getDashboardRealtime: (tenantId: string) =>
        apiGet(`/dashboard-analytics/realtime/${tenantId}`),

    getDashboardAutomation: (tenantId: string, start: string, end: string) =>
        apiGet(`/dashboard-analytics/automation/${tenantId}?start=${start}&end=${end}`),

    getAiResolutionStats: (tenantId: string, params: { start: string; end: string; granularity?: string }) => {
        const qs = new URLSearchParams({ start: params.start, end: params.end });
        if (params.granularity) qs.set('granularity', params.granularity);
        return apiGet(`/dashboard-analytics/ai-resolution/${tenantId}?${qs.toString()}`);
    },

    // Quality / QA scoring (T1.6/T1.8)
    getQualityRegressions: (tenantId: string, agentId: string) => apiGet(`/quality/${tenantId}/agents/${agentId}/regressions`),
    getQualityRegressionSources: (tenantId: string, agentId: string) => apiGet(`/quality/${tenantId}/agents/${agentId}/regressions/sources`),
    getQualityRegressionOptions: (tenantId: string, agentId: string) => apiGet(`/quality/${tenantId}/agents/${agentId}/regressions/options`),
    getAgentMissionMetrics: (tenantId: string, agentId: string) => apiGet(`/quality/${tenantId}/agents/${agentId}/regressions/metrics`),
    proposeQualityRegression: (tenantId: string, agentId: string, body: {kind: string;evidenceId: string}) => apiPost(`/quality/${tenantId}/agents/${agentId}/regressions`,body),
    editQualityRegression: (tenantId: string, agentId: string, caseId: string, body: unknown) => apiPatch(`/quality/${tenantId}/agents/${agentId}/regressions/${caseId}`,body),
    reviewQualityRegression: (tenantId: string, agentId: string, caseId: string, body: unknown) => apiPost(`/quality/${tenantId}/agents/${agentId}/regressions/${caseId}/review`,body),
    getQualitySampling: (tenantId: string, day: string) =>
        apiGet(`/quality-sampling/${tenantId}?day=${encodeURIComponent(day)}`),
    getQualitySummary: (tenantId: string, params: { start: string; end: string }) =>
        apiGet(`/quality/${tenantId}?start=${params.start}&end=${params.end}`),
    getQualityFlagged: (tenantId: string, params: { start: string; end: string; limit?: number }) =>
        apiGet(`/quality/${tenantId}/flagged?start=${params.start}&end=${params.end}&limit=${params.limit || 50}`),
    listAgentQualityAgents: (tenantId: string) =>
        apiGet<Array<{ id: string; name: string; is_active: boolean; is_default: boolean }>>(`/quality/${tenantId}/agents`),
    /** Preparación del negocio (motor @parallext/business-spec en la API). `refresh` reevalúa ahora. */
    getReadiness: (tenantId: string, refresh = false) =>
        apiGet<ReadinessCurrentResponse>(`/readiness/${tenantId}${refresh ? '?refresh=1' : ''}`),
    getReadinessHistory: (tenantId: string, limit = 30) =>
        apiGet<ReadinessHistoryEntry[]>(`/readiness/${tenantId}/history?limit=${limit}`),
    /** Lo que abre el cajón de un hueco: definición, descriptor de formulario, valor actual y fila guardada (R3). */
    getReadinessRequirement: (tenantId: string, requirementId: string) =>
        apiGet<RequirementDetailResponse>(`/readiness/${tenantId}/requirements/${encodeURIComponent(requirementId)}`),
    getBusinessFactVersions: (tenantId: string, requirementId: string, limit = 20) =>
        apiGet<BusinessFactVersion[]>(`/readiness/${tenantId}/business-facts/${encodeURIComponent(requirementId)}/versions?limit=${limit}`),
    /** Escribe el valor (`origin=owner_form`); `expectedVersion` evita pisar otra escritura (409). */
    putBusinessFact: (tenantId: string, requirementId: string, body: { value: unknown; expectedVersion?: number }) =>
        apiPut<BusinessFactWriteResponse>(`/readiness/${tenantId}/business-facts/${encodeURIComponent(requirementId)}`, body),
    getBusinessFactDefaults: (tenantId: string) =>
        apiGet<{ specVersion: string; items: BusinessFactDefault[] }>(`/readiness/${tenantId}/business-facts/defaults`),
    /** Control de salida (R4): estado, modo (sombra o aplicado), decisión de hoy e informe de sombra. */
    getGoLive: (tenantId: string, days = 7) =>
        apiGet<GoLiveStatus>(`/readiness/${tenantId}/go-live?days=${days}`),
    /** Publicar: 409 si no_listo; en «limitado», `ack` lleva todas las intenciones reconocidas. */
    publishGoLive: (tenantId: string, ack: string[]) =>
        apiPost<GoLiveStatus>(`/readiness/${tenantId}/go-live`, { ack }),
    unpublishGoLive: (tenantId: string) =>
        apiPost<GoLiveStatus>(`/readiness/${tenantId}/go-live/off`, {}),
    acceptBusinessFactDefaults: (tenantId: string, ids: string[], specVersion: string) =>
        apiPost<{ specVersion: string; accepted: string[]; skipped: { id: string; reason: string }[] }>(`/readiness/${tenantId}/business-facts/defaults/accept`, { ids, specVersion }),
    /** Bandeja de conocimiento pendiente (R5): `status` = active (gap + open) | answered | stored | dismissed | all. */
    /** Copiloto de onboarding (R6): «Analizar mis fuentes» (tope diario por negocio). */
    runCopilotExtraction: (tenantId: string) =>
        apiPost<CopilotRunSummary>(`/readiness/${tenantId}/copilot/run`, {}),
    /** Propuestas del copiloto: `status` = open (abiertas) | applied | rejected | superseded | expired | all. */
    getCopilotProposals: (tenantId: string, status: CopilotFilter = "open") =>
        apiGet<CopilotProposalList>(`/readiness/${tenantId}/copilot/proposals?status=${status}`),
    /** Aprobar (con `value` = editar y aprobar): escribe el dato con procedencia copilot y responde como el cajón. */
    approveCopilotProposal: (tenantId: string, id: string, body: { value?: unknown; expectedVersion?: number } = {}) =>
        apiPost<CopilotApproveResponse>(`/readiness/${tenantId}/copilot/proposals/${encodeURIComponent(id)}/approve`, body),
    rejectCopilotProposal: (tenantId: string, id: string, note?: string) =>
        apiPost<CopilotProposal>(`/readiness/${tenantId}/copilot/proposals/${encodeURIComponent(id)}/reject`, note ? { note } : {}),
    getPendingQuestions: (tenantId: string, status: PendingFilter = "active") =>
        apiGet<PendingList>(`/readiness/${tenantId}/pending?status=${status}`),
    /** «Responder solo esta vez»: texto puntual, no cambia la preparación; avisa a los clientes que esperan. */
    answerPendingOnce: (tenantId: string, id: string, text: string) =>
        apiPost<{ question: PendingQuestion; notified: NotifySummary }>(`/readiness/${tenantId}/pending/${encodeURIComponent(id)}/answer`, { mode: "once", text }),
    /** «Guardar como dato»: el valor del requisito (como el cajón) + el mensaje opcional para el cliente. */
    storePendingAnswer: (tenantId: string, id: string, body: { value: unknown; expectedVersion?: number; text?: string }) =>
        apiPost<PendingStoreResponse>(`/readiness/${tenantId}/pending/${encodeURIComponent(id)}/answer`, { mode: "store", ...body }),
    dismissPendingQuestion: (tenantId: string, id: string) =>
        apiPost<PendingQuestion>(`/readiness/${tenantId}/pending/${encodeURIComponent(id)}/dismiss`, {}),
    closePendingQuestion: (tenantId: string, id: string) =>
        apiPost<PendingQuestion>(`/readiness/${tenantId}/pending/${encodeURIComponent(id)}/close`, {}),
    renotifyPendingQuestion: (tenantId: string, id: string) =>
        apiPost<NotifySummary>(`/readiness/${tenantId}/pending/${encodeURIComponent(id)}/notify`, {}),
    /** Ensayo antes de salir (R7): lanza una ejecución (o repite el banco congelado de otra con `repeatOf`). */
    startRehearsal: (tenantId: string, body: { repeatOf?: string; maxCases?: number; languages?: string[] } = {}) =>
        apiPost<RehearsalRun>(`/readiness/${tenantId}/rehearsal/runs`, body),
    getRehearsalRuns: (tenantId: string) =>
        apiGet<RehearsalRun[]>(`/readiness/${tenantId}/rehearsal/runs`),
    getRehearsalRun: (tenantId: string, runId: string) =>
        apiGet<RehearsalRunDetail>(`/readiness/${tenantId}/rehearsal/runs/${encodeURIComponent(runId)}`),
    getAgentAssessment: (tenantId: string, agentId?: string) =>
        apiGet<AgentAssessment>(`/copilot/assessment/${tenantId}${agentId ? `?agentId=${encodeURIComponent(agentId)}` : ''}`),
    getAgentQualityOverview: (tenantId: string, agentId: string) =>
        apiGet<AgentQualityOverview>(`/quality/${tenantId}/agents/${agentId}/overview`),
    getAgentQualityAttentionSummary: (tenantId: string) =>
        apiGet<AgentQualityAttentionSummary>(`/quality/${tenantId}/attention-summary`),
    reconcileAgentQualityAttention: (tenantId: string) =>
        apiPost<AgentQualityAttentionSummary>(`/quality/${tenantId}/reconcile`, {}),
    /** One active signal, for the focus banner that explains why a page was opened. */
    getAgentQualitySignal: (tenantId: string, signalId: string, agentId: string) =>
        apiGet<AgentQualitySignal>(
            `/quality/${tenantId}/signals/${encodeURIComponent(signalId)}?agentId=${encodeURIComponent(agentId)}`,
        ),
    listAgentQualitySignals: (tenantId: string, state = "open", limit = 50) =>
        apiGet<AgentQualitySignal[]>(`/quality/${tenantId}/signals?state=${encodeURIComponent(state)}&limit=${limit}`),
    acknowledgeAgentQualitySignal: (tenantId: string, signalId: string) =>
        apiPost<AgentQualitySignal>(`/quality/${tenantId}/signals/${signalId}/acknowledge`, {}),
    snoozeAgentQualitySignal: (tenantId: string, signalId: string, data: { until?: string; durationHours?: number }) =>
        apiPost<AgentQualitySignal>(`/quality/${tenantId}/signals/${signalId}/snooze`, data),

    // Conversation trace (T1.7 — observability)
    getConversationTrace: (tenantId: string, conversationId: string) =>
        apiGet(`/trace/${tenantId}/${conversationId}`),

    // Step-by-step turn traces (WS5 #1 — reasoning→tool→result→decision)
    getConversationTurnTraces: (tenantId: string, conversationId: string, limit?: number) =>
        apiGet(`/trace/${tenantId}/${conversationId}/turns${limit ? `?limit=${limit}` : ''}`),

    // Agent simulation pre-deploy (T2.13)
    runAgentSimulation: (
        tenantId: string,
        body: { agentId?: string; channelType?: string; scenarioSource: 'synthetic' | 'replay'; count?: number; vertical?: string; baselineRunId?: string },
    ) => apiPost(`/simulation/${tenantId}/run`, body),
    listAgentSimulations: (tenantId: string, limit = 20) =>
        apiGet(`/simulation/${tenantId}?limit=${limit}`),
    getAgentSimulation: (tenantId: string, runId: string) =>
        apiGet(`/simulation/${tenantId}/${runId}`),
    retireAgentSimulation: (tenantId: string, runId: string) =>
        apiPost(`/simulation/${tenantId}/${runId}/retire`, {}),

    // Procedures / SOP (T2.12)
    listProcedures: (tenantId: string) => apiGet(`/procedures/${tenantId}`),
    getProcedure: (tenantId: string, id: string) => apiGet(`/procedures/${tenantId}/${id}`),
    compileProcedure: (tenantId: string, body: { sop: string; vertical?: string }) =>
        apiPost(`/procedures/${tenantId}/compile`, body),
    createProcedure: (tenantId: string, body: any) => apiPost(`/procedures/${tenantId}`, body),
    updateProcedure: (tenantId: string, id: string, body: any) => apiPut(`/procedures/${tenantId}/${id}`, body),
    setProcedureStatus: (tenantId: string, id: string, status: string) =>
        apiPut(`/procedures/${tenantId}/${id}/status`, { status }),
    deleteProcedure: (tenantId: string, id: string) => apiDelete(`/procedures/${tenantId}/${id}`),

    // Vertical integrations (T3.19) — Toast / Mindbody / Cliniko
    getVerticalIntegrations: (tenantId: string) => apiGet(`/vertical-integrations/${tenantId}/config`),
    updateVerticalIntegration: (tenantId: string, provider: string, body: any) =>
        apiPut(`/vertical-integrations/${tenantId}/${provider}/config`, body),
    getEffectiveVerticalProfile: (tenantId: string) =>
        apiGet(`/verticals/${tenantId}/effective-profile`),
    /**
     * The channel certification matrix. Platform-scoped, not tenant-scoped: it
     * says what the PRODUCT can do on each channel, which is the same answer for
     * everyone. It had no client at all until this one — the endpoint shipped and
     * nothing in the dashboard or the mobile app ever asked for it.
     */
    getChannelCertification: () => apiGet(`/channels/certification`),
    getVerticalCertificationCatalog: (country?: string) =>
        apiGet(`/verticals/certification-catalog${country ? `?country=${encodeURIComponent(country)}` : ""}`),
    testVerticalIntegration: (tenantId: string, provider: string) =>
        apiPost(`/vertical-integrations/${tenantId}/${provider}/test`, {}),
    syncVerticalIntegration: (tenantId: string, provider: string) =>
        apiPost(`/vertical-integrations/${tenantId}/${provider}/sync`, {}),
    disconnectVerticalIntegration: (tenantId: string, provider: string) =>
        apiDelete(`/vertical-integrations/${tenantId}/${provider}`),
    listVerticalIntegrationItems: (tenantId: string, provider?: string) =>
        apiGet(`/vertical-integrations/${tenantId}/items${provider ? `?provider=${provider}` : ""}`),
    listProviderResourceBindings: (tenantId: string, provider?: string) =>
        apiGet(`/vertical-integrations/${tenantId}/bindings/resources${provider ? `?provider=${encodeURIComponent(provider)}` : ""}`),
    upsertProviderResourceBinding: (tenantId: string, body: any) =>
        apiPut(`/vertical-integrations/${tenantId}/bindings/resources`, body),
    deleteProviderResourceBinding: (tenantId: string, bindingId: string) =>
        apiDelete(`/vertical-integrations/${tenantId}/bindings/resources/${bindingId}`),

    // Lodging channel manager (Hostaway). These endpoints resolve the tenant
    // from the authenticated context; secrets are always returned masked.
    getChannelManagerConfig: () => apiGet(`/channel-manager/config`),
    updateChannelManagerConfig: (body: any) => apiPut(`/channel-manager/config`, body),
    listChannelManagerListings: () => apiGet(`/channel-manager/listings`),
    listChannelManagerMappings: () => apiGet(`/channel-manager/mappings`),
    mapChannelManagerListing: (listingId: string, propertyId: string | null) =>
        apiPut(`/channel-manager/mappings`, { listingId, propertyId }),
    syncHostaway: () => apiPost(`/channel-manager/sync/hostaway`, {}),
    testHostaway: () => apiPost(`/channel-manager/test/hostaway`, {}),

    // MCP native (T3.20) — external MCP server connectors
    listMcpServers: (tenantId: string) => apiGet(`/mcp/${tenantId}/servers`),
    saveMcpServer: (tenantId: string, body: any) => apiPost(`/mcp/${tenantId}/servers`, body),
    deleteMcpServer: (tenantId: string, id: string) => apiDelete(`/mcp/${tenantId}/servers/${id}`),
    testMcpServer: (tenantId: string, id: string) => apiPost(`/mcp/${tenantId}/servers/${id}/test`, {}),
    getMcpServerTools: (tenantId: string) => apiGet(`/mcp/${tenantId}/tools`),
    setMcpToolApproval: (tenantId: string, body: any) => apiPut(`/mcp/${tenantId}/tool-approvals`, body),

    // CRM B2B (T3.21) — organizations, forecast, rotting
    listOrganizations: (tenantId: string, search?: string) =>
        apiGet(`/crm-b2b/${tenantId}/organizations${search ? `?search=${encodeURIComponent(search)}` : ""}`),
    getOrganization: (tenantId: string, id: string) => apiGet(`/crm-b2b/${tenantId}/organizations/${id}`),
    createOrganization: (tenantId: string, body: any) => apiPost(`/crm-b2b/${tenantId}/organizations`, body),
    updateOrganization: (tenantId: string, id: string, body: any) => apiPut(`/crm-b2b/${tenantId}/organizations/${id}`, body),
    deleteOrganization: (tenantId: string, id: string) => apiDelete(`/crm-b2b/${tenantId}/organizations/${id}`),
    getForecast: (tenantId: string) => apiGet(`/crm-b2b/${tenantId}/forecast`),
    getRottingDeals: (tenantId: string, days = 14) => apiGet(`/crm-b2b/${tenantId}/rotting?days=${days}`),

    // Attribution (T3.22) — CTWA ads + revenue
    getCtwaSummary: (tenantId: string, range?: { start?: string; end?: string }) =>
        apiGet(`/attribution/${tenantId}/ctwa/summary${range?.start ? `?start=${range.start}&end=${range.end}` : ""}`),
    getCtwaAds: (tenantId: string, range?: { start?: string; end?: string }) =>
        apiGet(`/attribution/${tenantId}/ctwa/ads${range?.start ? `?start=${range.start}&end=${range.end}` : ""}`),
    getBroadcastRevenue: (tenantId: string, range?: { start?: string; end?: string }) =>
        apiGet(`/attribution/${tenantId}/broadcast/revenue${range?.start ? `?start=${range.start}&end=${range.end}` : ""}`),

    // Reviews / reputation (T3.23) — Google Business Profile
    getReviewsConfig: (tenantId: string) => apiGet(`/reviews/${tenantId}/config`),
    updateReviewsConfig: (tenantId: string, body: any) => apiPut(`/reviews/${tenantId}/config`, body),
    connectReviews: (tenantId: string) => apiGet(`/reviews/${tenantId}/connect`),
    disconnectReviews: (tenantId: string) => apiDelete(`/reviews/${tenantId}`),
    syncReviews: (tenantId: string) => apiPost(`/reviews/${tenantId}/sync`, {}),
    listReviews: (tenantId: string, unreplied = false) =>
        apiGet(`/reviews/${tenantId}/reviews${unreplied ? "?unreplied=true" : ""}`),
    getReviewsStats: (tenantId: string) => apiGet(`/reviews/${tenantId}/stats`),
    generateReviewReply: (tenantId: string, reviewId: string) =>
        apiPost(`/reviews/${tenantId}/reviews/${reviewId}/generate`, {}),
    postReviewReply: (tenantId: string, reviewId: string, comment: string) =>
        apiPost(`/reviews/${tenantId}/reviews/${reviewId}/reply`, {
            comment,
            requestKey: globalThis.crypto.randomUUID(),
        }),

    // Managed / done-for-you tier (T3.24) — super admin
    listManaged: () => apiGet(`/managed`),
    getManagedConfig: (tenantId: string) => apiGet(`/managed/${tenantId}/config`),
    setManagedConfig: (tenantId: string, body: any) => apiPut(`/managed/${tenantId}/config`, body),
    getManagedReport: (tenantId: string) => apiGet(`/managed/${tenantId}/report`),

    // Slack integration (T2.16)
    getSlackConfig: (tenantId: string) => apiGet(`/slack/${tenantId}/config`),
    updateSlackConfig: (tenantId: string, body: any) => apiPut(`/slack/${tenantId}/config`, body),
    testSlack: (tenantId: string) => apiPost(`/slack/${tenantId}/test`, {}),

    // KB health / contradictions (T2.14)
    getKnowledgeConflicts: (tenantId: string) => apiGet<KnowledgeConflictOverview>(`/kb-health/${tenantId}/conflicts`),
    scanKnowledgeConflicts: (tenantId: string, language: string) => apiPost(`/kb-health/${tenantId}/conflicts/scan`, {language}),
    reviewKnowledgeConflict: (tenantId: string, caseId: string, input: KnowledgeConflictReview) =>
        apiPost<KnowledgeConflictOverview>(`/kb-health/${tenantId}/conflicts/${caseId}/review`, input),
    getKbHealth: (tenantId: string) => apiGet(`/kb-health/${tenantId}`),
    scanKbHealth: (tenantId: string) => apiPost(`/kb-health/${tenantId}/scan`, {}),
    updateKbHealthIssue: (tenantId: string, id: string, status: string) =>
        apiPost(`/kb-health/${tenantId}/${id}/status`, { status }),

    getDashboardBroadcast: (tenantId: string, start: string, end: string) =>
        apiGet(`/dashboard-analytics/broadcast/${tenantId}?start=${start}&end=${end}`),

    // --- Alerts & Reports Config ---
    getAlertRules: (tenantId: string) =>
        apiGet(`/analytics-config/alerts/${tenantId}`),

    createAlertRule: (tenantId: string, data: any) =>
        apiPost(`/analytics-config/alerts/${tenantId}`, data),

    updateAlertRule: (tenantId: string, ruleId: string, data: any) =>
        apiPut(`/analytics-config/alerts/${tenantId}/${ruleId}`, data),

    deleteAlertRule: (tenantId: string, ruleId: string) =>
        apiDelete(`/analytics-config/alerts/${tenantId}/${ruleId}`),

    getReportConfig: (tenantId: string) =>
        apiGet(`/analytics-config/reports/${tenantId}`),

    upsertReportConfig: (tenantId: string, data: any) =>
        apiPost(`/analytics-config/reports/${tenantId}`, data),

    // --- Recall (time-since-last-appointment campaign) ---
    getRecallConfig: (tenantId: string) =>
        apiGet(`/recall/${tenantId}/config`),
    updateRecallConfig: (tenantId: string, data: {
        enabled: boolean; daysThreshold: number; cooldownDays: number;
        channelType: string; message: string;
    }) => apiPut(`/recall/${tenantId}/config`, data),
    runRecallNow: (tenantId: string) =>
        apiPost(`/recall/${tenantId}/run-now`, {}),

    // --- Phase 3: Anomalies, Cohorts ---
    getDashboardAnomalies: (tenantId: string) =>
        apiGet(`/dashboard-analytics/anomalies/${tenantId}`),

    getDashboardCohorts: (tenantId: string, months?: number) =>
        apiGet(`/dashboard-analytics/cohorts/${tenantId}?months=${months || 6}`),

    // --- Billing (Sprint 2+3) ---
    getBillingPlans: (country?: string) => apiGet(`/billing/plans${country ? `?country=${encodeURIComponent(country)}` : ""}`),
    getPublicBillingPlans: (country?: string) => apiGet(`/billing/public/plans${country ? `?country=${encodeURIComponent(country)}` : ""}`),
    getBillingMarket: () => apiGet<BillingMarket>("/billing/public/market"),
    createStripeCheckout: (tenantId: string, data: { planSlug?: string; billingCycle?: 'monthly' | 'annual' }) =>
        apiPost<{ url: string }>(`/billing/${tenantId}/stripe/checkout`, data),
    createStripePortal: (tenantId: string) =>
        apiPost<{ url: string }>(`/billing/${tenantId}/stripe/portal`, {}),
    getBillingSubscription: (tenantId: string) =>
        apiGet(`/billing/${tenantId}/subscription`),
    startBillingTrial: (tenantId: string, data: { planSlug: string; cardTokenId?: string; billingEmail?: string; billingCountry?: string; billingCycle?: 'monthly' | 'annual' }) =>
        apiPost(`/billing/${tenantId}/subscription`, data),
    upgradeBillingPlan: (tenantId: string, data: { planSlug: string; cardTokenId?: string; billingCycle?: 'monthly' | 'annual' }) =>
        apiPost(`/billing/${tenantId}/subscription/upgrade`, data),
    cancelBillingSubscription: (tenantId: string, data: { immediate?: boolean; reason?: string }) =>
        apiPost(`/billing/${tenantId}/subscription/cancel`, data),
    updateBillingPaymentMethod: (tenantId: string, data: { cardTokenId: string }) =>
        apiPost(`/billing/${tenantId}/subscription/payment-method`, data),
    pauseBillingSubscription: (tenantId: string, data?: { reason?: string }) =>
        apiPost(`/billing/${tenantId}/subscription/pause`, data || {}),
    resumeBillingSubscription: (tenantId: string) =>
        apiPost(`/billing/${tenantId}/subscription/resume`, {}),
    syncBillingSubscription: (tenantId: string) =>
        apiPost(`/billing/${tenantId}/subscription/sync`, {}),
    getBillingUsage: (tenantId: string) => apiGet(`/billing/${tenantId}/usage`),
    getRestrictionStatus: (tenantId: string) => apiGet(`/billing/${tenantId}/restriction-status`),
    cancelPendingDowngrade: (tenantId: string) =>
        apiPost(`/billing/${tenantId}/subscription/cancel-pending-downgrade`, {}),

    // --- Checkout: operator resolved at runtime + stored payment methods ---
    getBillingPublicConfig: (country?: string) =>
        apiGet<BillingPublicConfig>(`/billing/public/config${country ? `?country=${encodeURIComponent(country)}` : ""}`),
    getPaymentAcceptance: (tenantId: string) =>
        apiGet<PaymentAcceptanceContracts>(`/billing/payment-sources/${tenantId}/acceptance`),
    listPaymentSources: (tenantId: string) =>
        apiGet<StoredPaymentSource[]>(`/billing/payment-sources/${tenantId}`),
    /** `token` is minted CLIENT-SIDE by the operator: raw card data never reaches our API. */
    addPaymentSource: (
        tenantId: string,
        data: {
            kind: PaymentSourceKind;
            token: string;
            customerEmail?: string;
            makeDefault?: boolean;
            consentId: string;
            acceptEndUserPolicy: true;
            acceptPersonalDataAuth: true;
        },
    ) => apiPost<AddPaymentSourceResult>(`/billing/payment-sources/${tenantId}`, data),
    getPaymentSourceStatus: (tenantId: string, sourceId: string) =>
        apiGet<{
            status: PaymentSourceStatus;
            requiresAuthorization?: boolean;
            authorizationUrl?: string;
        }>(`/billing/payment-sources/${tenantId}/${sourceId}/status`),
    setDefaultPaymentSource: (tenantId: string, sourceId: string) =>
        apiPut(`/billing/payment-sources/${tenantId}/${sourceId}/default`, {}),
    deletePaymentSource: (tenantId: string, sourceId: string) =>
        apiDelete(`/billing/payment-sources/${tenantId}/${sourceId}`),

    // ─── Cobros del tenant a SU cliente final (no confundir con billing, que
    // es lo que el tenant nos paga a nosotros) ───
    getTenantPaymentsConfig: (tenantId: string) => apiGet<TenantPaymentsConfig>(`/tenant-payments/${tenantId}/config`),

    /** Cómo va el negocio en plata: cobrado, por cobrar, en proceso y perdido. */
    getSalesSummary: (tenantId: string, start?: string, end?: string) => {
        const qs = new URLSearchParams();
        if (start) qs.set('start', start);
        if (end) qs.set('end', end);
        const suffix = qs.toString() ? `?${qs.toString()}` : '';
        return apiGet<SalesMoneySummary[]>(`/tenant-payments/${tenantId}/sales-summary${suffix}`);
    },
    setTenantPaymentsConfig: (
        tenantId: string,
        data: TenantPaymentConfigInput | { accessToken?: string; publicKey?: string; webhookSecret?: string },
    ) =>
        apiPut<TenantPaymentsConfig>(`/tenant-payments/${tenantId}/config`, data),
    setTenantPaymentsProviderConfig: (
        tenantId: string,
        provider: TenantPaymentProvider,
        data: TenantPaymentConfigInput,
    ) => apiPut<TenantPaymentsConfig>(`/tenant-payments/${tenantId}/config/${provider}`, data),
    activateTenantPaymentsProvider: (tenantId: string, provider: TenantPaymentProvider) =>
        apiPut<TenantPaymentsConfig>(`/tenant-payments/${tenantId}/active-provider`, { provider }),
    disconnectTenantPaymentsProvider: (tenantId: string, provider: TenantPaymentProvider) =>
        apiDelete(`/tenant-payments/${tenantId}/config/${provider}`),
    disconnectTenantPayments: (tenantId: string) => apiDelete(`/tenant-payments/${tenantId}/config`),

    // ─── Public booking config ───
    getPublicBookingConfig: (tenantId: string) =>
        apiGet(`/appointments/${tenantId}/public-booking-config`),
    updatePublicBookingConfig: (tenantId: string, data: { enabled?: boolean; welcomeText?: string; brandColor?: string }) =>
        apiPost(`/appointments/${tenantId}/public-booking-config`, data),

    getReminderSettings: (tenantId: string) =>
        apiGet(`/appointments/${tenantId}/reminder-settings`),
    updateReminderSettings: (tenantId: string, data: Record<string, boolean>) =>
        apiPost(`/appointments/${tenantId}/reminder-settings`, data),

    getBookingFlowsConfig: (tenantId: string) =>
        apiGet(`/appointments/${tenantId}/booking-flows-config`),
    updateBookingFlowsConfig: (tenantId: string, data: Record<string, unknown>) =>
        apiPost(`/appointments/${tenantId}/booking-flows-config`, data),

    getFinancialsForecast: (monthsAhead = 6, monthsHistory = 6) =>
        apiGet(`/financials/forecast?monthsAhead=${monthsAhead}&monthsHistory=${monthsHistory}`),

    // ─── Financials CSV export (super_admin) ───
    downloadFinancialsCsv: async (
        kind: "revenue" | "costs" | "tenant-profitability",
        params?: { months?: number; month?: string },
    ) => {
        const token = typeof window !== "undefined" ? localStorage.getItem("accessToken") : null;
        const qs = new URLSearchParams();
        if (params?.months) qs.set("months", String(params.months));
        if (params?.month) qs.set("month", params.month);
        const url = `${BASE_URL}/financials/export/${kind}.csv${qs.toString() ? `?${qs}` : ""}`;
        const res = await fetch(url, {
            method: "GET",
            headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) {
            return { success: false, error: `HTTP ${res.status}` };
        }
        const blob = await res.blob();
        const dlUrl = window.URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = dlUrl;
        const tag = params?.month ? `-${params.month}` : "";
        a.download = `parallly-${kind}${tag}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(dlUrl);
        return { success: true };
    },

    // ─── Billing invoice download ───
    downloadInvoice: async (tenantId: string, paymentId: string) => {
        const token = typeof window !== "undefined" ? localStorage.getItem("accessToken") : null;
        const res = await fetch(`${BASE_URL}/billing/${tenantId}/payments/${paymentId}/invoice`, {
            method: "GET",
            headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) {
            return { success: false, error: `HTTP ${res.status}` };
        }
        const blob = await res.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `parallly-invoice-${paymentId.slice(0, 8)}.pdf`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(url);
        return { success: true };
    },

    // ─── Invitations ───
    listInvitations: (tenantId: string) => apiGet(`/tenants/${tenantId}/invitations`),
    createInvitation: (tenantId: string, data: { email: string; role: string; skillTags?: string[] }) =>
        apiPost(`/tenants/${tenantId}/invitations`, data),
    resendInvitation: (tenantId: string, invitationId: string) =>
        apiPost(`/tenants/${tenantId}/invitations/${invitationId}/resend`, {}),
    revokeInvitation: (tenantId: string, invitationId: string) =>
        apiDelete(`/tenants/${tenantId}/invitations/${invitationId}`),
    getInvitationByToken: (token: string) => apiGet(`/invitations/by-token/${token}`),
    acceptInvitation: (token: string, data: { password: string; firstName: string; lastName?: string }) =>
        apiPost(`/invitations/by-token/${token}/accept`, data),

    // --- Billing admin (super_admin only) ---
    refundBillingPayment: (paymentId: string, data: { requestId: string; amountCents?: number; reason?: string; expectedRefundedAmountCents?: number }) =>
        apiPost<BillingRefundResult>(`/billing-admin/payments/${paymentId}/refund`, data),
    setTenantPlan: (tenantId: string, data: { planSlug: string; reason?: string }) =>
        apiPut(`/billing-admin/tenants/${tenantId}/plan`, data),
    grantCompPlan: (tenantId: string, data: { planSlug: string; durationDays: number; reason: string }) =>
        apiPost(`/billing-admin/tenants/${tenantId}/comp-plan`, data),

    /** Marca/desmarca un tenant como propio: sin factura DIAN y fuera de MRR. */
    setTenantInternal: (tenantId: string, data: { isInternal: boolean; reason: string }) =>
        apiPut(`/tenants/${tenantId}/internal`, data),

    // --- Fiscal (DIAN electronic invoicing — Colombia) ---
    getFiscalData: (tenantId: string) => apiGet(`/fiscal/${tenantId}/data`),
    updateFiscalData: (tenantId: string, data: Record<string, any>) =>
        apiPut(`/fiscal/${tenantId}/data`, data),
    // El país de facturación decide si se exige NIT; hasta ahora se infería del huso
    // horario en el alta y no había forma de corregirlo.
    updateBillingCountry: (tenantId: string, billingCountry: string) =>
        apiPatch<{ billingCountry: string; required: boolean }>(`/fiscal/${tenantId}/billing-country`, { billingCountry }),
    getFiscalInvoices: (tenantId: string) => apiGet(`/fiscal/${tenantId}/invoices`),
    retryTenantFiscalInvoice: (tenantId: string, id: string) => apiPost(`/fiscal/${tenantId}/invoices/${id}/retry`, {}),
    downloadFiscalInvoice: async (tenantId: string, id: string, kind: "pdf" | "xml" = "pdf", format?: "official" | "branded") => {
        const token = typeof window !== "undefined" ? localStorage.getItem("accessToken") : null;
        const qs = kind === "pdf" && format ? `?format=${format}` : "";
        const res = await fetch(`${BASE_URL}/fiscal/${tenantId}/invoices/${id}/${kind}${qs}`, {
            method: "GET",
            headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) return { success: false, error: `HTTP ${res.status}` };
        const blob = await res.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `parallly-${id.slice(0, 8)}.${kind}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(url);
        return { success: true };
    },
    // super_admin only
    getFiscalConfig: () => apiGet(`/fiscal-admin/config`),
    updateFiscalConfig: (data: Record<string, any>) => apiPut(`/fiscal-admin/config`, data),
    getFiscalAdminInvoices: (params?: { status?: string; tenantId?: string; page?: number }) => {
        const qs = new URLSearchParams();
        if (params?.status) qs.set("status", params.status);
        if (params?.tenantId) qs.set("tenantId", params.tenantId);
        if (params?.page) qs.set("page", String(params.page));
        const q = qs.toString();
        return apiGet(`/fiscal-admin/invoices${q ? `?${q}` : ""}`);
    },
    retryFiscalInvoice: (id: string) => apiPost(`/fiscal-admin/invoices/${id}/retry`, {}),
    /** Anula una factura que todavía NO consumió consecutivo DIAN. */
    cancelFiscalInvoice: (id: string, reason: string) =>
        apiPost(`/fiscal-admin/invoices/${id}/cancel`, { reason }),
    reissueFiscalInvoice: (id: string) => apiPost(`/fiscal-admin/invoices/${id}/reissue`, {}),
    getFactusHealth: () => apiGet(`/fiscal-admin/factus/health`),
    getFactusNumberingRanges: () => apiGet(`/fiscal-admin/factus/numbering-ranges`),
    previewFiscalInvoice: async (type?: string) => {
        const token = typeof window !== "undefined" ? localStorage.getItem("accessToken") : null;
        const res = await fetch(`${BASE_URL}/fiscal-admin/preview-invoice${type ? `?type=${type}` : ""}`, {
            method: "GET",
            headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) return { success: false, error: `HTTP ${res.status}` };
        const blob = await res.blob();
        const url = window.URL.createObjectURL(blob);
        window.open(url, "_blank");
        setTimeout(() => window.URL.revokeObjectURL(url), 60000);
        return { success: true };
    },
    testFiscalInvoice: () => apiPost(`/fiscal-admin/test-invoice`, {}),

    // --- WA Template creation ---
    createWhatsAppTemplate: (data: { name: string; language: string; category: string; components: any[]; phoneNumberId?: string }) =>
        apiPost('/channels/whatsapp/templates/create', data),

    // --- Saved Reports (Custom Report Builder) ---
    listSavedReports: (tenantId: string) =>
        apiGet(`/analytics-config/saved-reports/${tenantId}`),
    getSavedReport: (tenantId: string, reportId: string) =>
        apiGet(`/analytics-config/saved-reports/${tenantId}/${reportId}`),
    createSavedReport: (tenantId: string, data: { name: string; description?: string; config: any }) =>
        apiPost(`/analytics-config/saved-reports/${tenantId}`, data),
    updateSavedReport: (tenantId: string, reportId: string, data: any) =>
        apiPut(`/analytics-config/saved-reports/${tenantId}/${reportId}`, data),
    deleteSavedReport: (tenantId: string, reportId: string) =>
        apiDelete(`/analytics-config/saved-reports/${tenantId}/${reportId}`),

    // --- Plan management (super_admin) ---
    getWhatsappFundingReadiness: () => apiGet<{ numbers: any[] }>('/whatsapp/spend/funding-readiness'),
    checkWhatsappFunding: (phoneNumberId: string) => apiPost('/channels/whatsapp/connection/check-funding', { phoneNumberId }),
    // The only writer of `channel_accounts.waba_timezone`. Without it the spend
    // admission refuses every chargeable send of that number (`timezone_missing`).
    setWhatsappBillingTimeZone: (phoneNumberId: string, timeZone: string) =>
        apiPost<{ phoneNumberId: string; timeZone: string; alsoApplied: string[] }>('/channels/whatsapp/connection/billing-timezone', { phoneNumberId, timeZone }),
    getAdminLlmSpend: () => apiGet<any>('/billing-admin/llm-spend'),
    getAdminPlans: () => apiGet('/billing-admin/plans'),
    getAdminPlan: (slug: string) => apiGet(`/billing-admin/plans/${slug}`),
    getFeatureRegistry: () => apiGet('/billing-admin/feature-registry'),
    updateAdminPlan: (slug: string, data: any) => apiPut(`/billing-admin/plans/${slug}`, data),
    invalidatePlanCache: (slug: string) => apiPost(`/billing-admin/plans/${slug}/invalidate-cache`, {}),
    createAdminPlan: (data: { slug: string; name: string; copyFrom?: string; features?: Record<string, any>; isActive?: boolean }) =>
        apiPost('/billing-admin/plans', data),
    archiveAdminPlan: (slug: string, reason?: string) => apiPost(`/billing-admin/plans/${slug}/archive`, { reason }),
    unarchiveAdminPlan: (slug: string, reason?: string) => apiPost(`/billing-admin/plans/${slug}/unarchive`, { reason }),
    getPaymentProviderStatus: () =>
        apiGet<PaymentProvidersStatus>(
            '/billing-admin/provider-status',
        ),
    // --- Payment provider routing (the runtime operator switch, super_admin) ---
    // Scope: NEW acquisitions only. A live subscription keeps billing through the
    // provider it was created with, so flipping a country never migrates anyone.
    getProviderRouting: () =>
        apiGet<ProviderRoutingConfig>('/billing-admin/providers'),
    updateProviderRouting: (body: ProviderRoutingPatch) =>
        apiPut<ProviderRoutingConfig>('/billing-admin/providers', body),
    /**
     * L2 per-tenant pin, the only thing that outranks the country default.
     * `reason` is mandatory; `force` is required when a live subscription exists.
     *
     * `provider: 'auto'` CLEARS the pin and returns the tenant to its country's
     * operator. It answers `paymentProviderOverride: null`, and `lastBilledBy`
     * reports who charged the tenant last — a record, not a routing input.
     */
    setTenantPaymentProvider: (
        tenantId: string,
        body: { provider: PaymentProviderName | 'auto'; reason: string; force?: boolean },
    ) =>
        apiPut<{
            tenantId: string;
            paymentProviderOverride: PaymentProviderName | null;
            lastBilledBy: PaymentProviderName | null;
            affectsExistingSubscription: boolean;
        }>(
            `/billing-admin/tenants/${tenantId}/payment-provider`,
            body,
        ),
    reconcileBilling: (scope?: 'full' | 'past_due') =>
        apiPost<{ scope: string; scanned: number; drift?: number; repaired: number; errors: number }>(
            '/billing-admin/reconcile',
            scope ? { scope } : {},
        ),
    listAdminSubscriptions: (p?: { status?: string; provider?: string; plan?: string; q?: string; page?: number; limit?: number }) => {
        const qs = new URLSearchParams();
        if (p?.status) qs.set('status', p.status);
        if (p?.provider) qs.set('provider', p.provider);
        if (p?.plan) qs.set('plan', p.plan);
        if (p?.q) qs.set('q', p.q);
        if (p?.page) qs.set('page', String(p.page));
        if (p?.limit) qs.set('limit', String(p.limit));
        const s = qs.toString();
        return apiGet<{ items: any[]; total: number; page: number; limit: number }>(`/billing-admin/subscriptions${s ? `?${s}` : ''}`);
    },
    listAdminPayments: (p?: { status?: string; provider?: string; tenantId?: string; page?: number; limit?: number }) => {
        const qs = new URLSearchParams();
        if (p?.status) qs.set('status', p.status);
        if (p?.provider) qs.set('provider', p.provider);
        if (p?.tenantId) qs.set('tenantId', p.tenantId);
        if (p?.page) qs.set('page', String(p.page));
        if (p?.limit) qs.set('limit', String(p.limit));
        const s = qs.toString();
        return apiGet<{ items: any[]; total: number; page: number; limit: number }>(`/billing-admin/payments${s ? `?${s}` : ''}`);
    },
    listAdminBillingEvents: (p?: { eventType?: string; provider?: string; tenantId?: string; page?: number; limit?: number }) => {
        const qs = new URLSearchParams();
        if (p?.eventType) qs.set('eventType', p.eventType);
        if (p?.provider) qs.set('provider', p.provider);
        if (p?.tenantId) qs.set('tenantId', p.tenantId);
        if (p?.page) qs.set('page', String(p.page));
        if (p?.limit) qs.set('limit', String(p.limit));
        const s = qs.toString();
        return apiGet<{ items: any[]; total: number; page: number; limit: number }>(`/billing-admin/events${s ? `?${s}` : ''}`);
    },

    // --- Coupons (super_admin CRUD + tenant redeem) ---
    listCoupons: (active?: boolean) =>
        apiGet(`/billing-coupons/admin${active !== undefined ? `?active=${active}` : ""}`),
    createCoupon: (data: any) => apiPost(`/billing-coupons/admin`, data),
    updateCoupon: (id: string, data: any) => apiPut(`/billing-coupons/admin/${id}`, data),
    deactivateCoupon: (id: string) => apiDelete(`/billing-coupons/admin/${id}`),
    listCouponRedemptions: (id: string) => apiGet(`/billing-coupons/admin/${id}/redemptions`),
    listAllCouponRedemptions: () => apiGet(`/billing-coupons/admin/redemptions`),
    listCouponBatches: () => apiGet(`/billing-coupons/admin/batches`),
    generateCouponBatch: (data: {
        label: string;
        count: number;
        freeMonths: number;
        validDays: number;
        appliesToPlanIds?: string[];
        description?: string;
        reason?: string;
        ownerPin?: string;
    }) => apiPost(`/billing-coupons/admin/batches`, data),
    getCouponGovernance: () => apiGet(`/billing-coupons/admin/governance`),
    updateCouponGovernance: (data: {
        monthlyGiftedMonthsCap?: number | null;
        requireReason?: boolean;
        highImpactThresholdMonths?: number;
        maxStackedMonthsPerTenant?: number | null;
    }) => apiPut(`/billing-coupons/admin/governance`, data),
    listCouponBatchCodes: (batchId: string) => apiGet(`/billing-coupons/admin/batches/${batchId}/codes`),
    deactivateCouponBatch: (batchId: string) => apiDelete(`/billing-coupons/admin/batches/${batchId}`),
    revokeCouponRedemption: (redemptionId: string, reason?: string) =>
        apiPost(`/billing-coupons/admin/redemptions/${redemptionId}/revoke`, { reason }),
    validateCoupon: (tenantId: string, data: { code: string; planId: string }) =>
        apiPost(`/billing-coupons/validate/${tenantId}`, data),
    redeemCoupon: (tenantId: string, code: string) =>
        apiPost(`/billing-coupons/redeem/${tenantId}`, { code }),

    // --- Feature Requests (Apr 27) ---
    listFeatureRequests: (params?: { status?: string; category?: string; search?: string; sort?: string }) => {
        const qs = new URLSearchParams();
        if (params?.status) qs.set("status", params.status);
        if (params?.category) qs.set("category", params.category);
        if (params?.search) qs.set("search", params.search);
        if (params?.sort) qs.set("sort", params.sort);
        const q = qs.toString();
        return apiGet<any[]>(`/feature-requests${q ? `?${q}` : ""}`);
    },
    getFeatureRequest: (id: string) => apiGet<any>(`/feature-requests/${id}`),
    findSimilarFeatureRequests: (text: string) =>
        apiGet<any[]>(`/feature-requests/similar?text=${encodeURIComponent(text)}`),
    createFeatureRequest: (data: { title: string; description: string; category?: string }) =>
        apiPost<any>(`/feature-requests`, data),
    voteFeatureRequest: (id: string) => apiPost(`/feature-requests/${id}/vote`, {}),
    unvoteFeatureRequest: (id: string) =>
        authFetch(`/feature-requests/${id}/vote`, { method: "DELETE" }).then((r) => r.status === 204 ? { success: true } : r.json()),
    getFeatureRequestChangelog: () => apiGet<any[]>(`/feature-requests/changelog`),

    // --- External CRM integrations (Apr 28) ---
    listCrmProviders: () => apiGet<{ providers: string[] }>(`/external-crm/providers`),
    listCrmConnections: (tenantId: string) =>
        apiGet<any[]>(`/external-crm/${tenantId}/connections`),
    startCrmConnect: (tenantId: string, provider: string) =>
        apiPost<{ authorizeUrl: string }>(`/external-crm/${tenantId}/connect/${provider}`, {}),
    testCrmConnection: (tenantId: string, connectionId: string) =>
        apiPost<{ ok: boolean; details?: string }>(`/external-crm/${tenantId}/connections/${connectionId}/test`, {}),
    disconnectCrm: (tenantId: string, connectionId: string) =>
        authFetch(`/external-crm/${tenantId}/connections/${connectionId}`, { method: "DELETE" }).then((r) => r.status === 204 ? { success: true } : r.json()),
    previewCrmImport: (tenantId: string, connectionId: string) =>
        apiGet<any>(`/external-crm/${tenantId}/connections/${connectionId}/import/preview`),
    startCrmImport: (tenantId: string, connectionId: string) =>
        apiPost<{ importId: string; status: string }>(`/external-crm/${tenantId}/connections/${connectionId}/import/start`, {}),
    getCrmImport: (tenantId: string, importId: string) =>
        apiGet<any>(`/external-crm/${tenantId}/imports/${importId}`),
    listCrmImports: (tenantId: string, connectionId: string) =>
        apiGet<any[]>(`/external-crm/${tenantId}/connections/${connectionId}/imports`),
    listFeatureRequestComments: (id: string) =>
        apiGet<any[]>(`/feature-requests/${id}/comments`),
    commentFeatureRequest: (id: string, body: string) =>
        apiPost(`/feature-requests/${id}/comments`, { body }),
    updateFeatureRequestStatus: (id: string, data: { status: string; declinedReason?: string }) =>
        apiPatch(`/feature-requests/${id}/status`, data),
    mergeFeatureRequest: (sourceId: string, targetId: string) =>
        apiPost(`/feature-requests/${sourceId}/merge`, { targetId }),

    fetch: async (endpoint: string, options: RequestInit = {}) => {
        const res = await authFetch(endpoint, options);
        if (!res.ok) {
            let errorMsg = `HTTP error! status: ${res.status}`;
            try {
                const json = await res.json();
                errorMsg = json.message || errorMsg;
            } catch (e) {}
            throw new Error(errorMsg);
        }
        if (res.status === 204) return { success: true };
        return res.json();
    },

    // ─── Business Info (company identity the agent references) ───
    getBusinessInfo: (tenantId: string) =>
        apiGet<any>(`/business-info/${tenantId}`),
    updateBusinessInfo: (tenantId: string, data: any) =>
        apiPut<any>(`/business-info/${tenantId}`, data),

    // ─── FAQs (first-class Q&A) ───
    listFaqs: (tenantId: string, opts?: { publishedOnly?: boolean; category?: string }) => {
        const q = new URLSearchParams();
        if (opts?.publishedOnly !== undefined) q.set("publishedOnly", String(opts.publishedOnly));
        if (opts?.category) q.set("category", opts.category);
        const qs = q.toString();
        return apiGet<any[]>(`/faqs/${tenantId}${qs ? `?${qs}` : ""}`);
    },
    createFaq: (tenantId: string, data: any) =>
        apiPost<any>(`/faqs/${tenantId}`, data),
    updateFaq: (tenantId: string, id: string, data: any) =>
        apiPut<any>(`/faqs/${tenantId}/${id}`, data),
    deleteFaq: (tenantId: string, id: string) =>
        apiDelete(`/faqs/${tenantId}/${id}`),

    // ─── Policies (versioned legal/operational) ───
    listPolicies: (tenantId: string) =>
        apiGet<any[]>(`/policies/${tenantId}`),
    getPolicy: (tenantId: string, type: string) =>
        apiGet<any>(`/policies/${tenantId}/${type}`),
    listPolicyVersions: (tenantId: string, type: string) =>
        apiGet<any[]>(`/policies/${tenantId}/${type}/versions`),
    upsertPolicy: (tenantId: string, data: { type: string; title: string; content: string }) =>
        apiPost<any>(`/policies/${tenantId}`, data),
    deletePolicy: (tenantId: string, id: string) =>
        apiDelete(`/policies/${tenantId}/${id}`),

    // ─── Test Agent (dry-run with debug info) ───
    testAgent: (tenantId: string, agentId: string, data: {
        runtimeSessionId?: string;
        configurationRevisionId?: string;
        message: string;
        channelType?: 'whatsapp' | 'instagram' | 'messenger' | 'telegram' | 'web_widget';
        conversationHistory?: Array<{ role: string; content: string }>;
        options?: { disableTools?: boolean; surface?: 'setup_wizard' | 'agent_editor' };
    }) =>
        apiPost<any>(`/agent-test/${tenantId}/${agentId}`, data),

    // ─── Offers / Promotions ───
    listOffers: (tenantId: string, activeOnly = false) => {
        const qs = activeOnly ? "?activeOnly=true" : "";
        return apiGet<any[]>(`/offers/${tenantId}${qs}`);
    },
    createOffer: (tenantId: string, data: any) =>
        apiPost<any>(`/offers/${tenantId}`, data),
    updateOffer: (tenantId: string, id: string, data: any) =>
        apiPut<any>(`/offers/${tenantId}/${id}`, data),
    deleteOffer: (tenantId: string, id: string) =>
        apiDelete(`/offers/${tenantId}/${id}`),

    // ─── Offboarding ───
    cancelAccount: (tenantId: string, reason?: string) =>
        apiPost(`/offboarding/${tenantId}/cancel`, { reason }),
    getOffboardingStatus: (tenantId: string) =>
        apiGet<{ subscriptionStatus: string; currentPeriodEnd: string | null }>(`/offboarding/${tenantId}/status`),

    // ─── Vacation Rental ───
    listProperties: (tenantId: string) => apiGet(`/vacation-rental/${tenantId}/properties`),
    createProperty: (tenantId: string, data: any) => apiPost(`/vacation-rental/${tenantId}/properties`, data),
    getProperty: (tenantId: string, propertyId: string) => apiGet(`/vacation-rental/${tenantId}/properties/${propertyId}`),
    updateProperty: (tenantId: string, propertyId: string, data: any) => apiPut(`/vacation-rental/${tenantId}/properties/${propertyId}`, data),
    deleteProperty: (tenantId: string, propertyId: string) => apiDelete(`/vacation-rental/${tenantId}/properties/${propertyId}`),
    getPropertyAvailability: (tenantId: string, propertyId: string, checkIn: string, checkOut: string) => apiGet(`/vacation-rental/${tenantId}/properties/${propertyId}/availability?checkIn=${checkIn}&checkOut=${checkOut}`),
    getPropertyCalendar: (tenantId: string, propertyId: string, month: string) => apiGet(`/vacation-rental/${tenantId}/properties/${propertyId}/calendar?month=${month}`),
    listPropertyBookings: (tenantId: string, propertyId: string) => apiGet(`/vacation-rental/${tenantId}/properties/${propertyId}/bookings`),
    /**
     * El registro global de estadías. Antes solo existía la lista por
     * propiedad, así que para encontrar una reserva había que abrir primero el
     * alojamiento — y un agente, que no administra el catálogo, no llegaba.
     */
    listStays: (tenantId: string, params: Record<string, string | number | undefined> = {}) => {
        const query = Object.entries(params)
            .filter(([, v]) => v !== undefined && v !== '' && v !== null)
            .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
            .join('&');
        return apiGet(`/vacation-rental/${tenantId}/stays${query ? `?${query}` : ''}`);
    },
    createPropertyBooking: (tenantId: string, propertyId: string, data: any) => apiPost(`/vacation-rental/${tenantId}/properties/${propertyId}/bookings`, data),
    cancelPropertyBooking: (tenantId: string, bookingId: string) => apiPut(`/vacation-rental/${tenantId}/bookings/${bookingId}/cancel`, {}),
    listPropertyFeeds: (tenantId: string, propertyId: string) => apiGet(`/vacation-rental/${tenantId}/properties/${propertyId}/feeds`),
    addPropertyFeed: (tenantId: string, propertyId: string, data: any) => apiPost(`/vacation-rental/${tenantId}/properties/${propertyId}/feeds`, data),
    updatePropertyFeed: (tenantId: string, feedId: string, data: any) => apiPut(`/vacation-rental/${tenantId}/feeds/${feedId}`, data),
    deletePropertyFeed: (tenantId: string, feedId: string) => apiDelete(`/vacation-rental/${tenantId}/feeds/${feedId}`),
    syncPropertyFeed: (tenantId: string, feedId: string, force = false) => apiPost(`/vacation-rental/${tenantId}/feeds/${feedId}/sync${force ? '?force=true' : ''}`, {}),
    createPropertyBlock: (tenantId: string, propertyId: string, data: { checkIn: string, checkOut: string, summary?: string }) => apiPost(`/vacation-rental/${tenantId}/properties/${propertyId}/blocks`, data),
    deletePropertyBlock: (tenantId: string, blockId: string) => apiDelete(`/vacation-rental/${tenantId}/blocks/${blockId}`),

    // ─── Tours / Travel Packages (turismo: tours + agencia_viajes) ───
    listTourPackages: (tenantId: string, includeInactive = false) =>
        apiGet(`/tours/${tenantId}/packages${includeInactive ? '?includeInactive=true' : ''}`),
    createTourPackage: (tenantId: string, data: any) =>
        apiPost(`/tours/${tenantId}/packages`, data),
    getTourPackage: (tenantId: string, packageId: string) =>
        apiGet(`/tours/${tenantId}/packages/${packageId}`),
    updateTourPackage: (tenantId: string, packageId: string, data: any) =>
        apiPut(`/tours/${tenantId}/packages/${packageId}`, data),
    deleteTourPackage: (tenantId: string, packageId: string) =>
        apiDelete(`/tours/${tenantId}/packages/${packageId}`),
    listTourInventory: (tenantId: string, packageId: string, fromDate?: string) =>
        apiGet(`/tours/${tenantId}/packages/${packageId}/inventory${fromDate ? `?fromDate=${fromDate}` : ''}`),
    createTourInventory: (tenantId: string, packageId: string, data: { departureDate: string; departureTime?: string; totalSeats: number; priceOverride?: number; notes?: string }) =>
        apiPost(`/tours/${tenantId}/packages/${packageId}/inventory`, data),
    deleteTourInventory: (tenantId: string, inventoryId: string) =>
        apiDelete(`/tours/${tenantId}/inventory/${inventoryId}`),
    checkTourAvailability: (tenantId: string, packageId: string, date: string, partySize: number) =>
        apiGet(`/tours/${tenantId}/packages/${packageId}/availability?date=${date}&partySize=${partySize}`),
    listTourBookings: (tenantId: string, packageId?: string) =>
        apiGet(`/tours/${tenantId}/bookings${packageId ? `?packageId=${packageId}` : ''}`),
    createTourBooking: (tenantId: string, data: any) =>
        apiPost(`/tours/${tenantId}/bookings`, data),
    cancelTourBooking: (tenantId: string, bookingId: string) =>
        apiPut(`/tours/${tenantId}/bookings/${bookingId}/cancel`, {}),

    // ─── Treatment Plans (salud / dental, fisioterapia, estética) ───
    listAllTreatmentPlans: (tenantId: string, params?: { status?: string; search?: string }) => {
        const qs = new URLSearchParams();
        if (params?.status) qs.set("status", params.status);
        if (params?.search) qs.set("search", params.search);
        const q = qs.toString();
        return apiGet(`/treatment-plans/${tenantId}/all${q ? `?${q}` : ""}`);
    },
    listTreatmentPlans: (tenantId: string, contactId: string) =>
        apiGet(`/treatment-plans/${tenantId}/contacts/${contactId}`),
    getTreatmentPlan: (tenantId: string, planId: string) =>
        apiGet(`/treatment-plans/${tenantId}/plans/${planId}`),
    createTreatmentPlan: (tenantId: string, data: { contactId: string; name: string; planType?: string; totalSessions: number; frequencyDays?: number; totalCost?: number; currency?: string; startedAt?: string; notes?: string }) =>
        apiPost(`/treatment-plans/${tenantId}/plans`, data),
    updateTreatmentPlan: (tenantId: string, planId: string, data: any) =>
        apiPut(`/treatment-plans/${tenantId}/plans/${planId}`, data),
    cancelTreatmentPlan: (tenantId: string, planId: string) =>
        apiDelete(`/treatment-plans/${tenantId}/plans/${planId}`),
    addTreatmentSession: (tenantId: string, planId: string, data: { scheduledAt?: string; appointmentId?: string; notes?: string }) =>
        apiPost(`/treatment-plans/${tenantId}/plans/${planId}/sessions`, data),
    completeTreatmentSession: (tenantId: string, sessionId: string) =>
        apiPut(`/treatment-plans/${tenantId}/sessions/${sessionId}/complete`, {}),
    cancelTreatmentSession: (tenantId: string, sessionId: string) =>
        apiPut(`/treatment-plans/${tenantId}/sessions/${sessionId}/cancel`, {}),

    // ─── Pets (veterinaria) ───
    // ─── Photography ───
    listPhotoSessions: (tenantId: string, params?: { status?: string; sessionType?: string; search?: string }) => {
        const qs = new URLSearchParams();
        if (params?.status) qs.set("status", params.status);
        if (params?.sessionType) qs.set("sessionType", params.sessionType);
        if (params?.search) qs.set("search", params.search);
        const q = qs.toString();
        return apiGet(`/photography/${tenantId}/sessions${q ? `?${q}` : ""}`);
    },
    getPhotoSession: (tenantId: string, sessionId: string) =>
        apiGet(`/photography/${tenantId}/sessions/${sessionId}`),
    createPhotoSession: (tenantId: string, data: any) =>
        apiPost(`/photography/${tenantId}/sessions`, data),
    updatePhotoSession: (tenantId: string, sessionId: string, data: any) =>
        apiPut(`/photography/${tenantId}/sessions/${sessionId}`, data),
    deliverPhotoSession: (tenantId: string, sessionId: string, data: { galleryUrl: string; galleryPassword?: string }) =>
        apiPut(`/photography/${tenantId}/sessions/${sessionId}/deliver`, data),

    listAllPets: (tenantId: string, params?: { species?: string; search?: string; limit?: number; offset?: number }) => {
        const qs = new URLSearchParams();
        if (params?.species) qs.set("species", params.species);
        if (params?.search) qs.set("search", params.search);
        if (params?.limit !== undefined) qs.set("limit", String(params.limit));
        if (params?.offset !== undefined) qs.set("offset", String(params.offset));
        const q = qs.toString();
        return apiGet(`/pets/${tenantId}/all${q ? `?${q}` : ""}`);
    },
    listPetsForContact: (tenantId: string, contactId: string) =>
        apiGet(`/pets/${tenantId}/contacts/${contactId}`),
    getPet: (tenantId: string, petId: string) =>
        apiGet(`/pets/${tenantId}/pets/${petId}`),
    createPet: (tenantId: string, data: {
        contactId: string; name: string; species?: string; breed?: string;
        sex?: string; isNeutered?: boolean; birthDate?: string; weightKg?: number;
        color?: string; microchipId?: string; allergies?: string;
        chronicConditions?: string; currentMedications?: string; photoUrl?: string;
    }) => apiPost(`/pets/${tenantId}/pets`, data),
    updatePet: (tenantId: string, petId: string, data: any) =>
        apiPut(`/pets/${tenantId}/pets/${petId}`, data),
    deletePet: (tenantId: string, petId: string) =>
        apiDelete(`/pets/${tenantId}/pets/${petId}`),
    addPetVaccination: (tenantId: string, petId: string, data: {
        vaccineName: string; appliedAt: string; nextDueAt?: string;
        lotNumber?: string; vetName?: string; notes?: string;
    }) => apiPost(`/pets/${tenantId}/pets/${petId}/vaccinations`, data),
    deletePetVaccination: (tenantId: string, vaccinationId: string) =>
        apiDelete(`/pets/${tenantId}/vaccinations/${vaccinationId}`),

    // ─── Restaurants ───
    listMenuCategories: (tenantId: string, includeInactive = false) =>
        apiGet(`/restaurants/${tenantId}/categories?includeInactive=${includeInactive}`),
    createMenuCategory: (tenantId: string, data: { name: string; description?: string; sortOrder?: number }) =>
        apiPost(`/restaurants/${tenantId}/categories`, data),
    updateMenuCategory: (tenantId: string, id: string, data: any) =>
        apiPut(`/restaurants/${tenantId}/categories/${id}`, data),
    deleteMenuCategory: (tenantId: string, id: string) =>
        apiDelete(`/restaurants/${tenantId}/categories/${id}`),
    listMenuItems: (tenantId: string, params?: { categoryId?: string; availableOnly?: boolean; includeInactive?: boolean }) => {
        const qs = new URLSearchParams();
        if (params?.categoryId) qs.set("categoryId", params.categoryId);
        if (params?.availableOnly) qs.set("availableOnly", "true");
        if (params?.includeInactive) qs.set("includeInactive", "true");
        const q = qs.toString();
        return apiGet(`/restaurants/${tenantId}/items${q ? `?${q}` : ""}`);
    },
    getMenuItem: (tenantId: string, id: string) =>
        apiGet(`/restaurants/${tenantId}/items/${id}`),
    createMenuItem: (tenantId: string, data: any) =>
        apiPost(`/restaurants/${tenantId}/items`, data),
    updateMenuItem: (tenantId: string, id: string, data: any) =>
        apiPut(`/restaurants/${tenantId}/items/${id}`, data),
    deleteMenuItem: (tenantId: string, id: string) =>
        apiDelete(`/restaurants/${tenantId}/items/${id}`),
    listFoodOrders: (tenantId: string, params?: { status?: string; limit?: number }) => {
        const qs = new URLSearchParams();
        if (params?.status) qs.set("status", params.status);
        if (params?.limit) qs.set("limit", String(params.limit));
        const q = qs.toString();
        return apiGet(`/restaurants/${tenantId}/orders${q ? `?${q}` : ""}`);
    },
    getFoodOrder: (tenantId: string, id: string) =>
        apiGet(`/restaurants/${tenantId}/orders/${id}`),
    updateFoodOrderStatus: (tenantId: string, id: string, status: string) =>
        apiPut(`/restaurants/${tenantId}/orders/${id}/status`, { status }),
    listMenuPromotions: (tenantId: string, activeOnly = true) =>
        apiGet(`/restaurants/${tenantId}/promotions?activeOnly=${activeOnly}`),
    createMenuPromotion: (tenantId: string, data: any) =>
        apiPost(`/restaurants/${tenantId}/promotions`, data),
    deleteMenuPromotion: (tenantId: string, id: string) =>
        apiDelete(`/restaurants/${tenantId}/promotions/${id}`),

    // ─── Gyms ───
    listMembershipPlans: (tenantId: string, includeInactive = false) =>
        apiGet(`/gyms/${tenantId}/plans?includeInactive=${includeInactive}`),
    createMembershipPlan: (tenantId: string, data: any) =>
        apiPost(`/gyms/${tenantId}/plans`, data),
    updateMembershipPlan: (tenantId: string, id: string, data: any) =>
        apiPut(`/gyms/${tenantId}/plans/${id}`, data),
    deleteMembershipPlan: (tenantId: string, id: string) =>
        apiDelete(`/gyms/${tenantId}/plans/${id}`),
    listGymMembers: (tenantId: string, params?: { status?: string; search?: string; limit?: number }) => {
        const qs = new URLSearchParams();
        if (params?.status) qs.set("status", params.status);
        if (params?.search) qs.set("search", params.search);
        if (params?.limit) qs.set("limit", String(params.limit));
        const q = qs.toString();
        return apiGet(`/gyms/${tenantId}/members${q ? `?${q}` : ""}`);
    },
    getGymMember: (tenantId: string, id: string) =>
        apiGet(`/gyms/${tenantId}/members/${id}`),
    createGymMember: (tenantId: string, data: any) =>
        apiPost(`/gyms/${tenantId}/members`, data),
    freezeGymMember: (tenantId: string, id: string, days: number) =>
        apiPost(`/gyms/${tenantId}/members/${id}/freeze`, { days }),
    unfreezeGymMember: (tenantId: string, id: string) =>
        apiPost(`/gyms/${tenantId}/members/${id}/unfreeze`, {}),
    checkInGymMember: (tenantId: string, id: string, classId?: string) =>
        apiPost(`/gyms/${tenantId}/members/${id}/check-in`, { classId }),
    listFitnessClasses: (tenantId: string, params?: { from?: string; to?: string; classType?: string }) => {
        const qs = new URLSearchParams();
        if (params?.from) qs.set("from", params.from);
        if (params?.to) qs.set("to", params.to);
        if (params?.classType) qs.set("classType", params.classType);
        const q = qs.toString();
        return apiGet(`/gyms/${tenantId}/classes${q ? `?${q}` : ""}`);
    },
    createFitnessClass: (tenantId: string, data: any) =>
        apiPost(`/gyms/${tenantId}/classes`, data),
    cancelFitnessClass: (tenantId: string, id: string, reason?: string) =>
        apiPost(`/gyms/${tenantId}/classes/${id}/cancel`, { reason }),
    bookFitnessClass: (tenantId: string, classId: string, memberId: string) =>
        apiPost(`/gyms/${tenantId}/classes/${classId}/book`, { memberId }),

    // ─── Education ───
    listCourses: (tenantId: string, params?: { subject?: string; level?: string; modality?: string }) => {
        const qs = new URLSearchParams();
        if (params?.subject) qs.set("subject", params.subject);
        if (params?.level) qs.set("level", params.level);
        if (params?.modality) qs.set("modality", params.modality);
        const q = qs.toString();
        return apiGet(`/education/${tenantId}/courses${q ? `?${q}` : ""}`);
    },
    createCourse: (tenantId: string, data: any) =>
        apiPost(`/education/${tenantId}/courses`, data),
    updateCourse: (tenantId: string, id: string, data: any) =>
        apiPut(`/education/${tenantId}/courses/${id}`, data),
    deleteCourse: (tenantId: string, id: string) =>
        apiDelete(`/education/${tenantId}/courses/${id}`),
    listCourseCohorts: (tenantId: string, params?: { courseId?: string; status?: string }) => {
        const qs = new URLSearchParams();
        if (params?.courseId) qs.set("courseId", params.courseId);
        if (params?.status) qs.set("status", params.status);
        const q = qs.toString();
        return apiGet(`/education/${tenantId}/cohorts${q ? `?${q}` : ""}`);
    },
    createCohort: (tenantId: string, data: any) =>
        apiPost(`/education/${tenantId}/cohorts`, data),
    cancelCohort: (tenantId: string, id: string) =>
        apiPost(`/education/${tenantId}/cohorts/${id}/cancel`, {}),
    listEnrollments: (tenantId: string, params?: { cohortId?: string; contactId?: string; status?: string }) => {
        const qs = new URLSearchParams();
        if (params?.cohortId) qs.set("cohortId", params.cohortId);
        if (params?.contactId) qs.set("contactId", params.contactId);
        if (params?.status) qs.set("status", params.status);
        const q = qs.toString();
        return apiGet(`/education/${tenantId}/enrollments${q ? `?${q}` : ""}`);
    },
    createEnrollment: (tenantId: string, data: any) =>
        apiPost(`/education/${tenantId}/enrollments`, data),
    updateEnrollment: (tenantId: string, id: string, data: any) =>
        apiPut(`/education/${tenantId}/enrollments/${id}`, data),

    // ─── Insurance ───
    listInsurancePlans: (tenantId: string, params?: { type?: string; coverageLevel?: string }) => {
        const qs = new URLSearchParams();
        if (params?.type) qs.set("type", params.type);
        if (params?.coverageLevel) qs.set("coverageLevel", params.coverageLevel);
        const q = qs.toString();
        return apiGet(`/insurance/${tenantId}/plans${q ? `?${q}` : ""}`);
    },
    createInsurancePlan: (tenantId: string, data: any) => apiPost(`/insurance/${tenantId}/plans`, data),
    updateInsurancePlan: (tenantId: string, id: string, data: any) => apiPut(`/insurance/${tenantId}/plans/${id}`, data),
    deleteInsurancePlan: (tenantId: string, id: string) => apiDelete(`/insurance/${tenantId}/plans/${id}`),
    listInsuranceQuotes: (tenantId: string, params?: { contactId?: string; status?: string }) => {
        const qs = new URLSearchParams();
        if (params?.contactId) qs.set("contactId", params.contactId);
        if (params?.status) qs.set("status", params.status);
        const q = qs.toString();
        return apiGet(`/insurance/${tenantId}/quotes${q ? `?${q}` : ""}`);
    },
    createInsuranceQuote: (tenantId: string, data: any) => apiPost(`/insurance/${tenantId}/quotes`, data),
    updateInsuranceQuoteStatus: (tenantId: string, id: string, status: string) =>
        apiPut(`/insurance/${tenantId}/quotes/${id}/status`, { status }),
    listInsurancePolicies: (tenantId: string, params?: { status?: string }) => {
        const qs = new URLSearchParams();
        if (params?.status) qs.set("status", params.status);
        const q = qs.toString();
        return apiGet(`/insurance/${tenantId}/policies${q ? `?${q}` : ""}`);
    },
    createInsurancePolicy: (tenantId: string, data: any) => apiPost(`/insurance/${tenantId}/policies`, data),
    listInsuranceClaims: (tenantId: string, params?: { policyId?: string; status?: string }) => {
        const qs = new URLSearchParams();
        if (params?.policyId) qs.set("policyId", params.policyId);
        if (params?.status) qs.set("status", params.status);
        const q = qs.toString();
        return apiGet(`/insurance/${tenantId}/claims${q ? `?${q}` : ""}`);
    },
    fileInsuranceClaim: (tenantId: string, data: any) => apiPost(`/insurance/${tenantId}/claims`, data),

    // ─── Home services ───
    listServiceRequests: (tenantId: string, params?: { status?: string; urgency?: string }) => {
        const qs = new URLSearchParams();
        if (params?.status) qs.set("status", params.status);
        if (params?.urgency) qs.set("urgency", params.urgency);
        const q = qs.toString();
        return apiGet(`/home-services/${tenantId}/requests${q ? `?${q}` : ""}`);
    },
    getServiceRequest: (tenantId: string, id: string) => apiGet(`/home-services/${tenantId}/requests/${id}`),
    createServiceRequest: (tenantId: string, data: any) => apiPost(`/home-services/${tenantId}/requests`, data),
    updateServiceRequest: (tenantId: string, id: string, data: any) => apiPut(`/home-services/${tenantId}/requests/${id}`, data),

    // ─── Real Estate Listings (inmobiliaria) ───
    listListings: (tenantId: string, params?: { transactionType?: string; status?: string }) => {
        const qs = new URLSearchParams();
        if (params?.transactionType) qs.set('transactionType', params.transactionType);
        if (params?.status) qs.set('status', params.status);
        const q = qs.toString();
        return apiGet(`/listings/${tenantId}${q ? `?${q}` : ''}`);
    },
    getListing: (tenantId: string, listingId: string) =>
        apiGet(`/listings/${tenantId}/listings/${listingId}`),
    createListing: (tenantId: string, data: any) =>
        apiPost(`/listings/${tenantId}`, data),
    updateListing: (tenantId: string, listingId: string, data: any) =>
        apiPut(`/listings/${tenantId}/listings/${listingId}`, data),
    deleteListing: (tenantId: string, listingId: string) =>
        apiDelete(`/listings/${tenantId}/listings/${listingId}`),
    searchListings: (tenantId: string, params: any) => {
        const qs = new URLSearchParams();
        Object.entries(params || {}).forEach(([k, v]) => { if (v !== undefined && v !== '') qs.set(k, String(v)); });
        return apiGet(`/listings/${tenantId}/search?${qs.toString()}`);
    },
    listListingZones: (tenantId: string) =>
        apiGet(`/listings/${tenantId}/zones`),
    setListingZone: (tenantId: string, data: { neighborhood: string; agentId: string; city?: string }) =>
        apiPost(`/listings/${tenantId}/zones`, data),
    removeListingZone: (tenantId: string, mappingId: string) =>
        apiDelete(`/listings/${tenantId}/zones/${mappingId}`),

    // ─── Vehicle Inventory (automotriz) ───
    listVehicles: (tenantId: string, params?: { status?: string; search?: string; make?: string; category?: string; condition?: string; minPrice?: number; maxPrice?: number; limit?: number; offset?: number }) => {
        const qs = new URLSearchParams();
        Object.entries(params || {}).forEach(([k, v]) => { if (v !== undefined && v !== '') qs.set(k, String(v)); });
        const q = qs.toString();
        return apiGet(`/vehicles/${tenantId}${q ? `?${q}` : ''}`);
    },
    getVehicleStats: (tenantId: string) =>
        apiGet(`/vehicles/${tenantId}/stats`),
    getVehicle: (tenantId: string, vehicleId: string) =>
        apiGet(`/vehicles/${tenantId}/${vehicleId}`),
    createVehicle: (tenantId: string, data: any) =>
        apiPost(`/vehicles/${tenantId}`, data),
    updateVehicle: (tenantId: string, vehicleId: string, data: any) =>
        apiPut(`/vehicles/${tenantId}/${vehicleId}`, data),
    markVehicleSold: (tenantId: string, vehicleId: string, data: { soldPriceCents: number; buyerContactId?: string }) =>
        apiPut(`/vehicles/${tenantId}/${vehicleId}/sold`, data),
    listVehicleTestDrives: (tenantId: string, params?: { vehicleId?: string; status?: string; date?: string }) => {
        const qs = new URLSearchParams();
        Object.entries(params || {}).forEach(([k, v]) => { if (v !== undefined && v !== '') qs.set(k, String(v)); });
        const q = qs.toString();
        return apiGet(`/vehicles/${tenantId}/test-drives/list${q ? `?${q}` : ''}`);
    },
    scheduleVehicleTestDrive: (tenantId: string, data: { vehicleId: string; contactId: string; serviceId: string; staffId: string; requestKey: string; conversationId?: string; contactName: string; contactPhone?: string; contactEmail?: string; scheduledDate: string; scheduledTime: string; notes?: string }) =>
        apiPost(`/vehicles/${tenantId}/test-drives`, data),

    // ─── Vehicle rentals & pet boarding ───
    listResourceRentals: (tenantId: string, params?: {
        type?: ResourceRentalType;
        status?: ResourceRentalStatus;
        resourceId?: string;
        from?: string;
        to?: string;
        limit?: number;
    }) => {
        const qs = new URLSearchParams();
        Object.entries(params || {}).forEach(([key, value]) => {
            if (value !== undefined && value !== "") qs.set(key, String(value));
        });
        const query = qs.toString();
        return apiGet<ResourceRental[]>(`/resource-rentals/${tenantId}${query ? `?${query}` : ""}`);
    },
    createResourceRental: (tenantId: string, data: CreateResourceRentalInput) =>
        apiPost<ResourceRental>(`/resource-rentals/${tenantId}`, data),
    getResourceRental: (tenantId: string, rentalId: string) =>
        apiGet<ResourceRental>(`/resource-rentals/${tenantId}/${rentalId}`),
    transitionResourceRental: (
        tenantId: string,
        rentalId: string,
        status: ResourceRentalStatus,
    ) => apiPut<ResourceRental>(`/resource-rentals/${tenantId}/${rentalId}/status`, { status }),
    // Separado del estado a proposito: registrar el kilometraje de entrada no
    // es cerrar el alquiler, y cerrarlo tiene reglas de quien puede hacerlo.
    updateResourceRentalDetails: (
        tenantId: string,
        rentalId: string,
        details: Record<string, unknown>,
    ) => apiPut<ResourceRental>(`/resource-rentals/${tenantId}/${rentalId}/details`, details),
    reviewResourceRentalEligibility: (tenantId: string, rentalId: string, data: {
        dimension: RentalEligibilityDimension;
        status: RentalEligibilityStatus;
        evidenceRef?: string;
        reason?: string;
        expectedVersion: number;
    }) => apiPut<ResourceRental>(`/resource-rentals/${tenantId}/${rentalId}/eligibility`, data),
    approveResourceRental: (tenantId: string, rentalId: string, expectedVersion: number) =>
        apiPut<ResourceRental>(`/resource-rentals/${tenantId}/${rentalId}/approve`, { expectedVersion }),
    rejectResourceRental: (tenantId: string, rentalId: string, data: { expectedVersion: number; reason: string }) =>
        apiPut<ResourceRental>(`/resource-rentals/${tenantId}/${rentalId}/reject`, data),
    recordResourceRentalInspection: (tenantId: string, rentalId: string, data: {
        inspectionType: "pickup" | "return";
        odometer: number;
        fuelPercent?: number;
        conditionNotes: string;
        mediaIds?: string[];
        handoffMethod: "otp" | "signature" | "manual";
        handoffEvidenceRef: string;
        expectedVersion: number;
    }) => apiPost<{ rental: ResourceRental; inspection: ResourceRentalInspection }>(
        `/resource-rentals/${tenantId}/${rentalId}/inspections`, data,
    ),
    reportResourceRentalDamage: (tenantId: string, rentalId: string, data: {
        inspectionId?: string;
        description: string;
        amountCents?: number;
        currency?: string;
        mediaIds?: string[];
    }) => apiPost<ResourceRentalDamage>(`/resource-rentals/${tenantId}/${rentalId}/damages`, data),

    // ─── Automotive workshop repair orders ───
    listRepairOrders: (tenantId: string, params?: {
        status?: RepairOrderStatus;
        search?: string;
        limit?: number;
        offset?: number;
    }) => {
        const qs = new URLSearchParams();
        Object.entries(params || {}).forEach(([key, value]) => {
            if (value !== undefined && value !== "") qs.set(key, String(value));
        });
        const query = qs.toString();
        return apiGet<{ items: RepairOrder[]; total: number }>(
            `/repair-orders/${tenantId}${query ? `?${query}` : ""}`,
        );
    },
    getRepairOrderSummary: (tenantId: string) =>
        apiGet<RepairOrderSummary>(`/repair-orders/${tenantId}/summary`),
    getRepairOrder: (tenantId: string, repairOrderId: string) =>
        apiGet<RepairOrder>(`/repair-orders/${tenantId}/${repairOrderId}`),
    createRepairOrder: (tenantId: string, data: CreateRepairOrderInput) =>
        apiPost<RepairOrder>(`/repair-orders/${tenantId}`, data),
    updateRepairEstimate: (tenantId: string, repairOrderId: string, data: {
        expectedVersion: number;
        lineItems?: RepairLineItem[];
        amountCents?: number;
        currency?: string;
        notes?: string;
    }) => apiPut<RepairOrder>(`/repair-orders/${tenantId}/${repairOrderId}/estimate`, data),
    updateRepairDetails: (tenantId: string, repairOrderId: string, data: {
        expectedVersion: number;
        diagnosisSummary?: string;
        finalAmountCents?: number;
        mileageKm?: number;
        promisedAt?: string;
        assignedTechnicianId?: string;
    }) => apiPut<RepairOrder>(`/repair-orders/${tenantId}/${repairOrderId}/details`, data),
    recordRepairEstimateDecision: (tenantId: string, repairOrderId: string, data: {
        accepted: boolean;
        evidence: string;
        expectedVersion: number;
    }) => apiPut<RepairOrder>(`/repair-orders/${tenantId}/${repairOrderId}/estimate-decision`, data),
    transitionRepairOrder: (tenantId: string, repairOrderId: string, data: {
        status: RepairOrderStatus;
        expectedVersion: number;
        reason?: string;
    }) => apiPut<RepairOrder>(`/repair-orders/${tenantId}/${repairOrderId}/status`, data),

    // ─── Financials (super_admin) ───
    getFinancialsOverview: () => apiGet("/financials/overview"),
    getMrrTrend: (months = 12) => apiGet(`/financials/mrr-trend?months=${months}`),
    getRevenueTrend: (months = 12) => apiGet(`/financials/revenue?months=${months}`),
    getChurnTrend: (months = 12) => apiGet(`/financials/churn-trend?months=${months}`),
    getCostsTrend: (months = 12) => apiGet(`/financials/costs?months=${months}`),
    getTenantProfitability: (month?: string) => apiGet(`/financials/tenant-profitability${month ? `?month=${month}` : ''}`),
    getTrialMetrics: () => apiGet("/financials/trial-metrics"),
    getInfraCosts: (year: number) => apiGet(`/financials/infra-costs?year=${year}`),
    saveInfraCost: (data: any) => apiPost("/financials/infra-costs", data),
    saveExchangeRate: (data: any) => apiPost("/financials/exchange-rates", data),
    generateSnapshot: (month: string) => apiPost("/financials/snapshot/generate", { month }),

    // ─── Vertical Analytics (super_admin) ───
    getVerticalOverview: (refresh = false) =>
        apiGet(`/vertical-analytics/overview${refresh ? '?refresh=true' : ''}`),
    getVerticalIndustry: (industry: string, refresh = false) =>
        apiGet(`/vertical-analytics/industry/${encodeURIComponent(industry)}${refresh ? '?refresh=true' : ''}`),
    getVerticalTenant: (tenantId: string, refresh = false) =>
        apiGet(`/vertical-analytics/tenant/${encodeURIComponent(tenantId)}${refresh ? '?refresh=true' : ''}`),

    // ─── Outbound Webhooks ───
    listWebhooks: (tenantId: string) =>
        apiGet(`/webhooks/${tenantId}`),
    createWebhook: (tenantId: string, data: { url: string; events: string[]; description?: string }) =>
        apiPost(`/webhooks/${tenantId}`, data),
    updateWebhook: (tenantId: string, endpointId: string, data: { url?: string; events?: string[]; description?: string; is_active?: boolean }) =>
        apiPut(`/webhooks/${tenantId}/${endpointId}`, data),
    deleteWebhook: (tenantId: string, endpointId: string) =>
        apiDelete(`/webhooks/${tenantId}/${endpointId}`),
    regenerateWebhookSecret: (tenantId: string, endpointId: string) =>
        apiPost(`/webhooks/${tenantId}/${endpointId}/regenerate-secret`, {}),
    getWebhookDeliveries: (tenantId: string, endpointId: string, limit = 50) =>
        apiGet(`/webhooks/${tenantId}/${endpointId}/deliveries?limit=${limit}`),
    testWebhook: (tenantId: string, endpointId: string) =>
        apiPost(`/webhooks/${tenantId}/${endpointId}/test`, {}),
    getWebhookEvents: () =>
        apiGet(`/webhooks/events`),

    // ─── Widget Triggers ───
    listWidgetTriggers: (widgetConfigId: string, tenantId?: string) =>
        apiGet(`/widget/triggers/${widgetConfigId}${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`),
    createWidgetTrigger: (widgetConfigId: string, data: any, tenantId?: string) =>
        apiPost(`/widget/triggers/${widgetConfigId}${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`, data),
    updateWidgetTrigger: (triggerId: string, data: any, tenantId?: string) =>
        apiPut(`/widget/triggers/${triggerId}${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`, data),
    deleteWidgetTrigger: (triggerId: string, tenantId?: string) =>
        apiDelete(`/widget/triggers/${triggerId}${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`),

    // ─── System Updates (Changelog / Novedades) ───
    listPlatformCommunications: (page = 1) => apiGet<CommunicationPage<PlatformCommunication>>(`/platform-communications?page=${page}&pageSize=20`),
    getPlatformCommunicationTenants: (search = "", page = 1) => apiGet<CommunicationPage<{ id: string; name: string }>>(`/platform-communications/tenants?search=${encodeURIComponent(search)}&page=${page}&pageSize=50`),
    createPlatformCommunication: (data: CommunicationDraft) => apiPost<PlatformCommunication>("/platform-communications", data),
    getPlatformCommunication: (id: string) => apiGet<PlatformCommunication>(`/platform-communications/${encodeURIComponent(id)}`),
    updatePlatformCommunication: (id: string, data: CommunicationDraft & { expectedRevision: number }) => apiPatch<PlatformCommunication>(`/platform-communications/${encodeURIComponent(id)}`, data),
    deletePlatformCommunication: (id: string, expectedRevision: number) => apiDelete(`/platform-communications/${encodeURIComponent(id)}?expectedRevision=${expectedRevision}`),
    previewPlatformCommunication: (id: string, expectedRevision: number) => apiPost<PlatformCommunication>(`/platform-communications/${encodeURIComponent(id)}/preview`, { expectedRevision }),
    getPlatformCommunicationRecipients: (id: string, page = 1) => apiGet<CommunicationPage<CommunicationRecipient>>(`/platform-communications/${encodeURIComponent(id)}/recipients?page=${page}&pageSize=25`),
    testPlatformCommunication: (id: string, language: CommunicationLanguage) => apiPost<{ status: "accepted" }>(`/platform-communications/${encodeURIComponent(id)}/test`, { language }),
    sendPlatformCommunication: (id: string, expectedRevision: number, previewVersion: string) => apiPost<PlatformCommunication>(`/platform-communications/${encodeURIComponent(id)}/send`, { expectedRevision, previewVersion }),
    retryPlatformCommunication: (id: string, expectedRevision: number) => apiPost<PlatformCommunication>(`/platform-communications/${encodeURIComponent(id)}/retry`, { expectedRevision }),

    getSystemUpdates: () => apiGet("/system-updates"),
    getAdminSystemUpdates: () => apiGet("/system-updates/admin"),
    createSystemUpdate: (data: any) => apiPost("/system-updates", data),
    updateSystemUpdate: (id: string, data: any) => apiPut(`/system-updates/${id}`, data),
    deleteSystemUpdate: (id: string) => apiDelete(`/system-updates/${id}`),
    uploadSystemUpdateImage: async (file: File) => {
        const formData = new FormData();
        formData.append("file", file);
        const token = typeof window !== "undefined" ? localStorage.getItem("accessToken") : null;
        const res = await fetch(`${BASE_URL}/system-updates/upload-image`, {
            method: "POST",
            headers: token ? { Authorization: `Bearer ${token}` } : {},
            body: formData,
        });
        return res.json();
    },
};


// ============================================
// HTTP method helpers
// ============================================

// `errorCode` transporta el código estable que lanza el backend
// (`{ error: 'email_taken', message }`), para que la UI traduzca en vez de mostrar
// el mensaje crudo en inglés. `error` sigue siendo el texto, como respaldo.
//
// `fields` transporta el detalle por campo de `validation_failed` y de
// `agent_invalid`. Sin él la pantalla tiene que adivinar cuál de los campos
// rechazó el servidor, que es justo lo que hacía que alguien llenara cuatro
// pasos y recibiera un error sin saber dónde estaba el problema.
export interface BillingRefundResult {
    providerPaymentId: string;
    partialAmountCents: number | null;
    operationId?: string;
    status?: "succeeded" | "pending" | "failed" | "needs_review";
    errorCode?: string;
}

export interface ApiFieldError { path: string; constraint?: string; message?: string }
export interface ApiEnvelope<T> {
    httpStatus?: number;
    success: boolean;
    data?: T;
    error?: string;
    /** Paging facts a bounded list read reports (see the appointments list endpoint). */
    meta?: { limit?: number; truncated?: boolean };
    errorCode?: string;
    fields?: ApiFieldError[];
}

function readFieldErrors(json: any): ApiFieldError[] | undefined {
    // `business-facts` (R3) answers a rejected value with `issues`: [{path, code, message}], the same field list.
    const raw = json?.fields ?? json?.issues;
    if (!Array.isArray(raw)) return undefined;
    const fields = raw
        // `agent_invalid` sends its fields as plain paths ("behavior.rules");
        // `validation_failed` sends objects. Both are field lists.
        .map((entry: any) => (typeof entry === "string" ? { path: entry } : entry))
        .filter((entry: any) => entry && typeof entry === "object" && typeof entry.path === "string")
        .slice(0, 50)
        .map((entry: any) => ({
            path: String(entry.path).slice(0, 120),
            ...(typeof entry.constraint === "string" ? { constraint: entry.constraint.slice(0, 80) } : {}),
            ...(typeof entry.message === "string" ? { message: entry.message.slice(0, 300) } : {}),
        }));
    return fields.length ? fields : undefined;
}
async function apiGet<T = any>(endpoint: string): Promise<ApiEnvelope<T>> {
    try {
        const res = await authFetch(endpoint);
        const json = await res.json();
        if (!res.ok) return { success: false, httpStatus: res.status, error: json.message || `Error ${res.status}`, errorCode: json.error, fields: readFieldErrors(json) };
        return json;
    } catch (err) {
        return { success: false, error: "Error de conexión" };
    }
}

// `httpStatus` viaja igual que en `apiGet`: hay refusals donde el código no
// alcanza y el estado sí — un 409 significa que otra persona llegó primero, y
// eso no se puede presentar como un formulario mal llenado.
async function apiPost<T = any>(endpoint: string, body: any): Promise<ApiEnvelope<T>> {
    try {
        const res = await authFetch(endpoint, {
            method: "POST",
            body: JSON.stringify(body),
        });
        const json = await res.json();
        if (!res.ok) return { success: false, httpStatus: res.status, error: json.message || `Error ${res.status}`, errorCode: json.error, fields: readFieldErrors(json) };
        return json;
    } catch (err) {
        return { success: false, error: "Error de conexión" };
    }
}

async function apiPut<T = any>(endpoint: string, body: any): Promise<ApiEnvelope<T>> {
    try {
        const res = await authFetch(endpoint, {
            method: "PUT",
            body: JSON.stringify(body),
        });
        const json = await res.json();
        if (!res.ok) return { success: false, httpStatus: res.status, error: json.message || `Error ${res.status}`, errorCode: json.error, fields: readFieldErrors(json) };
        return json;
    } catch (err) {
        return { success: false, error: "Error de conexión" };
    }
}

async function apiPatch<T = any>(endpoint: string, body: any): Promise<ApiEnvelope<T>> {
    try {
        const res = await authFetch(endpoint, {
            method: "PATCH",
            body: JSON.stringify(body),
        });
        const json = await res.json();
        if (!res.ok) return { success: false, error: json.message || `Error ${res.status}`, errorCode: json.error, fields: readFieldErrors(json) };
        return json;
    } catch (err) {
        return { success: false, error: "Error de conexión" };
    }
}

async function apiGetBlob(endpoint: string): Promise<Blob | null> {
    try {
        const res = await authFetch(endpoint);
        if (!res.ok) return null;
        return await res.blob();
    } catch {
        return null;
    }
}

// A diferencia de los otros cuatro, este descartaba `json.error`. Los guards de
// purga rechazan con `{ error: 'tenant_purge_...' }` y SIN `message`, así que el
// panel mostraba "Error 409" y el motivo real solo existía en los logs del API.
async function apiDelete<T = any>(endpoint: string): Promise<ApiEnvelope<T>> {
    try {
        const res = await authFetch(endpoint, { method: "DELETE" });
        if (res.status === 204) return { success: true };
        const json = await res.json();
        if (!res.ok) {
            const code = typeof json.error === "string" ? json.error : undefined;
            return { success: false, error: json.message || code || `Error ${res.status}`, errorCode: code, fields: readFieldErrors(json) };
        }
        return json;
    } catch (err) {
        return { success: false, error: "Error de conexión" };
    }
}
