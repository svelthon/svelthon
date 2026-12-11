<script>
    // GroupSpreadHandlers in Svelte.
    let before = $state([]);
    let after = $state([]);
    let stopped = $state([]);
    let plain_before = $state([]);
    let plain_after = $state([]);
    let checked_group = $state([]);
    let ticked = $state(false);
    let seen_before = $state('-');
    let seen_after = $state('-');
    let seen_plain_before = $state('-');
    let seen_plain_after = $state('-');
    let seen_ticked = $state('-');
    let late = $state([]);
    let seen_late = $state('-');
    let enabled = $state(false);
    const attrs = { title: 'Atlas' };
    const stop_late = (event) => {
        seen_late = String(late.length);
        event.stopImmediatePropagation();
    };
    const late_handlers = $derived(enabled ? { onchangecapture: stop_late } : {});

    const record_before = () => {
        seen_before = String(before.length);
    };
    const record_after = () => {
        seen_after = String(after.length);
    };
    const record_plain_before = () => {
        seen_plain_before = String(plain_before.length);
    };
    const record_plain_after = () => {
        seen_plain_after = String(plain_after.length);
    };
    const record_ticked = () => {
        seen_ticked = ticked ? 'yes' : 'no';
    };
    const stop = (event) => event.stopImmediatePropagation();
</script>

<input data-k="before" type="checkbox" value="Atlas" {...attrs} onchange={record_before} bind:group={before} />
<input data-k="after" type="checkbox" value="Atlas" {...attrs} bind:group={after} onchangecapture={record_after} />
<input data-k="stopped" type="checkbox" value="Atlas" {...attrs} onchangecapture={stop} bind:group={stopped} />
<input data-k="plain_before" type="checkbox" value="Atlas" onchange={record_plain_before} bind:group={plain_before} />
<input data-k="plain_after" type="checkbox" value="Atlas" bind:group={plain_after} onchangecapture={record_plain_after} />
<input data-k="ticked" type="checkbox" value="Atlas" bind:checked={ticked} onchange={record_ticked} bind:group={checked_group} />
<button data-enable onclick={() => (enabled = true)}>enable</button>
<input data-k="late" type="checkbox" value="Atlas" {...late_handlers} bind:group={late} />
<output data-m="before">{before.join(',')}|{seen_before}</output>
<output data-m="after">{after.join(',')}|{seen_after}</output>
<output data-m="stopped">{stopped.join(',')}</output>
<output data-m="plain_before">{plain_before.join(',')}|{seen_plain_before}</output>
<output data-m="plain_after">{plain_after.join(',')}|{seen_plain_after}</output>
<output data-m="ticked">{checked_group.join(',')}|{seen_ticked}</output>
<output data-m="late">{late.join(',')}|{seen_late}</output>
