import React from 'react';

import AsyncSelect, { OptionCache } from 'react-select/async';
import { ColourOption, colourOptions } from '../data';

const searchOptions = (inputValue: string) =>
  new Promise<ColourOption[]>((resolve) => {
    setTimeout(() => {
      resolve(
        colourOptions.filter((option) =>
          option.label.toLowerCase().includes(inputValue.toLowerCase())
        )
      );
    }, 600);
  });

// A single cache instance shared by both search boxes. It reuses cached
// results and in-flight requests for the same word and persists successful
// results in localStorage so the options are available immediately when
// the page is opened again.
const sharedOptionCache = new OptionCache<ColourOption>({
  namespace: 'react-select-docs-shared-async',
});

export default () => (
  <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
    <div style={{ flex: '1 1 240px' }}>
      <AsyncSelect
        cacheOptions
        optionCache={sharedOptionCache}
        loadOptions={searchOptions}
        placeholder="Search customers…"
      />
    </div>
    <div style={{ flex: '1 1 240px' }}>
      <AsyncSelect
        cacheOptions
        optionCache={sharedOptionCache}
        loadOptions={searchOptions}
        placeholder="Search tickets…"
      />
    </div>
  </div>
);
