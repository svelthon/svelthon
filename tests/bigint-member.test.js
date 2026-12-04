// **Adding a large int a set holds already is a write like any other**, refused
// while the template renders, as a `SvelteSet` adding a `BigInt` it holds
// refuses it since Svelte 5.59.2 in runes mode, `state_unsafe_mutation`.
// A large int is a JavaScript `bigint`, which the watch once took for a value it
// could not tell about; that it tells nobody outside a render is Bryntime's to
// test (`writes-while-rendering.test.js`).
import { test, expect } from 'vitest';
import { mount, flushSync } from './mounted.js';
import BigIntMember from './fixtures/BigIntMember.svelte';
import BigIntMemberNative from './fixtures/BigIntMemberNative.svelte';

const shown = (Component) => {
    const target = document.body.appendChild(document.createElement('div'));

    try {
        mount(Component, { target });
        flushSync();

        return target.querySelector('output').textContent;
    } catch (error) {
        return /state_unsafe_mutation/.test(String(error?.message ?? error)) ? 'refused' : String(error);
    }
};

test.for([
    ['Python', BigIntMember],
    ['Svelte', BigIntMemberNative]
])('%s: adding a large int a set holds while rendering is refused', ([, Component]) => {
    expect(shown(Component)).toBe('refused');
});
