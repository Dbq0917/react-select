import {
  OptionCache,
  OPTION_CACHE_FORMAT_VERSION,
  getSharedOptionCache,
  resetSharedOptionCache,
  loadOptionsAsPromise,
} from '../async/optionCache';
import type {
  OptionCacheIssue,
  OptionCacheStorage,
} from '../async/optionCache';
import type { Option } from './constants';

class MemoryStorage implements OptionCacheStorage {
  private readonly store = new Map<string, string>();

  getItem(key: string): string | null {
    return this.store.has(key) ? (this.store.get(key) as string) : null;
  }

  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  rawSet(key: string, value: string): void {
    this.store.set(key, value);
  }

  has(key: string): boolean {
    return this.store.has(key);
  }

  keys(): string[] {
    return Array.from(this.store.keys());
  }
}

const NAMESPACE = 'test-option-cache';
const storageKey = (query: string): string =>
  `${NAMESPACE}:${encodeURIComponent(query)}`;

const option = (value: string): Option => ({ label: value, value });

function createCache(
  storage: OptionCacheStorage | null = new MemoryStorage(),
  options: {
    now?: () => number;
    maxAge?: number;
    onIssue?: (issue: OptionCacheIssue) => void;
  } = {}
): OptionCache<Option> {
  return new OptionCache<Option>({
    namespace: NAMESPACE,
    storage,
    ...options,
  });
}

describe('OptionCache basics', () => {
  test('stores and returns successful results synchronously', () => {
    const cache = createCache();
    const results = [option('a'), option('b')];

    expect(cache.get('abc')).toBeUndefined();

    cache.set('abc', results);

    expect(cache.get('abc')).toBe(results);
    expect(cache.getEntry('abc')?.savedAt).toEqual(expect.any(Number));
  });

  test('persists entries per query and restores them in a new cache instance', () => {
    const storage = new MemoryStorage();
    const first = createCache(storage);
    first.set('customer', [option('customer-1')]);

    expect(storage.keys()).toHaveLength(1);

    // Simulate re-entering the page: a brand new cache reads the same storage.
    const second = createCache(storage);
    expect(second.get('customer')).toEqual([option('customer-1')]);
  });

  test('persists the versioned envelope', () => {
    const storage = new MemoryStorage();
    createCache(storage).set('x', [option('x')]);

    const envelope = JSON.parse(storage.getItem(storageKey('x')) as string);
    expect(envelope.version).toBe(OPTION_CACHE_FORMAT_VERSION);
    expect(envelope.query).toBe('x');
    expect(envelope.options).toEqual([{ label: 'x', value: 'x' }]);
  });

  test('legitimately caches an empty successful result', async () => {
    const cache = createCache();
    const loader = jest.fn(() => Promise.resolve([] as readonly Option[]));

    await cache.fetch('no-match', loader);

    expect(loader).toHaveBeenCalledTimes(1);
    expect(cache.get('no-match')).toEqual([]);
  });

  test('delete removes one query without touching others', () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    cache.set('one', [option('1')]);
    cache.set('two', [option('2')]);

    cache.delete('one');

    expect(cache.get('one')).toBeUndefined();
    expect(cache.get('two')).toEqual([option('2')]);
    expect(storage.has(storageKey('one'))).toBe(false);
    expect(storage.has(storageKey('two'))).toBe(true);
  });

  test('clear drops all tracked entries', () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    cache.set('one', [option('1')]);
    cache.set('two', [option('2')]);

    cache.clear();

    expect(cache.get('one')).toBeUndefined();
    expect(cache.get('two')).toBeUndefined();
    expect(storage.keys()).toHaveLength(0);
  });
});

