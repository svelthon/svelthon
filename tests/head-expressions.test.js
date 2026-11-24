// A `<svelte:head>` reads an expression as the body does. Svelte compiles the
// head before the declarations of the markup, and read there the derived the
// pass holds an expression in as the derived itself: the title of a page was
// `[object Object] · Étymobio` once it ran in the browser, and so was a
// `<meta>`'s content, where the server had rendered them right.
import { test, expect } from 'vitest';
import { mount, flushSync } from './mounted.js';
import HeadExpressions from './fixtures/HeadExpressions.svelte';

test('a <svelte:head> reads its expressions, a title and attributes, and again when they change', () => {
    const target = document.body.appendChild(document.createElement('div'));
    // And a spread a call makes, last of several: held in a derived too, the
    // element was handed the derived, `Cannot convert a Symbol value to a string`.
    const content = (name) => document.head.querySelector(`meta[name="${name}"]`)?.content;
    const read = () => [
        document.title,
        ...['description', 'keywords', 'called', 'twice', 'element'].map(content),
        target.querySelector('h1').textContent
    ];

    mount(HeadExpressions, { target });
    flushSync();

    const first = read();

    target.querySelector('button').click();
    flushSync();

    expect([first, read()]).toEqual([
        ['cyto- · Étymobio', 'cyto-', 'cyto-', 'cyto-', 'cyto-', 'cyto-', 'cyto-'],
        ['neuro- · Étymobio', 'neuro-', 'neuro-', 'neuro-', 'neuro-', 'neuro-', 'neuro-']
    ]);
});
