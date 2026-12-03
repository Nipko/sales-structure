import { instagramGraphBaseUrl, metaGraphBaseUrl, resolveMetaGraphApiVersion } from '@parallext/shared';

/**
 * The Graph API version and base URLs every Meta call of the API uses.
 *
 * One platform choice (`META_GRAPH_API_VERSION` in `@parallext/shared`),
 * overridable on a server with `META_GRAPH_VERSION`. Read at call time so a
 * test or an env change is honoured without a module reload.
 */
export function metaGraphVersion(): string {
    return resolveMetaGraphApiVersion(process.env.META_GRAPH_VERSION);
}

/** `https://graph.facebook.com/<version>` */
export function metaGraphUrl(): string {
    return metaGraphBaseUrl(process.env.META_GRAPH_VERSION);
}

/** `https://graph.instagram.com/<version>` */
export function instagramGraphUrl(): string {
    return instagramGraphBaseUrl(process.env.META_GRAPH_VERSION);
}
