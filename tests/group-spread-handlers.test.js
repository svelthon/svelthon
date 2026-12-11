// A group listens among the element's handlers as Svelte's own group does,
// beside a spread or not: an `onchangecapture` reads the model before the click
// is written, and can stop it; an `onchange`, which Svelte delegates, reads it
// written, and the boolean of a `bind:checked` beside it too. The witness is the
// same component in Svelte.
import { test, expect } from 'vitest';
import { mount, flushSync } from './mounted.js';
import GroupSpreadHandlers from './fixtures/GroupSpreadHandlers.svelte';
import GroupSpreadHandlersNative from './fixtures/GroupSpreadHandlersNative.svelte';

const KEYS = ['before', 'after', 'stopped', 'plain_before', 'plain_after', 'ticked'];

const settled = async () => {
    flushSync();
    await Promise.resolve();
    flushSync();
};

const clicked = async (Component) => {
    const target = document.body.appendChild(document.createElement('div'));

    mount(Component, { target });
    await settled();

    for (const key of KEYS) target.querySelector(`[data-k="${key}"]`).click();
    await settled();

    const seen = KEYS.map((key) => target.querySelector(`[data-m="${key}"]`).textContent);

    target.remove();
    return seen;
};

test('a group listens among its handlers as in Svelte', async () => {
    const native = await clicked(GroupSpreadHandlersNative);

    expect(native).toEqual(['Atlas|1', 'Atlas|0', '', 'Atlas|1', 'Atlas|0', 'Atlas|yes']);
    expect(await clicked(GroupSpreadHandlers)).toEqual(native);
});
