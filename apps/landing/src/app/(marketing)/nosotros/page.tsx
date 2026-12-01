"use client";

import Link from "@/components/LocalizedLink";
import { useTranslations } from "next-intl";
import { COMPANY_LEGAL_NAME, CONTACT_EMAIL, FOUNDER_NAME } from "../../../lib/constants";
import { routes } from "../../../lib/routes";

export default function AboutPage() {
  const t = useTranslations("aboutPage");
  const facts = [
    { label: t("facts.legalName"), value: COMPANY_LEGAL_NAME },
    { label: t("facts.registered"), value: t("facts.registeredValue") },
    { label: t("facts.operations"), value: t("facts.operationsValue") },
    { label: t("facts.colombia"), value: t("facts.colombiaValue") },
  ];
  return <div className="reference-page">
    <section className="px-6 text-center"><div className="mx-auto">
      <p className="text-xs font-semibold uppercase tracking-[.15em] text-accent">{t("eyebrow")}</p>
      <h1 data-testid="about-page-title" className="mt-5 text-4xl sm:text-5xl font-semibold">{t("title")}</h1>
      <p className="mt-5 text-lg leading-relaxed text-text-secondary max-w-2xl mx-auto">{t("subtitle")}</p>
    </div></section>
    <section className="px-6"><div className="max-w-[1200px] mx-auto">
      <div className="grid gap-6 lg:grid-cols-2">
        <article className="rounded-2xl border border-border bg-white p-7 sm:p-9">
          <h2 className="text-2xl font-semibold">{t("companyTitle")}</h2>
          <p className="mt-3 text-text-secondary leading-relaxed">{t("companyBody", { company: COMPANY_LEGAL_NAME })}</p>
          <dl className="mt-7 grid gap-4 text-sm">
            {facts.map(fact => <div key={fact.label} className="flex flex-col gap-1 border-t border-border pt-4 sm:flex-row sm:justify-between sm:gap-6">
              <dt className="font-semibold">{fact.label}</dt>
              <dd className="text-text-secondary sm:text-right">{fact.value}</dd>
            </div>)}
            <div className="flex flex-col gap-1 border-t border-border pt-4 sm:flex-row sm:justify-between sm:gap-6">
              <dt className="font-semibold">{t("facts.contact")}</dt>
              <dd className="sm:text-right"><a href={`mailto:${CONTACT_EMAIL}`} className="text-accent font-semibold break-all">{CONTACT_EMAIL}</a></dd>
            </div>
          </dl>
        </article>
        <div className="grid gap-6">
          <article className="rounded-2xl border border-accent/20 bg-accent/5 p-7 sm:p-9">
            <h2 className="text-2xl font-semibold">{t("founderTitle")}</h2>
            <p className="mt-5 text-lg font-semibold">{FOUNDER_NAME}</p>
            <p className="text-sm text-text-muted">{t("founderRole", { company: COMPANY_LEGAL_NAME })}</p>
            <p className="mt-3 text-text-secondary leading-relaxed">{t("founderBody", { name: FOUNDER_NAME })}</p>
          </article>
          <article className="rounded-2xl border border-border bg-white p-7 sm:p-9">
            <h2 className="text-xl font-semibold">{t("productTitle")}</h2>
            <p className="mt-3 text-text-secondary leading-relaxed">{t("productBody")}</p>
            <p className="mt-3 text-text-secondary leading-relaxed">{t("marketBody")}</p>
            <div className="mt-5 flex flex-wrap gap-x-6 gap-y-2">
              <Link href={routes.product} className="inline-flex text-accent font-semibold">{t("productCta")} →</Link>
              <Link href={routes.support} className="inline-flex text-accent font-semibold">{t("supportCta")} →</Link>
            </div>
          </article>
        </div>
      </div>
    </div></section>
  </div>;
}
