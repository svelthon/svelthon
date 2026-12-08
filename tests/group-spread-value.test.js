// A value a spread takes away leaves a group's control none, `None`, as Svelte's
// merge leaves its `__value` undefined: read back from the tag,
// `{**{"value": None}}` after `value="Atlas"` still chose `"Atlas"`. Each state
// read once the group's deferred work is done. The witness is the same
// component in Svelte.
import { test, expect } from 'vitest';
import { mount, flushSync } from './mounted.js';
import GroupSpreadValue from './fixtures/GroupSpreadValue.svelte';
import GroupSpreadValueNative from './fixtures/GroupSpreadValueNative.svelte';

const KEYS = ['cleared', 'cleared_after', 'detail', 'absent'];

const settled = async () => {
    flushSync();
    await Promise.resolve();
    flushSync();
};

const run = async (Component) => {
    const target = document.body.appendChild(document.createElement('div'));
    const seen = () => KEYS.map((key) => [key, target.querySelector(`[data-k="${key}"]`).checked, target.querySelector(`[data-m="${key}"]`).textContent]);

    mount(Component, { target });
    await settled();

    const first = seen();

    for (const key of KEYS) target.querySelector(`[data-k="${key}"]`).click();
    await settled();

    const clicked = seen();

    target.remove();
    return { first, clicked };
};

test('a value a spread takes away leaves a group its None, as in Svelte', async () => {
    const native = await run(GroupSpreadValueNative);

    expect(await run(GroupSpreadValue)).toEqual(native);
    expect(native.clicked[0]).toEqual(['cleared', true, 'none']);
});
