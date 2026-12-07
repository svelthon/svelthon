// An action's effect reads the states its value holds at its top as Svelte's
// `deep_read_state` reads them, each property once: read twice, a getter that
// hands a state and then nothing left the state unread, and the action missed
// the `update` the state's change called for. The witness is the same child in
// Svelte.
import { test, expect } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import DraftPanel from './fixtures/DraftPanel.svelte';
import DraftAction from './fixtures/DraftAction.svelte';
import DraftActionNative from './fixtures/DraftActionNative.svelte';

const observe = (Child, mode) => {
    const trace = [];
    const log = (message) => trace.push(message);
    const renderDraft = () => {
        log('install');
        return { update: () => log('update') };
    };
    const target = document.body.appendChild(document.createElement('main'));
    const panel = mount(DraftPanel, { target, props: { Child, renderDraft, log, mode } });

    flushSync();

    const initial = trace.splice(0);

    target.querySelector('button').click();
    flushSync();

    const after = trace.splice(0);

    unmount(panel);
    target.remove();

    return { initial, after };
};

test.for([['stable'], ['fresh']])("an action reads its value's states as Svelte does, a getter %s", ([mode]) => {
    expect(observe(DraftAction, mode)).toEqual(observe(DraftActionNative, mode));
});
