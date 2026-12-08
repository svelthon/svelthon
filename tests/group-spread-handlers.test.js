// A group listens among the element's handlers in the order they are written,
// as Svelte's own group does, beside a spread or not, a handler's modifiers
// kept: an `on:change` written before the binding reads the model before the
// click is written, and can stop it; one written after reads it written.
// Installed ahead of the spread's attachments, the group listened ahead of
// every handler. The witness is the same component in Svelte.
import { test, expect } from 'vitest';
import { mount, flushSync } from './mounted.js';
import GroupSpreadHandlers from './fixtures/GroupSpreadHandlers.svelte';
import GroupSpreadHandlersNative from './fixtures/GroupSpreadHandlersNative.svelte';

const KEYS = ['before', 'after', 'stopped', 'plain_before', 'plain_after'];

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

test('a group listens in the order its handlers are written, as in Svelte', async () => {
    const native = await clicked(GroupSpreadHandlersNative);

    expect(native).toEqual(['Atlas|0', 'Atlas|1', '', 'Atlas|0', 'Atlas|1']);
    expect(await clicked(GroupSpreadHandlers)).toEqual(native);
});
