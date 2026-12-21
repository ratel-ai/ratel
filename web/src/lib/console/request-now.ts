import { cache } from "react";

/**
 * The request's "now", read once per request (React `cache`): a page whose header and body are
 * separate Suspense boundaries (a Traces tab's time window and its list) reads the same instant
 * in both, so the window the header shows is the one the body lists.
 */
export const requestNow = cache(() => new Date());
