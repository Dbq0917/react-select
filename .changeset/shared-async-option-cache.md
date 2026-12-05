---
'react-select': minor
---

Add a shared, persistent `OptionCache` for async dropdown options and use it
for `cacheOptions`. Multiple `Async` selects on the same page now share cached
results and in-flight requests for the same query, previously cached results
are shown immediately after re-entering the page (persisted in localStorage),
failed loads are never cached, and corrupt or legacy cache entries are
isolated/migrated per query instead of invalidating the whole cache. A custom
cache instance can be supplied via the new `optionCache` prop, and load errors
can be observed with `onLoadOptionsError`.
