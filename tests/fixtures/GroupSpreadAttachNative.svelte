<script>
    // GroupSpreadAttach in Svelte.
    import { untrack } from 'svelte';
    import { prime, announce, createAttachmentKey } from './prime-field.js';

    let { given } = $props();
    let spread_early = $state([]);
    let spread_late = $state([]);
    let dict_early = $state([]);
    let dict_late = $state([]);
    let seeded = $state([]);
    let appended = $state([]);
    let cleared = $state(['Atlas']);
    let announced = $state([]);
    let announced_late = $state([]);
    let acted = $state([]);
    let heard_group = $state([]);
    let heard = $state('-');
    const hear = () => {
        heard = 'heard';
    };
    const local = { [createAttachmentKey()]: prime };
    const seeding = {
        [createAttachmentKey()]: () => {
            seeded = ['Atlas'];
        }
    };
    const appending = { [createAttachmentKey()]: () => untrack(() => appended.push('Atlas')) };
    const clearing = { [createAttachmentKey()]: () => untrack(() => cleared.splice(0)) };
    const announcing = { [createAttachmentKey()]: announce };

    function noop() {}
</script>

<input data-k="spread_early" type="checkbox" value="Atlas" {...given} bind:group={spread_early} />
<input data-k="spread_late" type="checkbox" value="Atlas" bind:group={spread_late} {...given} />
<input data-k="dict_early" type="checkbox" value="Atlas" {...local} bind:group={dict_early} />
<input data-k="dict_late" type="checkbox" value="Atlas" bind:group={dict_late} {...local} />
<input data-k="seeded" type="checkbox" value="Atlas" {...seeding} bind:group={seeded} />
<input data-k="appended" type="checkbox" value="Atlas" {...appending} bind:group={appended} />
<input data-k="cleared" type="checkbox" value="Atlas" {...clearing} bind:group={cleared} />
<input data-k="announced" type="checkbox" value="Atlas" {...announcing} bind:group={announced} />
<input data-k="announced_late" type="checkbox" value="Atlas" bind:group={announced_late} {...announcing} />
<input data-k="acted" type="checkbox" value="Atlas" {...local} use:noop bind:group={acted} />
<!-- svelte-ignore event_directive_deprecated -->
<input data-k="heard" type="checkbox" value="Atlas" {...announcing} on:change={hear} bind:group={heard_group} />
<output data-m="spread_early">{spread_early.join(',')}</output>
<output data-m="spread_late">{spread_late.join(',')}</output>
<output data-m="dict_early">{dict_early.join(',')}</output>
<output data-m="dict_late">{dict_late.join(',')}</output>
<output data-m="seeded">{seeded.join(',')}</output>
<output data-m="appended">{appended.join(',')}</output>
<output data-m="cleared">{cleared.join(',')}</output>
<output data-m="announced">{announced.join(',')}</output>
<output data-m="announced_late">{announced_late.join(',')}</output>
<output data-m="acted">{acted.join(',')}</output>
<output data-m="heard">{heard}|{heard_group.join(',')}</output>
