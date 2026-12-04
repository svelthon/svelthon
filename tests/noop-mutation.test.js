// **A call that writes is refused while rendering, whatever it changes**, as
// Svelte's `SvelteSet` and `SvelteMap` refuse it before they look since 5.59.2,
// `state_unsafe_mutation`, as its `$state` always did: adding a member a set
// holds, discarding one it lacks, clearing an empty one, a key set to the value
// it holds, by subscript or by an update of any spelling, `del` of a key it
// lacks, a key's `__hash__` adding a member its set holds, and the same calls on
// a JavaScript `Set` or `Map` the component holds, of this window or another,
// whatever Python holds in it. Svelthon let them pass while Svelte's
// collections wrote nothing for them, and Svelte now refuses them.
//
// A call that only looks writes nothing and passes, as a loop writing what
// changes makes no call in Svelte: `setdefault` of a key held, `pop` of one
// lacking, an update by nothing, a symmetric difference with nothing and an
// intersection keeping every member. The Python column and Svelte's say the
// same, row by row.
//
// Equal as Python shows it, though: `1.0` over `1`, `2` over `2.0` and `-0.0`
// over `0.0` are one number to JavaScript and two on the page, which kept the
// old one where the model held the new.
import { test, expect } from 'vitest';
import { mount, unmount, flushSync } from './mounted.js';
import { growth, timed } from './growth.js';
import NoopMutation from './fixtures/NoopMutation.svelte';
import NoopMutationNative from './fixtures/NoopMutationNative.svelte';
import SymmetricFill from './fixtures/SymmetricFill.svelte';
import TypedWrite from './fixtures/TypedWrite.svelte';
import IntersectOutside from './fixtures/IntersectOutside.svelte';
import { flags, keep_all } from './fixtures/intersect_outside.py';

const shown = (Component, kind) => {
    const target = document.body.appendChild(document.createElement('div'));

    try {
        mount(Component, { target, props: { kind } });
        flushSync();

        return target.querySelector('output').textContent;
    } catch (error) {
        return /state_unsafe_mutation/.test(String(error?.message ?? error)) ? 'refused' : String(error);
    }
};

test.for(
    ['Python', 'Svelte'].flatMap((language) =>
        [
            ['set symmetric empty', '1'],
            ['set intersection all', '1'],
            ['dict setdefault present', 'yes'],
            ['dict pop absent', 'absent'],
            ['dict update empty', 'yes'],
            ...[
                'set add present',
                'set discard absent',
                'set clear empty',
                'set add nested present',
                'dict update same',
                'dict setitem same',
                'dict update keywords',
                'dict update pairs',
                'dict mixed update',
                'dict setitem same float',
                'dict del absent',
                'js set add present',
                'js set delete absent',
                'js set clear empty',
                'js map set same',
                'js map delete absent',
                'js map clear empty',
                'frame set add present',
                'frame set delete absent',
                'frame map set same',
                ...['key', 'value'].flatMap((side) => ['float', 'big', 'null', 'object'].map((form) => `js map same ${side} ${form}`)),
                ...['list', 'dict', 'instance', 'function', 'key'].map((held) => `js map held same ${held}`),
                'js map new value float',
                'js map new key big',
                'js map held new list',
                'set add absent',
                'set symmetric swap',
                'set add nested absent',
                'dict setdefault absent',
                'dict setitem new value',
                'js set add absent',
                'js map set new',
                'frame set add absent',
                'list extend empty'
            ].map((kind) => [kind, 'refused'])
        ].map(([kind, expected]) => [language, kind, expected])
    )
)('%s: %s while rendering shows %s', ([language, kind, expected]) => {
    expect(shown(language === 'Python' ? NoopMutation : NoopMutationNative, kind)).toBe(expected);
});

// Telling a call that may add and remove both, `symmetric_difference_update`,
// costs nothing per member: the set was copied before each call and compared
// after, and a set filled one call at a time cost the square of its size.
// Measured as it grows (`growth`), as in `row-updates-linear.test.js`.
test('toggling the members of a set one call at a time is linear', () => {
    const filled = (n) => {
        const target = document.body.appendChild(document.createElement('div'));
        const instance = mount(SymmetricFill, { target, props: { n } });

        flushSync();

        const spent = timed(() => {
            target.querySelector('button').click();
            flushSync();
        });
        const shown = target.querySelector('p').textContent;

        unmount(instance);
        target.remove();

        return { spent, shown };
    };

    expect(filled(10000).shown).toBe('10000');
    expect(growth((n) => filled(n).spent)).toBeLessThan(8);
});

// The page shows what the model holds after each write, the witness being the
// model itself: a `SvelteMap` holds `1` and `1.0` as one number.
test.for(['float for int', 'int for float', 'negative zero', 'update float for int', 'mixed float for int'])(
    'a write of %s, the same number to JavaScript, repaints',
    (kind) => {
        const target = document.body.appendChild(document.createElement('div'));
        const instance = mount(TypedWrite, { target });
        flushSync();

        flushSync(() => instance.write(kind));

        expect(target.querySelector('output').textContent).toBe(instance.model());
        expect(target.querySelector('output').textContent).not.toBe('1 2.0 0.0 1');
    }
);

// Telling an `intersection_update` that keeps every member reads every member
// before the call, which only a write Svelte refuses needs: outside rendering
// the call is told as a change, as any call that may change the set is, and
// reads nothing before it. Read at every call, it cost 55 % more on 80,000
// members. Counted as the reads of the set's storage around the call, against
// the same call made while rendering, which makes them.
test('an intersection_update outside rendering reads no member before it', () => {
    const set = globalThis.__BRYTHON__.jsobj2pyobj(flags);
    const storeReads = (call) => {
        const values = Object.values;
        let read = 0;

        Object.values = (one) => {
            if (one === set.$store) read += 1;
            return values(one);
        };

        try {
            call();
        } finally {
            Object.values = values;
        }

        return read;
    };
    const target = document.body.appendChild(document.createElement('div'));
    const during = storeReads(() => {
        mount(IntersectOutside, { target, props: { during: true } });
        flushSync();
    });

    expect(target.querySelector('output').textContent).toBe('3');
    expect(during).toBeGreaterThan(0);
    expect(storeReads(() => expect(keep_all()).toBe(3))).toBe(0);
});