describe('OptionCache request deduplication and failures', () => {
  test('coalesces concurrent fetches for the same query into one loader call', async () => {
    const cache = createCache(null);
    let resolveLoad: (options: readonly Option[]) => void = () => {};
    const loader = jest.fn(
      () =>
        new Promise<readonly Option[]>((resolve) => {
          resolveLoad = resolve;
        })
    );

    const first = cache.fetch('same-word', loader);
    const second = cache.fetch('same-word', loader);

    expect(loader).toHaveBeenCalledTimes(1);
    expect(first).toBe(second);

    resolveLoad([option('result')]);
    await expect(Promise.all([first, second])).resolves.toEqual([
      [option('result')],
      [option('result')],
    ]);

    expect(cache.get('same-word')).toEqual([option('result')]);
  });

  test('different queries are loaded independently', async () => {
    const cache = createCache(null);
    const loader = jest.fn((query: string) => Promise.resolve([option(query)]));

    await Promise.all([
      cache.fetch('alpha', loader),
      cache.fetch('beta', loader),
    ]);

    expect(loader).toHaveBeenCalledTimes(2);
    expect(loader).toHaveBeenCalledWith('alpha');
    expect(loader).toHaveBeenCalledWith('beta');
  });

  test('a failed load is never cached and the query can be retried', async () => {
    const cache = createCache();
    const failure = new Error('network down');
    const loader = jest
      .fn()
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce([option('recovered')]);

    await expect(cache.fetch('flaky', loader)).rejects.toBe(failure);

    // The failure must not be remembered as an empty result.
    expect(cache.get('flaky')).toBeUndefined();

    const options = await cache.fetch('flaky', loader);
    expect(options).toEqual([option('recovered')]);
    expect(loader).toHaveBeenCalledTimes(2);
    expect(cache.get('flaky')).toEqual([option('recovered')]);
  });

  test('a synchronously throwing loader rejects without caching', async () => {
    const cache = createCache(null);
    const loader = jest.fn(() => {
      throw new Error('boom');
    });

    await expect(cache.fetch('throw', loader)).rejects.toThrow('boom');
    expect(cache.get('throw')).toBeUndefined();
  });

  test('failed concurrent callers all reject and the inflight slot is released', async () => {
    const cache = createCache(null);
    const loader = jest.fn(
      (): Promise<readonly Option[]> => Promise.reject(new Error('500'))
    );

    await expect(
      Promise.all([cache.fetch('err', loader), cache.fetch('err', loader)])
    ).rejects.toThrow('500');
    expect(loader).toHaveBeenCalledTimes(1);

    // Slot released: a later trigger invokes the loader again.
    loader.mockResolvedValueOnce([option('ok')]);
    await expect(cache.fetch('err', loader)).resolves.toEqual([option('ok')]);
    expect(loader).toHaveBeenCalledTimes(2);
  });
});

describe('OptionCache storage resilience', () => {
  test('a half-written entry is treated as corrupt and isolated to that word', () => {
    const storage = new MemoryStorage();
    const issues: OptionCacheIssue[] = [];
    const cache = createCache(storage, {
      onIssue: (issue) => issues.push(issue),
    });

    cache.set('healthy', [option('healthy-1')]);
    // Simulate a truncated / partial write for another query.
    storage.rawSet(
      storageKey('broken'),
      '{"version":2,"query":"broken","options":['
    );

    expect(cache.get('broken')).toBeUndefined();
    expect(issues).toHaveLength(1);
    expect(issues[0].kind).toBe('corrupt');
    expect(issues[0].query).toBe('broken');
    expect(storage.has(storageKey('broken'))).toBe(false);

    // Other words are unaffected and still readable.
    expect(cache.get('healthy')).toEqual([option('healthy-1')]);
    expect(storage.has(storageKey('healthy'))).toBe(true);
  });

  test('an unrecognisable payload shape is corrupt and removed per key', () => {
    const storage = new MemoryStorage();
    const issues: OptionCacheIssue[] = [];
    const cache = createCache(storage, {
      onIssue: (issue) => issues.push(issue),
    });

    storage.rawSet(storageKey('weird'), JSON.stringify({ surprise: true }));
    storage.rawSet(
      storageKey('bad-options'),
      JSON.stringify({ version: OPTION_CACHE_FORMAT_VERSION, options: 'nope' })
    );
    cache.set('fine', [option('fine')]);

    expect(cache.get('weird')).toBeUndefined();
    expect(cache.get('bad-options')).toBeUndefined();
    expect(issues.map((issue) => issue.kind)).toEqual(['corrupt', 'corrupt']);
    expect(storage.has(storageKey('weird'))).toBe(false);
    expect(storage.has(storageKey('bad-options'))).toBe(false);
    expect(cache.get('fine')).toEqual([option('fine')]);
  });

  test('a legacy bare-array cache is migrated forward and reported as legacy', () => {
    const storage = new MemoryStorage();
    const issues: OptionCacheIssue[] = [];
    const cache = createCache(storage, {
      onIssue: (issue) => issues.push(issue),
    });

    const oldOptions = [option('old-a'), option('old-b')];
    storage.rawSet(storageKey('legacy-word'), JSON.stringify(oldOptions));

    expect(cache.get('legacy-word')).toEqual(oldOptions);
    expect(issues).toHaveLength(1);
    expect(issues[0].kind).toBe('legacy');
    expect(issues[0].migrated).toBe(true);
    expect(issues[0].foundVersion).toBeUndefined();

    // The entry was rewritten in the current envelope.
    const envelope = JSON.parse(
      storage.getItem(storageKey('legacy-word')) as string
    );
    expect(envelope.version).toBe(OPTION_CACHE_FORMAT_VERSION);
    expect(envelope.options).toEqual(oldOptions);
  });

  test('a legacy versioned envelope is migrated without losing its options', () => {
    const storage = new MemoryStorage();
    const issues: OptionCacheIssue[] = [];
    const cache = createCache(storage, {
      onIssue: (issue) => issues.push(issue),
    });

    storage.rawSet(
      storageKey('v1-word'),
      JSON.stringify({
        version: 1,
        query: 'v1-word',
        options: [option('v1-result')],
        savedAt: 1234,
      })
    );

    expect(cache.get('v1-word')).toEqual([option('v1-result')]);
    expect(issues[0].kind).toBe('legacy');
    expect(issues[0].foundVersion).toBe(1);
    expect(issues[0].migrated).toBe(true);

    const envelope = JSON.parse(
      storage.getItem(storageKey('v1-word')) as string
    );
    expect(envelope.version).toBe(OPTION_CACHE_FORMAT_VERSION);
    expect(envelope.savedAt).toBe(1234);
  });

  test('legacy corruption in one key does not block migration of another', () => {
    const storage = new MemoryStorage();
    const cache = createCache(storage);
    storage.rawSet(storageKey('truncated'), '{not-json');
    storage.rawSet(
      storageKey('old'),
      JSON.stringify({ version: 1, options: [option('old')] })
    );

    expect(cache.get('truncated')).toBeUndefined();
    expect(cache.get('old')).toEqual([option('old')]);
  });

  test('a throwing storage setter does not break the in-memory cache', () => {
    const brokenStorage: OptionCacheStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {},
    };
    const cache = createCache(brokenStorage);

    expect(() => cache.set('q', [option('q')])).not.toThrow();
    expect(cache.get('q')).toEqual([option('q')]);
  });

  test('a throwing storage getter is reported as corrupt and ignored', () => {
    const brokenStorage: OptionCacheStorage = {
      getItem: () => {
        throw new Error('storage inaccessible');
      },
      setItem: () => {},
      removeItem: () => {},
    };
    const issues: OptionCacheIssue[] = [];
    const cache = createCache(brokenStorage, {
      onIssue: (issue) => issues.push(issue),
    });

    expect(cache.get('q')).toBeUndefined();
    expect(issues[0].kind).toBe('corrupt');
  });
});

