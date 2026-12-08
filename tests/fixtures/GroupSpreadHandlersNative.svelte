<script>
    // GroupSpreadHandlers in Svelte.
    let before = $state([]);
    let after = $state([]);
    let stopped = $state([]);
    let plain_before = $state([]);
    let plain_after = $state([]);
    let seen_before = $state('-');
    let seen_after = $state('-');
    let seen_plain_before = $state('-');
    let seen_plain_after = $state('-');
    const attrs = { title: 'Atlas' };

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
    const stop = (event) => event.stopImmediatePropagation();
</script>

<!-- svelte-ignore event_directive_deprecated -->
<input data-k="before" type="checkbox" value="Atlas" {...attrs} on:change={record_before} bind:group={before} />
<!-- svelte-ignore event_directive_deprecated -->
<input data-k="after" type="checkbox" value="Atlas" {...attrs} bind:group={after} on:change={record_after} />
<!-- svelte-ignore event_directive_deprecated -->
<input data-k="stopped" type="checkbox" value="Atlas" {...attrs} on:change={stop} bind:group={stopped} />
<!-- svelte-ignore event_directive_deprecated -->
<input data-k="plain_before" type="checkbox" value="Atlas" on:change|stopPropagation={record_plain_before} bind:group={plain_before} />
<!-- svelte-ignore event_directive_deprecated -->
<input data-k="plain_after" type="checkbox" value="Atlas" bind:group={plain_after} on:change={record_plain_after} />
<output data-m="before">{before.join(',')}|{seen_before}</output>
<output data-m="after">{after.join(',')}|{seen_after}</output>
<output data-m="stopped">{stopped.join(',')}</output>
<output data-m="plain_before">{plain_before.join(',')}|{seen_plain_before}</output>
<output data-m="plain_after">{plain_after.join(',')}|{seen_plain_after}</output>
