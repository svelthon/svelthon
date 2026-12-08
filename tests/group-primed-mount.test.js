// A fresh mount shows a group's model, whatever an action did to the control
// before the group took it: Svelte's group takes the control over the model
// only as it hydrates, the reader's click before the script ran. Taken for
// that click at a mount, a field's action ticking its option filled the model,
// and the first click unticked it, a box `bind:checked` also binds among them.
// And a control stands for the choice its tag declares, whatever an action
// writes in its `value`: read off the node, a declared `"Atlas"` was unticked
// in a model holding it, and its click wrote `"Guide"`. And an attachment
// ticking it runs after the group's binding when the element holds no action,
// as Svelte binds it once the template is made: run before, wherever it was
// written, the box it ticked was unticked again. The witness is the same
// component in Svelte.
import { test, expect } from 'vitest';
import { mount, flushSync } from './mounted.js';
import GroupPrimed from './fixtures/GroupPrimed.svelte';
import GroupPrimedNative from './fixtures/GroupPrimedNative.svelte';

const KEYS = [
    'before', 'after', 'plain', 'written', 'both_before', 'both_after',
    'relabeled', 'relabeled_braced', 'relabeled_chosen', 'relabeled_braced_chosen',
    'attached_before', 'attached_after', 'attached_both', 'attached_used', 'attached_radio', 'attached_short'
];

const run = (Component) => {
    const target = document.body.appendChild(document.createElement('div'));
    const seen = () =>
        KEYS.map((key) => {
            const input = target.querySelector(`[data-k="${key}"]`);

            return [key, input.checked, input.defaultChecked, target.querySelector(`[data-m="${key}"]`).textContent];
        });

    mount(Component, { target });
    flushSync();

    const first = seen();

    for (const key of KEYS) target.querySelector(`[data-k="${key}"]`).click();
    flushSync();

    const clicked = seen();

    target.remove();
    return { first, clicked };
};

test("a fresh mount shows a group's model over what an action did to its control, as in Svelte", () => {
    const native = run(GroupPrimedNative);

    expect(run(GroupPrimed)).toEqual(native);
    expect(native.first[0]).toEqual(['before', false, false, '']);
    expect([native.first[8], native.clicked[6]]).toEqual([
        ['relabeled_chosen', true, false, 'Atlas'],
        ['relabeled', true, false, 'Atlas']
    ]);
});