describe('OptionCache freshness', () => {
  test('fresh entries are considered fresh; aged entries are stale', () => {
    let now = 0;
    const cache = createCache(new MemoryStorage(), {
      now: () => now,
      maxAge: 5000,
    });

    cache.set('word', [option('w')]);
    expect(cache.isFresh('word')).toBe(true);

    now += 4999; // 4999ms old, still within the 5000ms window
    expect(cache.isFresh('word')).toBe(true);

    now += 2; // 5001ms old, past the window
    expect(cache.isFresh('word')).toBe(false);
  });

  test('entries without maxAge never go stale', () => {
    let now = 0;
    const cache = createCache(new MemoryStorage(), { now: () => now });
    cache.set('word', [option('w')]);

    now = Number.MAX_SAFE_INTEGER;
    expect(cache.isFresh('word')).toBe(true);
  });
});

describe('shared singleton cache', () => {
  afterEach(() => {
    resetSharedOptionCache();
    window.localStorage.clear();
  });

  test('getSharedOptionCache returns the same instance and persists via localStorage', () => {
    const first = getSharedOptionCache<Option>();
    const second = getSharedOptionCache<Option>();
    expect(first).toBe(second);

    first.set('shared-word', [option('shared-result')]);

    resetSharedOptionCache();
    const reloaded = getSharedOptionCache<Option>();
    expect(reloaded).not.toBe(first);
    expect(reloaded.get('shared-word')).toEqual([option('shared-result')]);
  });
});

describe('loadOptionsAsPromise adapter', () => {
  test('resolves promise-style loaders', async () => {
    const loader = jest.fn(() => Promise.resolve([option('p')]));
    await expect(loadOptionsAsPromise(loader, 'q')).resolves.toEqual([
      option('p'),
    ]);
    expect(loader).toHaveBeenCalledWith('q', expect.any(Function));
  });

  test('resolves callback-style loaders', async () => {
    const loader = (
      _query: string,
      callback: (options: readonly Option[]) => void
    ) => {
      callback([option('c')]);
    };
    await expect(loadOptionsAsPromise(loader, 'q')).resolves.toEqual([
      option('c'),
    ]);
  });

  test('rejects when the promise loader rejects', async () => {
    const loader = () => Promise.reject(new Error('fail'));
    await expect(loadOptionsAsPromise(loader, 'q')).rejects.toThrow('fail');
  });

  test('rejects when the callback receives an Error', async () => {
    const loader = (
      _query: string,
      callback: (options: readonly Option[]) => void
    ) => {
      // @ts-expect-error simulating node-style error callback
      callback(new Error('callback failure'));
    };
    await expect(loadOptionsAsPromise(loader, 'q')).rejects.toThrow(
      'callback failure'
    );
  });

  test('rejects when the loader throws synchronously', async () => {
    const loader = () => {
      throw new Error('sync fail');
    };
    await expect(loadOptionsAsPromise(loader, 'q')).rejects.toThrow(
      'sync fail'
    );
  });
});
