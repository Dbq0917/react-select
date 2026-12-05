import type { GroupBase, OptionsOrGroups } from '../types';

/**
 * Format version of the persisted cache envelope. Bump this when the shape of
 * a stored entry changes so entries written by older releases can be detected
 * and migrated (or isolated) instead of poisoning the whole cache.
 */
export const OPTION_CACHE_FORMAT_VERSION = 2;

/** Default localStorage prefix used by the process-wide shared cache. */
export const DEFAULT_OPTION_CACHE_NAMESPACE = 'react-select:async-options';

/** Minimal storage adapter; `localStorage` satisfies this shape. */
export interface OptionCacheStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** One successful result set stored for a single search query. */
export interface OptionCacheEntry<Option, Group extends GroupBase<Option>> {
  readonly version: number;
  readonly query: string;
  readonly options: OptionsOrGroups<Option, Group>;
  readonly savedAt: number;
}

/**
 * Reports a single cache entry that could not be used. Issues are scoped to
 * one query/key so a bad entry never affects other search words.
 */
export interface OptionCacheIssue {
  readonly kind: 'corrupt' | 'legacy';
  readonly query: string;
  readonly key: string;
  /** Format version found in a legacy envelope (undefined when absent). */
  readonly foundVersion?: number;
  /** Whether a recognised legacy shape was migrated forward in place. */
  readonly migrated?: boolean;
  /** Parse/validation error for corrupt entries. */
  readonly reason?: unknown;
}

export interface OptionCacheOptions {
  /** Prefix for per-query storage keys. */
  readonly namespace?: string;
  /** Envelope format version to write and accept as current. */
  readonly version?: number;
  /**
   * Persistence adapter. Defaults to a safe `localStorage` wrapper. Pass
   * `null` for an in-memory-only cache.
   */
  readonly storage?: OptionCacheStorage | null;
  /** Clock used for `savedAt` and `maxAge` checks (injectable for tests). */
  readonly now?: () => number;
  /** Called for each corrupt/legacy entry that is isolated or migrated. */
  readonly onIssue?: (issue: OptionCacheIssue) => void;
  /**
   * Optional freshness window in milliseconds. Fresh entries are served
   * without a request; stale entries are rendered immediately and
   * revalidated in the background. When omitted, entries never expire.
   */
  readonly maxAge?: number;
}

/** A loader returning the options for one query. */
export type OptionLoader<Option, Group extends GroupBase<Option>> = (
  query: string
) => Promise<OptionsOrGroups<Option, Group>>;

/**
 * The react-select `loadOptions` signature, supporting both promise and
 * node-style callback styles.
 */
export type AsyncLoadOptionsFunction<Option, Group extends GroupBase<Option>> =
  (
    inputValue: string,
    callback: (options: OptionsOrGroups<Option, Group>) => void
  ) => Promise<OptionsOrGroups<Option, Group>> | void;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Adapts the dual promise/callback `loadOptions` prop to a promise.
 * Rejections, thrown errors and `Error` arguments passed to the callback all
 * reject, so callers never mistake a failed load for an empty result.
 */
