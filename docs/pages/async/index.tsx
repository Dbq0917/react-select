import React, { Fragment } from 'react';
import Helmet from 'react-helmet';
import ExampleWrapper from '../../ExampleWrapper';
import md from '../../markdown/renderer';
import {
  AsyncCallbacks,
  AsyncMulti,
  AsyncPromises,
  AsyncSharedCache,
  DefaultOptions,
} from '../../examples';

export default function Async() {
  return (
    <Fragment>
      <Helmet>
        <title>Async - React Select</title>
        <meta name="description" content="The react-select Async Component." />
      </Helmet>
      {md`
    # Async
    Use the Async component to load options from a remote source as the user types.

    ~~~jsx
    import Async, { useAsync } from 'react-select/async';
    ~~~

    ## Loading Asynchronously

    The loadOptions prop allows users to either resolve from a callback...

    ${(
      <ExampleWrapper
        label="Callbacks"
        urlPath="docs/examples/AsyncCallbacks.tsx"
        raw={require('!!raw-loader!../../examples/AsyncCallbacks.tsx')}
      >
        <AsyncCallbacks />
      </ExampleWrapper>
    )}

    or resolve from a returned promise....

    ${(
      <ExampleWrapper
        label="Promises"
        urlPath="docs/examples/AsyncPromises.tsx"
        raw={require('!!raw-loader!../../examples/AsyncPromises.tsx')}
      >
        <AsyncPromises />
      </ExampleWrapper>
    )}

    ## Sharing the cache between dropdowns

    When several async selects on one page search the same words, pass the
    same OptionCache instance through the optionCache prop (a truthy
    cacheOptions already uses a process-wide shared cache). Results are shown
    from the cache immediately, including after re-entering the page thanks
    to per-query localStorage persistence; concurrent identical requests
    are coalesced into one backend call; failed requests are never stored;
    and corrupt or legacy cache entries are isolated or migrated per word
    so they never affect other searches.

    ${(
      <ExampleWrapper
        label="Shared cache (two search boxes)"
        urlPath="docs/examples/AsyncSharedCache.tsx"
        raw={require('!!raw-loader!../../examples/AsyncSharedCache.tsx')}
      >
        <AsyncSharedCache />
      </ExampleWrapper>
    )}

    ${(
      <ExampleWrapper
        label="Async MultiSelect"
        urlPath="docs/examples/AsyncMulti.tsx"
        raw={require('!!raw-loader!../../examples/AsyncMulti.tsx')}
      >
        <AsyncMulti />
      </ExampleWrapper>
    )}

    ## defaultOptions

    The defaultOptions prop determines "when" your remote request is initially fired. There are two valid values for this property. Providing an option array to this prop will populate the initial set of options used when opening the select, at which point the remote load only occurs when filtering the options (typing in the control). Providing the prop by itself (or with 'true') tells the control to immediately fire the remote request, described by your loadOptions, to get those initial values for the Select.

    ${(
      <ExampleWrapper
        label="Async with defaultOptions provided"
        urlPath="docs/examples/DefaultOptions.tsx"
        raw={require('!!raw-loader!../../examples/DefaultOptions.tsx')}
      >
        <DefaultOptions />
      </ExampleWrapper>
    )}

    ${(
      <ExampleWrapper
        label="Async with defaultOptions as true"
        urlPath="docs/examples/AsyncPromises.tsx"
        raw={require('!!raw-loader!../../examples/AsyncPromises.tsx')}
      >
        <AsyncPromises />
      </ExampleWrapper>
    )}
  `}
    </Fragment>
  );
}
