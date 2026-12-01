export const SITE_URL = "https://parallly-chat.cloud";
export const DASHBOARD_SIGNUP_URL = "https://admin.parallly-chat.cloud/signup";
// Route every marketing CTA through a same-origin bridge. The bridge can read
// the full landing referrer (including UTMs) before the cross-origin hop strips
// it, then forwards only an allowlisted attribution payload to the dashboard.
export const SIGNUP_URL = `${SITE_URL}/signup`;
export const LOGIN_URL = "https://admin.parallly-chat.cloud/login";
export const CONTACT_EMAIL = "it.executive@parallext.com";
// Shown on /nosotros. The legal entity and the person behind the product are
// facts a reviewer or a customer checks, so they live in one place.
export const COMPANY_LEGAL_NAME = "Parallext LLC";
export const FOUNDER_NAME = "Nir Levin";
export const ANDROID_PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=cloud.parallly.mobile";
// "Talk to our AI now" — Parallly's own WhatsApp agent (dogfooding). Pre-filled greeting.
export const WHATSAPP_URL = `https://wa.me/573134328491?text=${encodeURIComponent(
  "Hola, quiero ver cómo funciona la IA de Parallly",
)}`;

export function planSignupUrl(plan: string, country: string, cycle: "monthly" | "annual"): string {
  const url = new URL(SIGNUP_URL);
  url.searchParams.set("plan", plan);
  url.searchParams.set("country", country);
  url.searchParams.set("cycle", cycle);
  return url.toString();
}

export function planContactUrl(planName: string, country: string, cycle: "monthly" | "annual"): string {
  const subject = `Parallly — ${planName} (${country}, ${cycle})`;
  return `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}`;
}
