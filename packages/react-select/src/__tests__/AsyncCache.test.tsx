import React from 'react';
import { render, fireEvent, waitFor } from '@testing-library/react';

import Async from '../Async';
import { OptionCache, resetSharedOptionCache } from '../async/optionCache';
import type { OptionCacheStorage } from '../async/optionCache';
import type { Option } from './constants';

class MapStorage implements OptionCacheStorage {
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
}

const NAMESPACE = 'async-cache-integration';
const storageKey = (query: string): string =>
  `${NAMESPACE}:${encodeURIComponent(query)}`;

const buildOptions = (word: string, count = 2): Option[] =>
  Array.from({ length: count }, (_, index) => ({
    label: `${word}-result-${index + 1}`,
    value: `${word}-${index + 1}`,
  }));

const typeQuery = (container: HTMLElement, value: string): void => {
  const input = container.querySelector(
    'input.react-select__input'
  ) as HTMLInputElement;
  fireEvent.input(input, {
    target: { value },
    bubbles: true,
    cancelable: true,
  });
};

const optionLabels = (container: HTMLElement): string[] =>
  Array.from(container.querySelectorAll('.react-select__option')).map(
    (element) => element.textContent ?? ''
  );

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const renderAsync = (props: Record<string, any>) =>
  render(<Async classNamePrefix="react-select" {...props} />);

