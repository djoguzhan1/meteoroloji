/**
 * ATMOS v5.0 — Canonical Barrel Re-Export for Province-Namespaced Cache
 * File: lib/provinces/namespaced-cache.ts
 *
 * Ensures 100% module & singleton identity whether imported via
 * `@/lib/provinces/namespaced-cache` or `@/lib/provinces/isolation/namespaced-cache`.
 */

export * from "./isolation/namespaced-cache";
