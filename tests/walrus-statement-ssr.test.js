// @vitest-environment node
//
// The README's example, `count := count + 1` in its function and `left => …`
// derived from it, rendered on the server: the HTML the browser hydrates on
// (`walrus-statement.test.js`).
import { test, expect } from 'vitest';
import { render } from 'svelte/server';

import WalrusCounter from './fixtures/WalrusCounter.svelte';
import { SERVER_HTML } from './fixtures/walrus-counter-html.js';

test('the README’s example renders its count and what is left on the server', () => {
    expect(render(WalrusCounter).body).toBe(SERVER_HTML);
});
