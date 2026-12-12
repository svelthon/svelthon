// **An option whose value comes from a spread is selected as one whose value is
// written by name**, as in Svelte. The spread handed the option the Python value
// itself while the binding compared JavaScript's: an option holding the model's
// plain `0.5` showed unselected, and so did a NaN and an instance of a
// subclass, in a single select as in a multiple one.
import { test, expect } from 'vitest';
import { mount, flushSync } from './mounted.js';
import OptionSpread from './fixtures/OptionSpread.svelte';
import OptionSpreadNative from './fixtures/OptionSpreadNative.svelte';
import SelectAttachment from './fixtures/SelectAttachment.svelte';
import SelectAttachmentNative from './fixtures/SelectAttachmentNative.svelte';
import SelectListAttachment from './fixtures/SelectListAttachment.svelte';
import SelectListAttachmentNative from './fixtures/SelectListAttachmentNative.svelte';

const KINDS = ['float', 'int', 'str', 'nan', 'price', 'count', 'label'];

test.for(
    ['Python', 'Svelte'].flatMap((language) =>
        [false, true].flatMap((many) => KINDS.map((kind) => [language, many ? 'multiple' : 'single', kind, many]))
    )
)('%s: a %s select over a spread %s option shows it selected', ([language, , kind, many]) => {
    const Component = language === 'Python' ? OptionSpread : OptionSpreadNative;
    const target = document.body.appendChild(document.createElement('div'));

    mount(Component, { target, props: { kind, many } });
    flushSync();

    expect(target.querySelector('option').selected).toBe(true);
});

// A select a spread may make multiple keeps the choice an attachment of that
// spread announces as it runs, as Svelte's does: the action that registered it
// made Svelte install the binding after the attachment, whose `change` was
// lost, and the select went back to the model's first value. And an option
// holding a list is written as the list itself, whichever comes first of the
// spread and the binding: written before the select was registered, it was
// taken for a multiple select's choices, copied, and no option held the copy.
test('a spread select keeps the change its attachment announces, as Svelte does', async () => {
    const seen = async (component, keys) => {
        const target = document.body.appendChild(document.createElement('div'));

        mount(component, { target });
        flushSync();
        await Promise.resolve();
        flushSync();

        const read = keys.flatMap((k) => [target.querySelector(`select[data-k="${k}"]`).selectedIndex, target.querySelector(`p[data-m="${k}"]`).textContent]);

        target.remove();
        return read;
    };
    const scalar = ['early', 'later'];
    const list = ['early', 'later', 'reversed'];

    expect(await seen(SelectAttachment, scalar)).toEqual([1, 'Beta', 1, 'Beta']);
    expect(await seen(SelectAttachment, scalar)).toEqual(await seen(SelectAttachmentNative, scalar));
    expect(await seen(SelectListAttachment, list)).toEqual([1, 'same', 1, 'same', 1, 'same']);
    expect(await seen(SelectListAttachment, list)).toEqual(await seen(SelectListAttachmentNative, list));
});
