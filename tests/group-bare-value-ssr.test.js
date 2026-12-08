// @vitest-environment node
//
// The server half of `group-bare-value.test.js`: a box whose `value` is written
// bare, which is `True`, is checked in a model holding `True`, as Svelte's
// server checks it. Taken for no value, it was served unticked.
import { test, expect } from 'vitest';
import { render } from 'svelte/server';
import GroupBareValue from './fixtures/GroupBareValue.svelte';
import GroupBareValueNative from './fixtures/GroupBareValueNative.svelte';

const boxes = (Component) =>
    [...render(Component).body.matchAll(/<input[^>]*>/g)].map(([tag]) => [tag.match(/data-k="([^"]*)"/)[1], /\schecked(=|\s|\/|>)/.test(tag)]);

test('a box whose value is written bare renders on a server as Svelte’s', () => {
    expect(boxes(GroupBareValueNative)).toEqual([
        ['bare', false],
        ['bare_chosen', true],
        ['braced', false],
        ['braced_chosen', true],
        ['text', false]
    ]);
    expect(boxes(GroupBareValue)).toEqual(boxes(GroupBareValueNative));
});
