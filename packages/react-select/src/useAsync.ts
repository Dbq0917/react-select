import { useCallback, useEffect, useRef, useState } from 'react';
import { handleInputChange } from './utils';
import { StateManagerProps } from './useStateManager';
import { GroupBase, InputActionMeta, OptionsOrGroups } from './types';
import {
  getSharedOptionCache,
  loadOptionsAsPromise,
} from './async/optionCache';
import type { OptionCache } from './async/optionCache';

type AsyncManagedPropKeys =
  | 'options'
  | 'isLoading'
  | 'onInputChange'
  | 'filterOption';

export interface AsyncAdditionalProps<Option, Group extends GroupBase<Option>> {
  /**
   * The default set of options to show before the user starts searching. When
   * set to `true`, the results for loadOptions('') will be autoloaded.
   */
  defaultOptions?: OptionsOrGroups<Option, Group> | boolean;
  /**
   * If cacheOptions is truthy, then the loaded data will be cached. The cache
   * used by default is shared between Async instances on the page, coalesces
   * concurrent requests for the same query, and persists successful results
   * in localStorage so re-entering the page shows previous options
   * immediately. Provide an `OptionCache` via `optionCache` to use a custom
   * store or call `clear()` to invalidate cached entries.
   */
  cacheOptions?: any;
  /**
   * Source of cached options.
   *
   * - An `OptionCache` instance shares results and in-flight requests across
   *   every Async select given the same instance (for example two search
   *   boxes on one page).
   * - `true` uses the process-wide shared cache (memory + localStorage).
   * - When omitted, a truthy `cacheOptions` still uses the process-wide
   *   shared cache; a falsy `cacheOptions` keeps the legacy uncached flow.
   */
  optionCache?: boolean | OptionCache<Option, Group>;
  /**
   * Called when `loadOptions` rejects or throws. The failed request is never
   * written to the cache, so the same query can be searched again and retried.
   */
  onLoadOptionsError?: (error: unknown, inputValue: string) => void;
  /**
   * Function that returns a promise, which is the set of options to be used
   * once the promise resolves.
   */
  loadOptions?: (
    inputValue: string,
    callback: (options: OptionsOrGroups<Option, Group>) => void
  ) => Promise<OptionsOrGroups<Option, Group>> | void;
  /**
   * Will cause the select to be displayed in the loading state, even if the
   * Async select is not currently waiting for loadOptions to resolve
   */
  isLoading?: boolean;
}

export type AsyncProps<
  Option,
  IsMulti extends boolean,
  Group extends GroupBase<Option>
> = StateManagerProps<Option, IsMulti, Group> &
  AsyncAdditionalProps<Option, Group>;

export default function useAsync<
  Option,
  IsMulti extends boolean,
  Group extends GroupBase<Option>,
  AdditionalProps
>({
  defaultOptions: propsDefaultOptions = false,
  cacheOptions = false,
  optionCache: propsOptionCache,
  onLoadOptionsError: propsOnLoadOptionsError,
  loadOptions: propsLoadOptions,
  options: propsOptions,
  isLoading: propsIsLoading = false,
  onInputChange: propsOnInputChange,
  filterOption = null,
  ...restSelectProps
}: AsyncProps<Option, IsMulti, Group> & AdditionalProps): StateManagerProps<
  Option,
  IsMulti,
  Group
