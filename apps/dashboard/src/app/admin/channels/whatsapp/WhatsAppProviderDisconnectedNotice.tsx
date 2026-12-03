"use client";

import { useFormatter, useTranslations } from "next-intl";
import { Unplug } from "lucide-react";
import { providerDisconnectExplanation, type ProviderDisconnectedNumber } from "./provider-disconnects";

/**
 * "Meta disconnected this number" on Canales → WhatsApp — one entry per number
 * Meta cut on its side, with why (when Meta said) and how to reconnect.
 */
export default function WhatsAppProviderDisconnectedNotice({
    numbers,
    className,
}: {
    numbers: readonly ProviderDisconnectedNumber[];
    className?: string;
}) {
    const t = useTranslations("channels.whatsapp.providerDisconnected");
    const format = useFormatter();
    if (numbers.length === 0) return null;

    return (
        <div role="alert" className={`rounded-xl border border-red-300 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 p-4 ${className ?? ""}`}>
            <div className="flex items-start gap-2.5">
                <Unplug size={18} className="mt-0.5 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-red-900 dark:text-red-200">{t("title")}</p>
                    <ul className="mt-2 space-y-3">
                        {numbers.map((entry) => (
                            <li key={entry.accountId} className="text-[12px] leading-relaxed text-red-800 dark:text-red-300">
                                <p className="m-0 font-semibold">
                                    {entry.at
                                        ? t("numberOn", { number: entry.label, date: format.dateTime(new Date(entry.at), { dateStyle: "long" }) })
                                        : entry.label}
                                </p>
                                <p className="m-0 mt-0.5">{t(`reasons.${providerDisconnectExplanation(entry)}`)}</p>
                            </li>
                        ))}
                    </ul>
                    <p className="mt-3 text-xs font-semibold text-red-900 dark:text-red-200">{t("action")}</p>
                </div>
            </div>
        </div>
    );
}
