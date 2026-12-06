// @vitest-environment node
//
// The README's counter, `count := count + 1` in its function, rendered on the
// server: the HTML the browser hydrates on (`walrus-statement.test.js`).
import { test, expect } from 'vitest';
import { render } from 'svelte/server';

import WalrusCounter from './fixtures/WalrusCounter.svelte';
import { SERVER_HTML } from './fixtures/walrus-counter-html.js';

test('the counter written with a walrus renders its count on the server', () => {
    expect(render(WalrusCounter).body).toBe(SERVER_HTML);
});
