"use client";

import { useTranslations } from "next-intl";
import { useState, useEffect, useCallback, useRef } from "react";
import { api } from "@/lib/api";
import { useTenant } from "@/contexts/TenantContext";
import { cn } from "@/lib/utils";
import {
    MessageCircle,
    Shield,
    CheckCircle,
    AlertCircle,
    Copy,
    Link as LinkIcon,
    User,
    LogOut,
    Loader2,
    HelpCircle,
} from "lucide-react";
import { DisconnectChannelModal } from "@/components/ui/disconnect-channel-modal";
import { HelpPanel } from "@/components/ui/help-panel";
import { LoadFailureNotice } from "@/components/ui/load-failure";
import { META_CONNECT_ERROR, META_GRAPH_API_VERSION } from "@parallext/shared";
import { ConnectFailureCard } from "../_components/ConnectFailureCard";
import { ConnectTriage } from "../_components/ConnectTriage";
import {
    connectFailureForCode,
    mapConnectFailure,
    readConnectEvidence,
    type ChannelConnectFailure,
} from "../_components/connect-errors";

declare global {
    interface Window {
        FB: any;
        fbAsyncInit: () => void;
    }
}

const BRAND_COLOR = "#0084FF";
const META_APP_ID = process.env.NEXT_PUBLIC_META_APP_ID || "";
const MESSENGER_CONFIG_ID = process.env.NEXT_PUBLIC_MESSENGER_FB_LOGIN_CONFIG_ID || "1288798860026149";

/**
 * Page avatar. Prefers the STABLE Graph picture endpoint derived from the page id
 * (public, never expires, always the current picture) over the signed CDN URL Meta
 * returns at connect time — that one expires within hours/days and 404s → broken
 * thumbnail. Falls back to the channel icon if the image fails to load.
 */
function PageAvatar({ pageId, storedUrl, alt }: { pageId?: string; storedUrl?: string; alt: string }) {
    const [errored, setErrored] = useState(false);
    const src = pageId
        ? `https://graph.facebook.com/${pageId}/picture?type=square&width=96&height=96`
        : storedUrl;
    if (!src || errored) {
        return (
            <div className="w-12 h-12 rounded-full flex items-center justify-center shrink-0" style={{ background: BRAND_COLOR }}>
                <MessageCircle size={20} className="text-white" />
            </div>
        );
    }
    return (
        <img
            src={src}
            alt={alt}
            onError={() => setErrored(true)}
            referrerPolicy="no-referrer"
            className="w-12 h-12 rounded-full object-cover shrink-0"
        />
    );
}

