/**
 * ═══ ONE GRAPH API VERSION FOR THE WHOLE PLATFORM ═══
 *
 * Every call to Meta's Graph API (graph.facebook.com and graph.instagram.com)
 * and the Facebook JS SDK that opens Embedded Signup name a version. They used
 * to name three: the dashboard opened Embedded Signup on v25.0, the WhatsApp
 * adapter sent on v25.0, and the WhatsApp service, templates, token checks,
 * media downloads and offboarding called v21.0 — a version Meta retires two
 * years after release. One flow then crossed two API versions with different
 * field sets and error shapes, and nobody had chosen that.
 *
 * `META_GRAPH_API_VERSION` is the platform's choice. Servers may override it
 * with the env var `META_GRAPH_VERSION` (read through
 * `resolveMetaGraphApiVersion`), which is how a version upgrade is tried
 * without a release; a value that is not shaped like `vNN.N` is ignored rather
 * than sent to Meta. The dashboard bundle uses the constant as is.
 *
 * Moving to a newer version: change the constant, read Meta's changelog for
 * every endpoint the platform calls, and run the Meta-facing specs.
 */
export const META_GRAPH_API_VERSION = 'v25.0';

const VERSION_SHAPE = /^v\d{1,3}\.\d$/;

/** The version to call: a well-formed override, or the platform constant. */
export function resolveMetaGraphApiVersion(override?: string | null): string {
    const candidate = typeof override === 'string' ? override.trim() : '';
    return VERSION_SHAPE.test(candidate) ? candidate : META_GRAPH_API_VERSION;
}

/** `https://graph.facebook.com/<version>` for the resolved version. */
export function metaGraphBaseUrl(override?: string | null): string {
    return `https://graph.facebook.com/${resolveMetaGraphApiVersion(override)}`;
}

/** `https://graph.instagram.com/<version>` for the resolved version. */
export function instagramGraphBaseUrl(override?: string | null): string {
    return `https://graph.instagram.com/${resolveMetaGraphApiVersion(override)}`;
}
