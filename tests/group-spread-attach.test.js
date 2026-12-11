// An attachment a spread brings runs after the group's binding where the element
// holds no action, as Svelte shows its own group's model once the template is
// made, before the spread's attachments run: one ticking the control leaves the
// model as it was, and one filling the model ticks the control. Read by an
// action, after the spread's attachments, the tick was taken for the reader's
// click and filled the model. Each state read once the group's deferred work
// is done. The witness is the same component in Svelte.
import { test, expect } from 'vitest';
import { mount, flushSync } from './mounted.js';
import { createAttachmentKey } from 'svelte/attachments';
import GroupSpreadAttach from './fixtures/GroupSpreadAttach.svelte';
import GroupSpreadAttachNative from './fixtures/GroupSpreadAttachNative.svelte';
import { prime } from './fixtures/prime-field.js';

const KEYS = [
    'spread_early',
    'spread_late',
    'dict_early',
    'dict_late',
    'seeded',
    'appended',
    'cleared',
    'announced',
    'announced_late',
    'acted',
    'heard'
];

const settled = async () => {
    flushSync();
    await Promise.resolve();
    flushSync();
};

const run = async (Component) => {
    const target = document.body.appendChild(document.createElement('div'));
    const seen = () => KEYS.map((key) => [key, target.querySelector(`[data-k="${key}"]`).checked, target.querySelector(`[data-m="${key}"]`).textContent]);

    mount(Component, { target, props: { given: { [createAttachmentKey()]: prime } } });
    await settled();

    const first = seen();

    for (const key of KEYS) target.querySelector(`[data-k="${key}"]`).click();
    await settled();

    const clicked = seen();

    target.remove();
    return { first, clicked };
};

test('an attachment a spread brings runs after the group binds, as in Svelte', async () => {
    const native = await run(GroupSpreadAttachNative);

    expect(await run(GroupSpreadAttach)).toEqual(native);
    expect([native.first[0], native.first[4]]).toEqual([
        ['spread_early', true, ''],
        ['seeded', true, 'Atlas']
    ]);
});

// The group follows its model from its install, as Svelte's does: an
// attachment changing the list in place ticks or unticks the control, where
// shown again only for another list, it kept its state. And it listens from
// its install: the `change` an attachment sends fills the model, where
// listened to later it was lost. Beside an action of the author's, Svelte
// installs its group among the actions, after the spread's attachments, and
// shows its model over their tick, which read as the reader's filled it. And
// an `onchangecapture` beside the group hears the `change` an attachment
// sends, as Svelte installs it with the template, where an action of ours put
// it off.
test('a group follows and listens from its install, as in Svelte', async () => {
    const native = await run(GroupSpreadAttachNative);

    expect(native.first.slice(5)).toEqual([
        ['appended', true, 'Atlas'],
        ['cleared', false, ''],
        ['announced', true, 'Atlas'],
        ['announced_late', true, 'Atlas'],
        ['acted', false, ''],
        ['heard', true, 'heard|Atlas']
    ]);
    expect((await run(GroupSpreadAttach)).first.slice(5)).toEqual(native.first.slice(5));
});