export function loadOptionsAsPromise<Option, Group extends GroupBase<Option>>(
  loadOptions: AsyncLoadOptionsFunction<Option, Group>,
  inputValue: string
): Promise<OptionsOrGroups<Option, Group>> {
  return new Promise<OptionsOrGroups<Option, Group>>((resolve, reject) => {
    let settled = false;

    const finish = (result?: OptionsOrGroups<Option, Group> | Error): void => {
      if (settled) return;
      settled = true;
      if (result instanceof Error) {
        reject(result);
        return;
      }
      resolve((result ?? []) as OptionsOrGroups<Option, Group>);
    };

    let returned: Promise<OptionsOrGroups<Option, Group>> | void;
    try {
      returned = loadOptions(inputValue, (options) => finish(options));
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    if (returned && typeof (returned as Promise<unknown>).then === 'function') {
      Promise.resolve(returned).then(
        (options) => finish(options as OptionsOrGroups<Option, Group>),
        (error: unknown) =>
          finish(error instanceof Error ? error : new Error(String(error)))
      );
    }
  });
}

function createDefaultStorage(): OptionCacheStorage | null {
  try {
    const store = (globalThis as { localStorage?: OptionCacheStorage })
      .localStorage;
    if (!store) return null;
    const probeKey = `${DEFAULT_OPTION_CACHE_NAMESPACE}:storage-probe`;
    store.setItem(probeKey, '1');
    store.removeItem(probeKey);
    return store;
  } catch {
    // Storage unavailable (SSR, privacy mode, blocked access): memory only.
    return null;
  }
}

/**
 * Shared cache for async dropdown options.
 *
 * - Results are kept in memory and persisted per query (one storage key per
 *   word), so a half-written entry only affects that word.
 * - Concurrent loads for the same query share a single in-flight promise, so
 *   multiple dropdowns on one page trigger exactly one backend request.
 * - Only successful results are stored; failures are never remembered.
 * - Corrupt entries are removed in isolation; legacy envelope formats are
 *   migrated or dropped per key and reported via `onIssue`.
 */
export class OptionCache<
  Option = unknown,
  Group extends GroupBase<Option> = GroupBase<Option>
> {
  private readonly namespace: string;
  private readonly formatVersion: number;
  private readonly storage: OptionCacheStorage | null;
  private readonly now: () => number;
  private readonly maxAge?: number;
  private readonly onIssue?: (issue: OptionCacheIssue) => void;

  private readonly entries = new Map<string, OptionCacheEntry<Option, Group>>();
  private readonly inflight = new Map<
    string,
    Promise<OptionsOrGroups<Option, Group>>
  >();
  private readonly trackedKeys = new Set<string>();

  constructor(options: OptionCacheOptions = {}) {
    this.namespace = options.namespace ?? DEFAULT_OPTION_CACHE_NAMESPACE;
    this.formatVersion = options.version ?? OPTION_CACHE_FORMAT_VERSION;
    this.storage =
      options.storage === undefined ? createDefaultStorage() : options.storage;
    this.now = options.now ?? (() => Date.now());
    this.maxAge = options.maxAge;
    this.onIssue = options.onIssue;
  }

  /** Storage key for a query; each word gets its own independently repaired key. */
  private keyFor(query: string): string {
    return `${this.namespace}:${encodeURIComponent(query)}`;
  }

  private reportIssue(issue: OptionCacheIssue): void {
    if (!this.onIssue) return;
    try {
      this.onIssue(issue);
    } catch {
      // A consumer's reporting callback must not break caching.
    }
  }

  private discardKey(key: string, query: string): void {
    this.entries.delete(query);
    this.trackedKeys.delete(key);
    if (!this.storage) return;
    try {
      this.storage.removeItem(key);
    } catch {
      // Best-effort removal; the bad entry is already ignored in memory.
    }
  }

  private persist(entry: OptionCacheEntry<Option, Group>): void {
    if (!this.storage) return;
    const key = this.keyFor(entry.query);
    this.trackedKeys.add(key);
    try {
      this.storage.setItem(key, JSON.stringify(entry));
    } catch {
      // Quota errors / serialization failures must not affect the session cache.
    }
  }

  /**
   * Returns the stored entry for `query`, reading and repairing persistent
   * storage on demand. Returns `undefined` when there is no usable result.
   */
  getEntry(query: string): OptionCacheEntry<Option, Group> | undefined {
    const memoryEntry = this.entries.get(query);
    if (memoryEntry) return memoryEntry;

    const storedEntry = this.readFromStorage(query);
    if (storedEntry) this.entries.set(query, storedEntry);
    return storedEntry;
  }

  /** Returns cached options for `query` synchronously, if any usable result exists. */
  get(query: string): OptionsOrGroups<Option, Group> | undefined {
    return this.getEntry(query)?.options;
  }

  /** Whether the entry for `query` exists and is within `maxAge`. */
  isFresh(query: string): boolean {
    const entry = this.getEntry(query);
    if (!entry) return false;
    return (
      this.maxAge === undefined || this.now() - entry.savedAt <= this.maxAge
    );
  }

  /** Stores a successful result in memory and persists it best-effort. */
  set(query: string, options: OptionsOrGroups<Option, Group>): void {
    const entry: OptionCacheEntry<Option, Group> = {
      version: this.formatVersion,
      query,
      options,
      savedAt: this.now(),
    };
    this.entries.set(query, entry);
    this.persist(entry);
  }

  /** Removes one query's cached result from memory and storage. */
  delete(query: string): void {
    this.discardKey(this.keyFor(query), query);
  }

  /** Clears every entry this cache knows about. */
  clear(): void {
    this.entries.clear();
    for (const key of this.trackedKeys) {
      if (!this.storage) continue;
      try {
        this.storage.removeItem(key);
      } catch {
        // Ignore storage removal failures.
      }
    }
    this.trackedKeys.clear();
  }

  /**
   * Loads `query` through `loader`, coalescing concurrent callers onto one
   * request. Successful results are cached; rejections propagate and are not
   * stored, so a failed word can be retried on the next trigger.
   */
  fetch(
    query: string,
    loader: OptionLoader<Option, Group>
  ): Promise<OptionsOrGroups<Option, Group>> {
    const pending = this.inflight.get(query);
    if (pending) return pending;

    let loading: Promise<OptionsOrGroups<Option, Group>>;
    try {
      loading = Promise.resolve(loader(query));
    } catch (error) {
      loading = Promise.reject(error);
    }

    const request = loading.then(
      (options) => {
        this.set(query, options);
        this.inflight.delete(query);
        return options;
      },
      (error: unknown) => {
        this.inflight.delete(query);
        throw error;
      }
    );

    this.inflight.set(query, request);
    return request;
  }

  private readFromStorage(
    query: string
  ): OptionCacheEntry<Option, Group> | undefined {
    const storage = this.storage;
    if (!storage) return undefined;

    const key = this.keyFor(query);
    this.trackedKeys.add(key);

    let raw: string | null;
    try {
      raw = storage.getItem(key);
    } catch (reason) {
      this.discardKey(key, query);
      this.reportIssue({ kind: 'corrupt', query, key, reason });
      return undefined;
    }
    if (raw == null) return undefined;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (reason) {
      // Half-written / truncated JSON: isolate this word only.
      this.discardKey(key, query);
      this.reportIssue({ kind: 'corrupt', query, key, reason });
      return undefined;
    }

    return this.normalizeEntry(parsed, query, key);
  }

  private normalizeEntry(
    parsed: unknown,
    query: string,
    key: string
  ): OptionCacheEntry<Option, Group> | undefined {
    // Current envelope.
    if (
      isRecord(parsed) &&
      parsed.version === this.formatVersion &&
      Array.isArray(parsed.options)
    ) {
      return {
        version: this.formatVersion,
        query: typeof parsed.query === 'string' ? parsed.query : query,
        options: parsed.options as OptionsOrGroups<Option, Group>,
        savedAt:
          typeof parsed.savedAt === 'number' ? parsed.savedAt : this.now(),
      };
    }

    // Recognisable older shapes: a bare options array (v1) or an envelope
    // carrying an older/different `version` with an options list.
    const legacyOptions = Array.isArray(parsed)
      ? parsed
      : isRecord(parsed) && Array.isArray(parsed.options)
      ? parsed.options
      : undefined;
    const foundVersion =
      isRecord(parsed) && typeof parsed.version === 'number'
        ? parsed.version
        : undefined;

    if (legacyOptions !== undefined) {
      const migrated: OptionCacheEntry<Option, Group> = {
        version: this.formatVersion,
        query,
        options: legacyOptions as OptionsOrGroups<Option, Group>,
        savedAt:
          isRecord(parsed) && typeof parsed.savedAt === 'number'
            ? parsed.savedAt
            : this.now(),
      };
      // Upgrade the entry in place so the old cache keeps working instead of
      // forcing a full re-fetch after the upgrade.
      this.persist(migrated);
      this.reportIssue({
        kind: 'legacy',
        query,
        key,
        foundVersion,
        migrated: true,
      });
      return migrated;
    }

    // Unrecognisable / malformed payload: drop just this key and report it as
    // corrupt; every other query's entry stays untouched.
    this.discardKey(key, query);
    this.reportIssue({
      kind: 'corrupt',
      query,
      key,
      reason: new Error('Unrecognised option cache entry shape'),
    });
    return undefined;
  }
}

/** Convenience factory for callers that prefer a function. */
export function createOptionCache<
  Option = unknown,
  Group extends GroupBase<Option> = GroupBase<Option>
>(options?: OptionCacheOptions): OptionCache<Option, Group> {
  return new OptionCache<Option, Group>(options);
}

let sharedCache: OptionCache<unknown, GroupBase<unknown>> | null = null;

/**
 * Process-wide shared cache backed by localStorage. Every `Async` dropdown
 * using the default cache source shares entries and in-flight requests.
 */
export function getSharedOptionCache<
  Option = unknown,
  Group extends GroupBase<Option> = GroupBase<Option>
>(): OptionCache<Option, Group> {
  if (!sharedCache) {
    sharedCache = new OptionCache<unknown, GroupBase<unknown>>();
  }
  return sharedCache as OptionCache<Option, Group>;
}

/**
 * Drops the process-wide cache instance so the next call creates a fresh one
 * that re-reads persistent storage. Persisted entries are intentionally kept;
 * call `clear()` on the instance to erase cached data.
 */
export function resetSharedOptionCache(): void {
  sharedCache = null;
}
