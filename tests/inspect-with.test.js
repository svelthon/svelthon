import { test, expect, describe, beforeEach } from 'vitest';
import { mount, flushSync } from './mounted.js';
import InspectWith from './fixtures/InspectWith.svelte';
import { compile } from '../src/lib/compile.js';

// `$inspect(x).with(fn)` chains, and Python cannot spell it: `with` is a keyword
// and `with=` is not an argument name either. A keyword argument was the first
// answer and it costs a parser — `$inspect` is variadic, so pulling one named
// argument out of the list means splitting the source at depth zero. Putting the
// callable first needs no parsing: the split happens on the evaluated list, where
// position is reliable, and it is where Python puts a callable anyway —
// `map(fn, *iterables)`, `filter(fn, it)`, `reduce(fn, it)`.
describe('inspect_with', () => {
    beforeEach(() => {
        globalThis.__inspected = [];
    });

    const setup = () => {
        const target = document.body.appendChild(document.createElement('div'));
        mount(InspectWith, { target });
        flushSync();

        return () => {
            target.querySelector('button').click();
            flushSync();
        };
    };

    test('the callback replaces the logger, and runs on init', () => {
        setup();

        expect(globalThis.__inspected).toContain('init:0,hello');
    });

    // The trap this shape exists to avoid: reading the values once into a
    // variable puts them outside the tracking context, and the callback then
    // fires on init and never again.
    test('and again on every change, with the new values', () => {
        const bump = setup();

        bump();
        expect(globalThis.__inspected).toContain('update:1,hello');
    });

    test('the kind comes first, then the values in the order given', () => {
        const bump = setup();
        bump();

        expect(globalThis.__inspected.filter((one) => one.startsWith('init:'))).toEqual([
            'init:0,hello'
        ]);
        expect(globalThis.__inspected.filter((one) => one.startsWith('update:'))).toEqual([
            'update:1,hello'
        ]);
    });

    // Svelte calls the callback with the kind and every value; a Python function
    // that declares fewer parameters is trimmed rather than raising.
    test('a callback narrower than the call is trimmed, not broken', () => {
        setup();

        expect(globalThis.__inspected).toContain('trimmed:init');
    });

    test('two of them coexist, each with its own callback', () => {
        const bump = setup();
        bump();

        expect(globalThis.__inspected).toContain('update:1,hello');
        expect(globalThis.__inspected).toContain('trimmed:update');
    });
});

// The logger is the first argument, which a call by keywords alone or a starred
// one does not have: the compiler read the end of an argument that was not there
// and raised a JavaScript `TypeError` of its own. Refused at the line instead.
test('inspect_with without a logger first is refused at its line', () => {
    for (const call of ['inspect_with(**options)', 'inspect_with(*values)']) {
        let error;

        try {
            compile(`options = {}\nvalues = []\n${call}\n`, 'Probe', 'src/probe.svelte', {});
        } catch (thrown) {
            error = thrown;
        }

        expect(error?.message).toMatch(/`inspect_with` takes the function that logs first/);
        expect(error.start.line).toBe(3);
    }
});

// A backslash ending a line joins it to the next, as Python reads it, before
// the call's parenthesis or between its arguments: the first was refused as one
// sharing its line with another statement, the second as `invalid syntax`, the
// backslash and the comma taken for values. Each line keeps its number.
test('inspect_with and inspect joined over lines by a backslash compile, as the same call on one line does', () => {
    const calls = ['inspect_with(log \\\n    ,count)', 'inspect_with \\\n    (log, count)', 'inspect \\\n    (count)'];
    const compiled = calls.map((call) => compile(`count = 1\nlog = print\n${call}\ndoubled => count * 2\n`, 'Probe', 'src/probe.svelte', {}).script);

    expect(compiled.map((script) => [script.includes('$inspect('), script.includes('doubled = ')])).toEqual([
        [true, true],
        [true, true],
        [true, true]
    ]);

    // Only as the last character of its line: a comment after it is what
    // CPython refuses, `unexpected character after line continuation
    // character`, which the comment, cut before the backslash was read, hid.
    for (const call of ['inspect \\ # label\n    (count)', 'inspect_with(log \\ # label\n    , count)']) {
        expect(() => compile(`count = 1\nlog = print\n${call}\n`, 'Probe', 'src/probe.svelte', {})).toThrow(/SyntaxError/);
    }
});

// A `;` ending the line ends the statement, as Python reads `inspect(count);`:
// the call was refused as one sharing its line with another statement, a
// comment, a parenthesis on its own line or a backslash after it as well. One
// that does share it, `inspect(count); count = 2`, still is.
test('inspect and inspect_with ended by a semicolon compile, as the same call without it does', () => {
    const calls = ['inspect(count);', 'inspect_with(log, count);', 'inspect(count);  # note', 'inspect(\n    count\n);', 'inspect \\\n    (count);'];
    const compiled = calls.map((call) => compile(`count = 1\nlog = print\n${call}\ndoubled => count * 2\n`, 'Probe', 'src/probe.svelte', {}).script);

    expect(compiled.map((script) => [script.includes('$inspect('), script.includes('doubled = ')])).toEqual(calls.map(() => [true, true]));
    expect(() => compile('count = 1\ninspect(count); count = 2\n', 'Probe', 'src/probe.svelte', {})).toThrow(/inspect/);
});
