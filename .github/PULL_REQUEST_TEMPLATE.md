## Summary

<!-- Describe what this PR changes and why. -->

## Architectural & Hygiene Checklist

- [ ] **Three-Zero Rule preserved**: Zero-ACP, Zero-GMS/Firebase, Zero `node-gyp`.
- [ ] **Security & privacy**: `allowedRoot` confinement preserved; zero personal domains, IPs, tokens, or home paths introduced.
- [ ] **Frontend lifecycle & caching** (if `apps/web/` changed): `useAndroidBack` & polling gated by `visible`; `CACHE_NAME` incremented in `apps/web/public/sw.js`.
- [ ] **Verification passed locally**:
  - `pnpm lint`
  - `pnpm format:check`
  - `pnpm typecheck`
  - `VITEST_MAX_THREADS=2 pnpm test`
  - `pnpm build`
