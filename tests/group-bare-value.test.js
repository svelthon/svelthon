// A `value` written bare is `true`, as Svelte reads it: a box holding it ticks
// a model holding `True` and its click writes `True`. Taken for no value, its
// click wrote the browser's `""`, and a model holding `True` showed it unticked.
// The witness is the same component in Svelte.
import { test, expect } from 'vitest';
import { mount, flushSync } from './mounted.js';
import GroupBareValue from './fixtures/GroupBareValue.svelte';
import GroupBareValueNative from './fixtures/GroupBareValueNative.svelte';

const KEYS = ['bare', 'bare_chosen', 'braced', 'braced_chosen', 'text'];

const run = (Component) => {
    const target = document.body.appendChild(document.createElement('div'));
    const seen = () =>
        KEYS.map((key) => [key, target.querySelector(`[data-k="${key}"]`).checked, target.querySelector(`[data-m="${key}"]`).textContent]);

    mount(Component, { target });
    flushSync();

    const first = seen();

    for (const key of KEYS) target.querySelector(`[data-k="${key}"]`).click();
    flushSync();

    const clicked = seen();

    target.remove();
    return { first, clicked };
};

test('a value written bare stands for True in a group, as in Svelte', () => {
    const native = run(GroupBareValueNative);

    expect(run(GroupBareValue)).toEqual(native);
    expect([native.first[1], native.clicked[0]]).toEqual([
        ['bare_chosen', true, 'bool:True'],
        ['bare', true, 'bool:True']
    ]);
});
