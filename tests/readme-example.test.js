// The README's first example: state, `left => …` derived from it, a handler's
// `lambda` writing it with `:=`, and an `{#if}`.
import { test, expect, vi } from 'vitest';
import { hydrate, flushSync, unmount } from 'svelte';
import { mount } from './mounted.js';
import ReadmeExample from './fixtures/ReadmeExample.svelte';
import { SERVER_HTML } from './fixtures/readme-example-html.js';

const click = (target) => {
    target.querySelector('button').click();
    flushSync();
};

// Hydrated on what the server rendered, selling at each click, the derived
// following, sold out at the tenth; and two of it selling each for itself.
test('the README’s example sells, hydrated and mounted twice', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const target = document.body.appendChild(document.createElement('div'));

    target.innerHTML = SERVER_HTML;

    const first = target.querySelector('p');
    const app = hydrate(ReadmeExample, { target });

    flushSync();
    warn.mockRestore();

    const kept = target.querySelector('p') === first;
    const said = [target.querySelector('p').textContent];

    click(target);
    said.push(target.querySelector('p').textContent);
    for (let n = 0; n < 9; n++) click(target);
    said.push(target.querySelector('p').textContent, target.querySelector('button'));

    expect([kept, said]).toEqual([true, ['0 sold, 10 left', '1 sold, 9 left', 'Sold out', null]]);
    unmount(app);

    const [one, two] = [0, 1].map(() => {
        const at = document.body.appendChild(document.createElement('div'));

        mount(ReadmeExample, { target: at });
        flushSync();
        return at;
    });

    click(one);
    click(one);
    click(two);
    expect([one, two].map((at) => at.querySelector('p').textContent)).toEqual(['2 sold, 8 left', '1 sold, 9 left']);
});