> &
  Omit<
    AdditionalProps,
    keyof AsyncAdditionalProps<Option, Group> | AsyncManagedPropKeys
  > {
  const { inputValue: propsInputValue } = restSelectProps;

  const lastRequest = useRef<unknown>(undefined);
  const mounted = useRef(false);

  const [defaultOptions, setDefaultOptions] = useState<
    OptionsOrGroups<Option, Group> | boolean | undefined
  >(Array.isArray(propsDefaultOptions) ? propsDefaultOptions : undefined);
  const [stateInputValue, setStateInputValue] = useState<string>(
    typeof propsInputValue !== 'undefined' ? (propsInputValue as string) : ''
  );
  const [isLoading, setIsLoading] = useState(propsDefaultOptions === true);
  const [loadedInputValue, setLoadedInputValue] =
    useState<string | undefined>(undefined);
  const [loadedOptions, setLoadedOptions] = useState<
    OptionsOrGroups<Option, Group>
  >([]);
  const [passEmptyOptions, setPassEmptyOptions] = useState(false);
  const [optionsCache, setOptionsCache] = useState<
    Record<string, OptionsOrGroups<Option, Group>>
  >({});
  const [prevDefaultOptions, setPrevDefaultOptions] =
    useState<OptionsOrGroups<Option, Group> | boolean | undefined>(undefined);
  const [prevCacheOptions, setPrevCacheOptions] = useState(undefined);

  if (cacheOptions !== prevCacheOptions) {
    setOptionsCache({});
    setPrevCacheOptions(cacheOptions);
  }

  if (propsDefaultOptions !== prevDefaultOptions) {
    setDefaultOptions(
      Array.isArray(propsDefaultOptions) ? propsDefaultOptions : undefined
    );
    setPrevDefaultOptions(propsDefaultOptions);
  }

  const optionCache: OptionCache<Option, Group> | undefined =
    propsOptionCache && typeof propsOptionCache !== 'boolean'
      ? propsOptionCache
      : propsOptionCache === true || cacheOptions
      ? getSharedOptionCache<Option, Group>()
      : undefined;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadOptions = useCallback(
    (
      inputValue: string,
      callback: (options?: OptionsOrGroups<Option, Group>) => void
    ) => {
      if (!propsLoadOptions) return callback();
      const loader = propsLoadOptions(inputValue, callback);
      if (loader && typeof loader.then === 'function') {
        loader.then(callback, () => callback());
      }
    },
    [propsLoadOptions]
  );

  useEffect(() => {
    if (propsDefaultOptions === true) {
      const initialInputValue = stateInputValue;

      if (optionCache) {
        const cachedDefaultOptions = optionCache.get(initialInputValue);

        if (cachedDefaultOptions && optionCache.isFresh(initialInputValue)) {
          setDefaultOptions(cachedDefaultOptions);
          setIsLoading(false);
          return;
        }

        if (!propsLoadOptions) {
          setDefaultOptions([]);
          setIsLoading(false);
          return;
        }

        const request = (lastRequest.current = {});
        setIsLoading(true);
        optionCache
          .fetch(initialInputValue, (query) =>
            loadOptionsAsPromise(propsLoadOptions!, query)
          )
          .then((options) => {
            if (!mounted.current) return;
            if (request !== lastRequest.current) return;
            lastRequest.current = undefined;
            setDefaultOptions(options || []);
            setIsLoading(false);
          })
          .catch((error: unknown) => {
            if (!mounted.current) return;
            if (request !== lastRequest.current) return;
            lastRequest.current = undefined;
            setDefaultOptions(cachedDefaultOptions || []);
            setIsLoading(false);
            propsOnLoadOptionsError?.(error, initialInputValue);
          });
        return;
      }

      loadOptions(stateInputValue, (options) => {
        if (!mounted.current) return;
        setDefaultOptions(options || []);
        setIsLoading(!!lastRequest.current);
      });
    }
    // NOTE: this effect is designed to only run when the component mounts,
    // so we don't want to include any hook dependencies
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onInputChange = useCallback(
    (newValue: string, actionMeta: InputActionMeta) => {
      const inputValue = handleInputChange(
        newValue,
        actionMeta,
        propsOnInputChange
      );
      if (!inputValue) {
        lastRequest.current = undefined;
        setStateInputValue('');
        setLoadedInputValue('');
        setLoadedOptions([]);
        setIsLoading(false);
        setPassEmptyOptions(false);
        return;
      }
      if (cacheOptions && optionsCache[inputValue]) {
        setStateInputValue(inputValue);
        setLoadedInputValue(inputValue);
        setLoadedOptions(optionsCache[inputValue]);
        setIsLoading(false);
        setPassEmptyOptions(false);
        return;
      }

      if (optionCache) {
        const cachedEntry = optionCache.getEntry(inputValue);
        const cachedOptions = cachedEntry?.options;

        // Use a successful previous result immediately (also after a page
        // reload). A fresh entry means the value is unchanged since the last
        // load, so no new request is triggered.
        if (cachedOptions && optionCache.isFresh(inputValue)) {
          // A cached query is now the active source; ignore any slower
          // response from a previously triggered query.
          lastRequest.current = undefined;
          setStateInputValue(inputValue);
          setLoadedInputValue(inputValue);
          setLoadedOptions(cachedOptions);
          setIsLoading(false);
          setPassEmptyOptions(false);
          return;
        }

        if (cachedOptions) {
          // Stale entry: show the old results first, then revalidate.
          setStateInputValue(inputValue);
          setLoadedInputValue(inputValue);
          setLoadedOptions(cachedOptions);
          setIsLoading(true);
          setPassEmptyOptions(false);
        } else {
          setStateInputValue(inputValue);
          setIsLoading(true);
          setPassEmptyOptions(!loadedInputValue);
        }

        if (!propsLoadOptions) {
          lastRequest.current = undefined;
          setIsLoading(false);
          setLoadedInputValue(inputValue);
          setLoadedOptions([]);
          setPassEmptyOptions(false);
          return;
        }

        const request = (lastRequest.current = {});
        optionCache
          .fetch(inputValue, (query) =>
            loadOptionsAsPromise(propsLoadOptions!, query)
          )
          .then((options) => {
            if (!mounted.current) return;
            if (request !== lastRequest.current) return;
            lastRequest.current = undefined;
            setIsLoading(false);
            setLoadedInputValue(inputValue);
            setLoadedOptions(options || []);
            setPassEmptyOptions(false);
          })
          .catch((error: unknown) => {
            if (!mounted.current) return;
            if (request !== lastRequest.current) return;
            lastRequest.current = undefined;
            setIsLoading(false);
            // A failed attempt is never cached; keep the last good options
            // for this query when available instead of recording emptiness.
            setLoadedInputValue(inputValue);
            setLoadedOptions(cachedOptions || []);
            setPassEmptyOptions(false);
            propsOnLoadOptionsError?.(error, inputValue);
          });
        return;
      }

      const request = (lastRequest.current = {});
      setStateInputValue(inputValue);
      setIsLoading(true);
      setPassEmptyOptions(!loadedInputValue);
      loadOptions(inputValue, (options) => {
        if (!mounted) return;
        if (request !== lastRequest.current) return;
        lastRequest.current = undefined;
        setIsLoading(false);
        setLoadedInputValue(inputValue);
        setLoadedOptions(options || []);
        setPassEmptyOptions(false);
        setOptionsCache(
          options ? { ...optionsCache, [inputValue]: options } : optionsCache
        );
      });
    },
    [
      cacheOptions,
      optionCache,
      loadOptions,
      loadedInputValue,
      optionsCache,
      propsLoadOptions,
      propsOnInputChange,
      propsOnLoadOptionsError,
    ]
  );

  const options = passEmptyOptions
    ? []
    : stateInputValue && loadedInputValue
    ? loadedOptions
    : ((defaultOptions || []) as OptionsOrGroups<Option, Group>);

  return {
    ...restSelectProps,
    options,
    isLoading: isLoading || propsIsLoading,
    onInputChange,
    filterOption,
  };
}
