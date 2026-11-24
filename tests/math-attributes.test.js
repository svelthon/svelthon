// MathML's attributes are text, as Svelte writes them: a fence's `open` is its
// delimiter. Svelthon read a name of HTML's boolean table there for Python's
// truth, by name and by spread: `open="["` was `true`, then `false` for the
// empty one. And an HTML element in a formula is HTML's, as the HTML parser
// makes it, under `mtext` or an SVG `foreignObject`: its `disabled` is Python's
// truth, where a button stayed disabled by an empty list once a `<math>` was
// anywhere above it. The witness is the same component in Svelte, and HTML's
// `open` stays a truth beside it.
import { test, expect } from 'vitest';
import { mount, flushSync } from './mounted.js';
import MathAttributes from './fixtures/MathAttributes.svelte';
import MathAttributesNative from './fixtures/MathAttributesNative.svelte';

const read = (Component) => {
    const target = document.body.appendChild(document.createElement('div'));
    const at = (k) => {
        const one = target.querySelector(`[data-k="${k}"]`);

        return [one.getAttribute('open'), one.open];
    };
    const disabled = (k) => target.querySelector(`[data-k="${k}"]`).disabled;
    const all = () => ({
        open: ['named', 'spread', 'called', 'details', 'annotated', 'unencoded', 'dynamicNamed', 'dynamicSpread'].map(at),
        disabled: ['mtext', 'mtextSpread', 'foreign', 'annotatedHtml'].map(disabled)
    });

    mount(Component, { target });
    flushSync();

    const first = all();

    target.querySelector('[data-k="empty"]').click();
    flushSync();

    return [first, all()];
};

test("a MathML element's attributes are text, an HTML element's open and disabled truths", () => {
    const python = read(MathAttributes);

    expect(python).toEqual(read(MathAttributesNative));
    // An annotation of MathML, its encoding said or not, is MathML's; one of
    // HTML is HTML's; and a `<svelte:element>` is of the namespace its
    // `xmlns` names, by name and by spread.
    expect(python.map(({ open, disabled }) => [open[1][0], open[4][0], open[5][0], open[6][0], open[7][0], ...disabled])).toEqual([
        ['[', '[', '[', '[', '[', true, true, true, true],
        ['', '', '', '', '', false, false, false, false]
    ]);
});