describe('Async dropdown option cache', () => {
  afterEach(() => {
    resetSharedOptionCache();
    window.localStorage.clear();
  });

  test('two search boxes sharing one cache request the same word only once', async () => {
    const cache = new OptionCache<Option>({
      namespace: NAMESPACE,
      storage: null,
    });
    const loadOptionsOne = jest.fn((query: string) =>
      Promise.resolve(buildOptions(query))
    );
    const loadOptionsTwo = jest.fn((query: string) =>
      Promise.resolve(buildOptions(query))
    );

    const first = renderAsync({
      optionCache: cache,
      loadOptions: loadOptionsOne,
    });
    const second = renderAsync({
      optionCache: cache,
      loadOptions: loadOptionsTwo,
    });

    typeQuery(first.container, 'same-word');
    typeQuery(second.container, 'same-word');

    // The second box joins the first box's in-flight request.
    expect(loadOptionsOne).toHaveBeenCalledTimes(1);
    expect(loadOptionsTwo).not.toHaveBeenCalled();

    await waitFor(() =>
      expect(optionLabels(first.container)).toEqual([
        'same-word-result-1',
        'same-word-result-2',
      ])
    );
    await waitFor(() =>
      expect(optionLabels(second.container)).toEqual([
        'same-word-result-1',
        'same-word-result-2',
      ])
    );
  });

  test('two boxes using cacheOptions share the process-wide cache', async () => {
    const loadOptionsOne = jest.fn((query: string) =>
      Promise.resolve(buildOptions(query))
    );
    const loadOptionsTwo = jest.fn((query: string) =>
      Promise.resolve(buildOptions(query))
    );

    const first = renderAsync({
      cacheOptions: true,
      loadOptions: loadOptionsOne,
    });
    const second = renderAsync({
      cacheOptions: true,
      loadOptions: loadOptionsTwo,
    });

    typeQuery(first.container, 'shared-word');
    typeQuery(second.container, 'shared-word');

    expect(loadOptionsOne).toHaveBeenCalledTimes(1);
    expect(loadOptionsTwo).not.toHaveBeenCalled();

    await waitFor(() => expect(optionLabels(first.container)).toHaveLength(2));
    await waitFor(() => expect(optionLabels(second.container)).toHaveLength(2));
  });

  test('shows previous results immediately after re-entering the page without refetching', async () => {
    const storage = new MapStorage();
    const firstCache = new OptionCache<Option>({
      namespace: NAMESPACE,
      storage,
    });
    const firstLoader = jest.fn((query: string) =>
      Promise.resolve(buildOptions(query, 3))
    );

    const first = renderAsync({
      optionCache: firstCache,
      loadOptions: firstLoader,
    });

    typeQuery(first.container, 'customer');
    await waitFor(() =>
      expect(optionLabels(first.container)).toEqual([
        'customer-result-1',
        'customer-result-2',
        'customer-result-3',
      ])
    );
    expect(firstLoader).toHaveBeenCalledTimes(1);
    first.unmount();

    // A fresh page creates a new cache instance but reads the same storage.
    const secondCache = new OptionCache<Option>({
      namespace: NAMESPACE,
      storage,
    });
    const secondLoader = jest.fn((query: string) =>
      Promise.resolve(buildOptions(query, 3))
    );
    const second = renderAsync({
      optionCache: secondCache,
      loadOptions: secondLoader,
    });

    typeQuery(second.container, 'customer');

    // Old results are rendered from the cache source on the very first event;
    // no backend request is made for the unchanged word.
    expect(secondLoader).not.toHaveBeenCalled();
    expect(optionLabels(second.container)).toEqual([
      'customer-result-1',
      'customer-result-2',
      'customer-result-3',
    ]);
  });

  test('a failed request is not cached and the same word retries successfully', async () => {
    const cache = new OptionCache<Option>({
      namespace: NAMESPACE,
      storage: null,
    });
    const onLoadOptionsError = jest.fn();
    const loadOptions = jest
      .fn()
      .mockRejectedValueOnce(new Error('network slow / failed'))
      .mockResolvedValueOnce(buildOptions('retry-word'));

    const view = renderAsync({
      optionCache: cache,
      loadOptions,
      onLoadOptionsError,
    });

    typeQuery(view.container, 'retry-word');

    await waitFor(() =>
      expect(onLoadOptionsError).toHaveBeenCalledWith(
        expect.any(Error),
        'retry-word'
      )
    );
    expect(cache.get('retry-word')).toBeUndefined();

    // The user clears the box and searches the same word again: the failed
    // attempt was never remembered, so the request is retried.
    typeQuery(view.container, '');
    typeQuery(view.container, 'retry-word');

    await waitFor(() =>
      expect(optionLabels(view.container)).toEqual([
        'retry-word-result-1',
        'retry-word-result-2',
      ])
    );
    expect(loadOptions).toHaveBeenCalledTimes(2);
    expect(cache.get('retry-word')).toEqual(buildOptions('retry-word'));
  });

  test('repeated triggers of an unchanged loaded value do not request again', async () => {
    const cache = new OptionCache<Option>({
      namespace: NAMESPACE,
      storage: null,
    });
    const loadOptions = jest.fn((query: string) =>
      Promise.resolve(buildOptions(query))
    );

    const view = renderAsync({ optionCache: cache, loadOptions });

    typeQuery(view.container, 'repeat-word');
    await waitFor(() => expect(optionLabels(view.container)).toHaveLength(2));

    // Clear and trigger the same word again; the cached value is unchanged.
    typeQuery(view.container, '');
    typeQuery(view.container, 'repeat-word');

    expect(optionLabels(view.container)).toEqual([
      'repeat-word-result-1',
      'repeat-word-result-2',
    ]);
    expect(loadOptions).toHaveBeenCalledTimes(1);
  });

  test('a corrupt cache entry for one word is skipped while other words stay cached', async () => {
    const storage = new MapStorage();
    const onIssue = jest.fn();
    const cache = new OptionCache<Option>({
      namespace: NAMESPACE,
      storage,
      onIssue,
    });

    // A healthy entry written by a previous successful load.
    cache.set('healthy-word', buildOptions('healthy'));
    // A half-written entry for another word.
    storage.rawSet(
      storageKey('broken-word'),
      '{"version":2,"query":"broken-word","options":['
    );

    const loadOptions = jest.fn((query: string) =>
      Promise.resolve(buildOptions(query))
    );
    const view = renderAsync({ optionCache: cache, loadOptions });

    typeQuery(view.container, 'healthy-word');
    expect(loadOptions).not.toHaveBeenCalled();
    expect(optionLabels(view.container)).toEqual([
      'healthy-result-1',
      'healthy-result-2',
    ]);

    typeQuery(view.container, 'broken-word');

    await waitFor(() =>
      expect(optionLabels(view.container)).toEqual([
        'broken-word-result-1',
        'broken-word-result-2',
      ])
    );
    expect(loadOptions).toHaveBeenCalledTimes(1);
    expect(onIssue).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'corrupt', query: 'broken-word' })
    );
    // The corrupt key was removed and the healthy word is still usable.
    expect(cache.get('healthy-word')).toEqual(buildOptions('healthy'));
  });

  test('legacy cache formats are migrated per word and do not block other words', async () => {
    const storage = new MapStorage();
    const onIssue = jest.fn();
    const cache = new OptionCache<Option>({
      namespace: NAMESPACE,
      storage,
      onIssue,
    });

    // Old release stored a bare options array.
    storage.rawSet(
      storageKey('old-word'),
      JSON.stringify([
        { label: 'old-customer', value: 'old-1' },
        { label: 'old-agent', value: 'old-2' },
      ])
    );
    // A truncated write for a different word.
    storage.rawSet(storageKey('damaged-word'), '{broken-json');

    const loadOptions = jest.fn((query: string) =>
      Promise.resolve(buildOptions(query))
    );
    const view = renderAsync({ optionCache: cache, loadOptions });

    typeQuery(view.container, 'old-word');

    // The legacy entry is readable immediately and migrated, no refetch.
    expect(loadOptions).not.toHaveBeenCalled();
    expect(optionLabels(view.container)).toEqual(['old-customer', 'old-agent']);
    expect(onIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'legacy',
        query: 'old-word',
        migrated: true,
      })
    );

    typeQuery(view.container, 'damaged-word');
    await waitFor(() =>
      expect(optionLabels(view.container)).toEqual([
        'damaged-word-result-1',
        'damaged-word-result-2',
      ])
    );
    expect(loadOptions).toHaveBeenCalledTimes(1);
    expect(onIssue).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'corrupt', query: 'damaged-word' })
    );
  });

  test('two boxes with defaultOptions share the initial empty-query load', async () => {
    const cache = new OptionCache<Option>({
      namespace: NAMESPACE,
      storage: null,
    });
    const initialOptions: Option[] = [
      { label: '初始客服', value: 'init-1' },
      { label: '初始工单', value: 'init-2' },
    ];
    const loadOptionsOne = jest.fn((query: string) =>
      Promise.resolve(query === '' ? initialOptions : buildOptions(query))
    );
    const loadOptionsTwo = jest.fn((query: string) =>
      Promise.resolve(query === '' ? initialOptions : buildOptions(query))
    );

    const first = renderAsync({
      defaultOptions: true,
      menuIsOpen: true,
      optionCache: cache,
      loadOptions: loadOptionsOne,
    });
    const second = renderAsync({
      defaultOptions: true,
      menuIsOpen: true,
      optionCache: cache,
      loadOptions: loadOptionsTwo,
    });

    expect(loadOptionsOne).toHaveBeenCalledTimes(1);
    expect(loadOptionsOne).toHaveBeenCalledWith('', expect.any(Function));
    expect(loadOptionsTwo).not.toHaveBeenCalled();

    await waitFor(() =>
      expect(optionLabels(first.container)).toEqual(['初始客服', '初始工单'])
    );
    await waitFor(() =>
      expect(optionLabels(second.container)).toEqual(['初始客服', '初始工单'])
    );
  });

  test('stale cached results render first and are refreshed in the background', async () => {
    let currentTime = 1000;
    const cache = new OptionCache<Option>({
      namespace: NAMESPACE,
      storage: null,
      now: () => currentTime,
      maxAge: 1000,
    });

    cache.set('stale-word', [{ label: '旧结果', value: 'old' }]);
    currentTime += 5000;

    const loadOptions = jest.fn((query: string) =>
      Promise.resolve(buildOptions(query))
    );
    const view = renderAsync({ optionCache: cache, loadOptions });

    typeQuery(view.container, 'stale-word');

    // The previous result is painted immediately while revalidating.
    expect(optionLabels(view.container)).toEqual(['旧结果']);
    expect(loadOptions).toHaveBeenCalledTimes(1);

    await waitFor(() =>
      expect(optionLabels(view.container)).toEqual([
        'stale-word-result-1',
        'stale-word-result-2',
      ])
    );
    expect(cache.get('stale-word')).toEqual(buildOptions('stale-word'));
  });
});
