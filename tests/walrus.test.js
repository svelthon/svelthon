import { test, expect, describe } from 'vitest';
import { mount, flushSync } from './mounted.js';
import Walrus from './fixtures/Walrus.svelte';
import DefinitionWalrus from './fixtures/DefinitionWalrus.svelte';
import WalrusUnbound from './fixtures/WalrusUnbound.svelte';

// A walrus in what a definition evaluates in the module, a default or a
// decorator, makes module state like any other: the page follows it.
test('a walrus in a default or a decorator makes state the page follows', () => {
    const target = document.body.appendChild(document.createElement('div'));
    mount(DefinitionWalrus, { target });
    flushSync();

    target.querySelector('button[data-k="add"]').click();
    flushSync();
    expect(target.querySelector('[data-k="seen"]').textContent).toBe('[1] [2] [3]');
});

// `onclick={() => (open = !open)}` is the commonest line in a Svelte template
// and has no short Python twin: a `lambda` holds an expression, and `open = not
// open` is a statement. `(open := not open)` is an expression — Python's own
// answer — and its own semantics are useless here, since PEP 572 binds in the
// enclosing function and a lambda is one. A template is not plain Python, so
// here it writes the component's name.
describe('a walrus in a handler', () => {
    const setup = () => {
        const target = document.body.appendChild(document.createElement('div'));
        mount(Walrus, { target });
        flushSync();

        return {
            read: (k) => target.querySelector(`p[data-k="${k}"]`).textContent,
            click: (k) => {
                target.querySelector(`button[data-k="${k}"]`).click();
                flushSync();
            }
        };
    };

    test('it writes the name, and the render follows', () => {
        const { read, click } = setup();

        expect(read('open')).toBe('False');
        click('toggle');
        expect(read('open')).toBe('True');
        click('toggle');
        expect(read('open')).toBe('False');
    });

    test('it reads the name it writes', () => {
        const { read, click } = setup();

        click('plus');
        click('plus');
        expect(read('count')).toBe('2');
    });

    test('a constant target', () => {
        const { read, click } = setup();

        click('plus');
        click('reset');
        expect(read('count')).toBe('0');
    });

    test('it closes over the block variable it was written beside', () => {
        const { read, click } = setup();

        click('tab-css');
        expect(read('tab')).toBe('css');
    });

    test('two in one expression', () => {
        const { read, click } = setup();

        click('tab-js');
        click('two');
        expect(read('picked')).toBe('js');
        expect(read('count')).toBe('2');
    });
});

// A name nothing binds, a typo, raises Python's `NameError` at the click, as
// Svelte's `() => (coutn = 4)` raises JavaScript's `ReferenceError`: it was
// written into the namespace, which no read finds, and the page said nothing.
test('a walrus in a handler raises NameError for a name nothing binds', () => {
    const target = document.body.appendChild(document.createElement('div'));
    const raised = [];
    const caught = (event) => {
        raised.push(String(event.error?.message ?? event.error));
        event.preventDefault();
    };

    mount(WalrusUnbound, { target });
    flushSync();
    window.addEventListener('error', caught);

    try {
        target.querySelector('button[data-k="typo"]').click();
        target.querySelector('button[data-k="count"]').click();
        flushSync();
    } finally {
        window.removeEventListener('error', caught);
    }

    expect([raised.length, target.querySelector('button[data-k="count"]').textContent]).toEqual([1, '1']);
    expect(raised[0]).toMatch(/^NameError: name 'coutn' is not defined \(.*WalrusUnbound\.svelte:5\)$/);
});
