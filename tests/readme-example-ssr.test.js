// @vitest-environment node
//
// The README's first example, `left => …` derived from `count` and a handler's
// `lambda` writing it, rendered on the server: the HTML the browser hydrates on
// (`readme-example.test.js`).
import { test, expect } from 'vitest';
import { render } from 'svelte/server';

import ReadmeExample from './fixtures/ReadmeExample.svelte';
import { SERVER_HTML } from './fixtures/readme-example-html.js';

test('the README’s example renders its count and what is left on the server', () => {
    expect(render(ReadmeExample).body).toBe(SERVER_HTML);
});