export default function MessengerSetupPage() {
    const t = useTranslations("channels");
    const tc = useTranslations("common");
    const tHelp = useTranslations("help");
    const { activeTenantId } = useTenant();

    const [status, setStatus] = useState<any>(null);
    const [statusUnavailable, setStatusUnavailable] = useState(false);
    const [config, setConfig] = useState<{ webhookUrl?: string; verifyToken?: string } | null>(null);

    const [loading, setLoading] = useState(true);
    const [connecting, setConnecting] = useState(false);
    const [disconnecting, setDisconnecting] = useState(false);
    const [sdkLoaded, setSdkLoaded] = useState(false);
    const [copied, setCopied] = useState("");
    const [message, setMessage] = useState({ type: "", text: "" });
    // A failed connection is a card with ONE action, never a sentence Meta wrote.
    const [failure, setFailure] = useState<ChannelConnectFailure | null>(null);
    const [showDisconnectModal, setShowDisconnectModal] = useState(false);

    /**
     * Losing focus is the proof Facebook's window actually opened.
     *
     * `FB.login` reports a blocked pop-up and a closed pop-up identically — a
     * callback with no `authResponse` — and those are two different fixes:
     * "allow pop-ups" versus "finish the window". The same signal the WhatsApp
     * panel uses tells them apart, and it is the only one available.
     */
    const windowOpenedRef = useRef(false);
    useEffect(() => {
        const onBlur = () => { windowOpenedRef.current = true; };
        window.addEventListener("blur", onBlur);
        return () => window.removeEventListener("blur", onBlur);
    }, []);

    // Load Facebook SDK
    useEffect(() => {
        if (typeof window === "undefined") return;
        if (window.FB) {
            setSdkLoaded(true);
            return;
        }

        window.fbAsyncInit = function () {
            window.FB.init({
                appId: META_APP_ID,
                cookie: true,
                xfbml: false,
                version: META_GRAPH_API_VERSION,
            });
            setSdkLoaded(true);
        };

        const script = document.createElement("script");
        script.src = "https://connect.facebook.net/en_US/sdk.js";
        script.async = true;
        script.defer = true;
        document.body.appendChild(script);

        return () => {
            // Cleanup not needed — SDK persists across navigations
        };
    }, []);

    const loadData = useCallback(async () => {
        setLoading(true);
        try {
            const statusRes = await api.fetch("/channels/messenger/status");
            setStatus(statusRes);
            setStatusUnavailable(false);
        } catch (e) {
            // Unread is not disconnected: this used to show the red pill and the
            // "connect with Facebook" call to action to a tenant whose page was
            // already linked.
            console.error("Failed to load Messenger status", e);
            setStatus(null);
            setStatusUnavailable(true);
        }
        try {
            const configRes = await api.fetch("/channels/messenger/config");
            if (configRes?.webhookUrl || configRes?.data?.webhookUrl) {
                setConfig(configRes.data || configRes);
            }
        } catch (e) {
            console.error("Failed to load Messenger config", e);
        }
        setLoading(false);
    }, [activeTenantId]);

    useEffect(() => { loadData(); }, [loadData]);

    const handleOAuthConnect = () => {
        setMessage({ type: "", text: "" });
        if (!sdkLoaded || !window.FB) {
            setFailure(connectFailureForCode("messenger", "sdk_not_loaded"));
            return;
        }
        if (!MESSENGER_CONFIG_ID) {
            setFailure(connectFailureForCode("messenger", "config_missing"));
            return;
        }

        setConnecting(true);
        setFailure(null);
        windowOpenedRef.current = false;

        window.FB.login(
            (response: any) => {
                const accessToken = response.authResponse?.accessToken;
                if (accessToken) {
                    // Send the user access token directly (no code exchange needed)
                    api.messengerOAuthConnect(accessToken)
                        .then((result: any) => {
                            if (result.success) {
                                setMessage({ type: "success", text: t("messenger.connectSuccess") });
                                setFailure(null);
                                loadData();
                            } else {
                                // `result.error` is the service's prose on a
                                // non-2xx. It used to be printed as-is; the code
                                // beside it is what the card is built from.
                                console.error("[Messenger] Connect refused:", readConnectEvidence(result) ?? result);
                                setFailure(mapConnectFailure("messenger", result));
                            }
                        })
                        .catch((err: any) => {
                            console.error("[Messenger] Connect failed:", err);
                            setFailure(connectFailureForCode("messenger", META_CONNECT_ERROR.UNAVAILABLE));
                        })
                        .finally(() => setConnecting(false));
                } else {
                    // This branch used to clear the banner and stop: the button
                    // un-pressed itself and the screen said nothing at all.
                    setFailure(connectFailureForCode(
                        "messenger",
                        windowOpenedRef.current ? META_CONNECT_ERROR.WINDOW_CANCELLED : "popup_blocked",
                    ));
                    setConnecting(false);
                }
            },
            {
                // When config_id is set, Meta ignores the scope parameter.
                // All required permissions (pages_show_list, pages_messaging,
                // pages_manage_metadata, pages_read_engagement) MUST be configured
                // in the Facebook Login Configuration at Meta App Dashboard.
                config_id: MESSENGER_CONFIG_ID,
                response_type: "token",
                override_default_response_type: true,
                auth_type: "rerequest",
            }
        );
    };

    const handleDisconnect = async () => {
        setDisconnecting(true);
        setMessage({ type: "", text: "" });
        try {
            const res = await api.fetch("/channels/messenger/disconnect", { method: "DELETE" });
            setShowDisconnectModal(false);
            if (res?.providerOk === false) {
                setMessage({ type: "warning", text: res.message || t("messenger.disconnectPartial") });
            } else if (res?.providerExpired) {
                // Soft success: FB session was already expired, no harm done
                setMessage({ type: "info", text: res.message || t("messenger.disconnectSuccess") });
            } else {
                setMessage({ type: "success", text: t("messenger.disconnectSuccess") });
            }
            await loadData();
        } catch (err: any) {
            // The thrown text is ours to debug, not theirs to read.
            console.error("Failed to disconnect Messenger", err);
            setMessage({ type: "error", text: tc("connectionError") });
        } finally {
            setDisconnecting(false);
        }
    };

    const handleDisconnectPage = async (accountId: string) => {
        if (!accountId) return;
        if (!window.confirm(t("disconnectAccountConfirm"))) return;
        setMessage({ type: "", text: "" });
        try {
            const res = await api.disconnectChannelAccount("messenger", accountId);
            if (res?.success) {
                setMessage({ type: "success", text: t("messenger.disconnectSuccess") });
                await loadData();
            } else {
                console.error("Failed to disconnect Messenger page", (res as any)?.error);
                setMessage({ type: "error", text: tc("connectionError") });
            }
        } catch (err: any) {
            console.error("Failed to disconnect Messenger page", err);
            setMessage({ type: "error", text: tc("connectionError") });
        }
    };

    const copyToClipboard = (text: string, label: string) => {
        navigator.clipboard.writeText(text);
        setCopied(label);
        setTimeout(() => setCopied(""), 2000);
    };

    if (loading) {
        return (
            <div className="p-8 text-center text-[var(--text-secondary)]">
                {t("loading")}
            </div>
        );
    }

    const statusData = status?.data || status;
    const isConnected = statusData?.connected === true;
    const connectedPages = statusData?.accounts?.length > 0
        ? statusData.accounts
        : statusData?.account ? [statusData.account] : [];

    return (
        <div className="mx-auto max-w-[960px]">
            {/* Header */}
            <div className="flex justify-between items-center mb-8">
                <div>
                    <div className="flex items-center gap-2.5">
                        <div
                            className="w-10 h-10 rounded-[10px] flex items-center justify-center"
                            style={{ background: BRAND_COLOR }}
                        >
                            <MessageCircle size={20} className="text-white" />
                        </div>
                        <h1 className="text-[28px] font-semibold m-0 text-foreground">
                            {t("messengerTitle")}
                        </h1>
                    </div>
                    <p className="text-[var(--text-secondary)] mt-1">
                        {t("messengerDesc")}
                    </p>
                </div>
                <div
                    className={cn(
                        "flex items-center gap-2 px-4 py-2 rounded-full text-[13px] font-semibold border",
                        statusUnavailable
                            ? "bg-[rgba(255,170,0,0.12)] text-[var(--warning)] border-[rgba(255,170,0,0.25)]"
                            : isConnected
                                ? "bg-[rgba(0,214,143,0.1)] text-[var(--success)] border-[rgba(0,214,143,0.2)]"
                                : "bg-[rgba(255,71,87,0.1)] text-[var(--danger)] border-[rgba(255,71,87,0.2)]"
                    )}
                >
                    {statusUnavailable
                        ? <HelpCircle size={16} aria-hidden="true" />
                        : isConnected
                            ? <CheckCircle size={16} aria-hidden="true" />
                            : <AlertCircle size={16} aria-hidden="true" />}
                    {statusUnavailable ? t("statusUnknown") : isConnected ? t("connected") : t("disconnected")}
                </div>
            </div>

            <HelpPanel
                title={tHelp("channelsMessenger.title")}
                description={tHelp("channelsMessenger.description")}
                tips={tHelp.raw("channelsMessenger.tips") as string[]}
                mediaKey="channelsMessenger"
            />

            {/* Said once, above a page whose every section reads from the status
                request that failed. */}
            {statusUnavailable && (
                <LoadFailureNotice className="mb-6" onRetry={() => { void loadData(); }} />
            )}

            {/* Alert Message */}
            {message.text && (
                <div
                    className={cn(
                        "p-4 rounded-xl mb-6 text-sm border",
                        message.type === "error"
                            ? "bg-[rgba(255,71,87,0.1)] text-[var(--danger)] border-[rgba(255,71,87,0.2)]"
                            : message.type === "warning"
                            ? "bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-900"
                            : "bg-[rgba(0,214,143,0.1)] text-[var(--success)] border-[rgba(0,214,143,0.2)]"
                    )}
                >
                    {message.text}
                </div>
            )}

            {/* A failed connection: what happened, and the one thing to do. */}
            {failure && (
                <ConnectFailureCard
                    namespace="channels.messenger.errors"
                    failure={failure}
                    onRetry={handleOAuthConnect}
                />
            )}

            {!isConnected ? (
                /* ── Not Connected: OAuth Button ── */
                <div className="rounded-xl border border-border bg-[var(--bg-secondary)] overflow-hidden mb-6">
                    <div className="px-6 py-5 border-b border-border flex items-center gap-2.5">
                        <LinkIcon size={18} style={{ color: BRAND_COLOR }} />
                        <h2 className="text-base font-semibold m-0 text-foreground">
                            {t("messenger.connectTitle")}
                        </h2>
                    </div>
                    <div className="p-6">
                        <p className="text-sm text-[var(--text-secondary)] mb-5">
                            {t("messenger.connectDesc")}
                        </p>
                        {/* Asked BEFORE Meta's window, because Meta's refusal
                            arrives after the minutes are already spent. It is a
                            hint, not a gate: the button below never changes. */}
                        <ConnectTriage namespace="channels.messenger.triage" name="messenger-triage" />
                        <button
                            onClick={handleOAuthConnect}
                            disabled={connecting || !sdkLoaded}
                            className={cn(
                                "flex items-center justify-center gap-2 w-full py-3 rounded-[10px] border-none text-white font-semibold text-sm cursor-pointer transition-opacity",
                                (connecting || !sdkLoaded) && "opacity-70 cursor-not-allowed"
                            )}
                            style={{ background: BRAND_COLOR }}
                        >
                            {connecting ? (
                                <>
                                    <Loader2 size={16} className="animate-spin" />
                                    {t("messenger.oauthConnecting")}
                                </>
                            ) : (
                                <>
                                    <MessageCircle size={16} />
                                    {t("messenger.connectWithFacebook")}
                                </>
                            )}
                        </button>
                        {!sdkLoaded && (
                            <p className="text-xs text-[var(--text-secondary)] mt-2 text-center">
                                {t("messenger.loadingSdk")}
                            </p>
                        )}
                    </div>
                </div>
            ) : (
                /* ── Connected State ── */
                <>
                    {/* Connected Pages */}
                    <div className="rounded-xl border border-border bg-[var(--bg-secondary)] overflow-hidden mb-6">
                        <div className="px-6 py-5 border-b border-border flex items-center gap-2.5">
                            <User size={18} style={{ color: BRAND_COLOR }} />
                            <h2 className="text-base font-semibold m-0 text-foreground">
                                {t("messenger.connectedPage")}
                            </h2>
                            <span className="text-xs text-[var(--text-secondary)] ml-auto">
                                {t("messenger.pagesConnected", { count: connectedPages.length })}
                            </span>
                        </div>
                        <div className="p-6">
                            <div className="flex flex-col gap-4">
                                {connectedPages.map((page: any, idx: number) => (
                                    <div key={page.accountId || page.page_id || page.account_id || idx} className="flex items-center gap-4 p-4 rounded-xl bg-[var(--bg-tertiary)] border border-border">
                                        <PageAvatar
                                            pageId={page.accountId || page.page_id || page.account_id}
                                            storedUrl={page.metadata?.picture || page.profile_picture_url}
                                            alt={page.displayName || page.display_name || t("messengerPage")}
                                        />
                                        <div className="flex-1 min-w-0">
                                            <p className="text-sm font-semibold text-foreground truncate">
                                                {page.displayName || page.display_name || "\u2014"}
                                            </p>
                                            <p className="text-xs font-mono text-[var(--text-secondary)] mt-0.5">
                                                ID: {page.accountId || page.page_id || page.account_id || "\u2014"}
                                            </p>
                                        </div>
                                        <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[rgba(0,214,143,0.1)] text-[var(--success)] border border-[rgba(0,214,143,0.2)]">
                                            <CheckCircle size={12} />
                                            {t("connected")}
                                        </div>
                                        {connectedPages.length > 1 && (
                                            <button
                                                type="button"
                                                onClick={() => handleDisconnectPage(page.accountId || page.page_id || page.account_id)}
                                                className="text-[11px] font-semibold text-[var(--danger)] hover:underline px-2 py-1 cursor-pointer"
                                            >
                                                {t("disconnectAccount")}
                                            </button>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>

                    {/* Disconnect */}
                    <div className="rounded-xl border border-border bg-[var(--bg-secondary)] overflow-hidden mb-6">
                        <div className="p-6 flex items-center justify-between">
                            <div>
                                <h3 className="text-sm font-semibold text-foreground mb-1">
                                    {t("messenger.disconnectTitle")}
                                </h3>
                                <p className="text-xs text-[var(--text-secondary)]">
                                    {t("messenger.disconnectDesc")}
                                </p>
                            </div>
                            <button
                                onClick={() => setShowDisconnectModal(true)}
                                disabled={disconnecting}
                                className={cn(
                                    "flex items-center gap-2 px-4 py-2 rounded-[10px] border border-[rgba(255,71,87,0.3)] text-[var(--danger)] bg-transparent text-[13px] font-semibold cursor-pointer transition-opacity",
                                    disconnecting && "opacity-70 cursor-not-allowed"
                                )}
                            >
                                {disconnecting ? (
                                    <Loader2 size={14} className="animate-spin" />
                                ) : (
                                    <LogOut size={14} />
                                )}
                                {t("messenger.disconnect")}
                            </button>
                        </div>
                    </div>
                </>
            )}

            <DisconnectChannelModal
                open={showDisconnectModal}
                onClose={() => setShowDisconnectModal(false)}
                onConfirm={handleDisconnect}
                channelName="Messenger"
                description={t("messenger.disconnectDesc")}
                loading={disconnecting}
            />
        </div>
    );
}
