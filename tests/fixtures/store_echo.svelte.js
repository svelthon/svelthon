// Svelte's own state handed to a store, and effects that read the store's name
// or write it back as they read it.
import { flushSync } from 'svelte';
import { store } from './shared_rows.svelte.py';

export const model = $state({ count: 1 });

const counted = (body) => {
    let runs = 0;
    const stop = $effect.root(() => {
        $effect(() => {
            runs += 1;
            body();
        });
    });

    flushSync();

    return {
        runs: () => (flushSync(), runs),
        stop
    };
};

export const watch = () => counted(() => store.meta);

export const echo = () =>
    counted(() => {
        store.meta = store.meta;
    });
