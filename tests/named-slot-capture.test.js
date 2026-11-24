// A tag the pass reads once (`capture`), a `<svelte:element>` whose name is
// read as it renders, a `<svelte:component>`, a component a name is reassigned
// to, given to a component's named slot, `slot="tools"`: what it reads is
// declared in the scope around the component, whose function the slot is, and
// the tag goes there as it is written, its `slot` kept. The declaration beside
// the tag, Svelte put it in the default slot's function and the tag in the
// named one's, which read a name never declared there, `SvelthonChild0 is not
// defined`, on the server and in the browser alike.
import { test, expect } from 'vitest';
import { mount, flushSync } from './mounted.js';
import NamedSlotChildren from './fixtures/NamedSlotChildren.svelte';
import NamedSlotSelf from './fixtures/NamedSlotSelf.svelte';

const slots = (target) => (k) => {
    const one = target.querySelector(`[data-k="${k}"]`);

    return [one.querySelector('header').textContent.trim(), one.querySelector('main').textContent.trim()];
};

test('a tag read once goes to the named slot it is given, as it is written', () => {
    const target = document.body.appendChild(document.createElement('div'));

    mount(NamedSlotChildren, { target });
    flushSync();

    expect(['element', 'component', 'alias', 'unquoted', 'prop', 'literal'].map(slots(target))).toEqual([
        ['dynamic', 'default fallback'],
        ['widget', 'default fallback'],
        ['widget', 'default fallback'],
        ['widget', 'default fallback'],
        ['widget', 'default fallback'],
        ['widget', 'default fallback']
    ]);

    // A component handed its `slot` as Svelte hands it, an element keeping
    // its own, as Svelte keeps it, and one under a custom element too, which
    // the shadow root's slot reads.
    const received = (k) => target.querySelector(`[data-k="${k}"] header button`).dataset.received;
    const element = target.querySelector('[data-k="element"] header button');
    const shadow = target.querySelector('[data-k="shadow"] tool-shell > button');

    expect([received('prop'), received('literal'), element.getAttribute('slot'), shadow?.getAttribute('slot'), shadow?.textContent]).toEqual([
        'tools',
        'tools "compact"',
        'tools',
        'tools',
        'shadow'
    ]);

    // A name the default slot declares is not the named slot's, which reads
    // the one around the component: declared beside it, Svelte read it from
    // the other slot's function, `__brycomp_expr_1_memo is not defined`.
    const tags = (k) => ['header', 'main'].map((one) => target.querySelector(`[data-k="${k}"] ${one} > *`).localName);

    expect([slots(target)('rune'), tags('rune'), slots(target)('runeText')]).toEqual([
        ['button', 'em'],
        ['button', 'em'],
        ['button', 'em']
    ]);
});

// And `<svelte:self>`'s, which takes no `<svelte:fragment>`.
test("a tag read once goes to the named slot of <svelte:self>", () => {
    const target = document.body.appendChild(document.createElement('div'));

    mount(NamedSlotSelf, { target });
    flushSync();

    expect(slots(target)('self')).toEqual(['widget', 'default fallback']);
});
