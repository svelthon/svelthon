<script>
    // GroupSpreadValue in Svelte.
    let cleared = $state([]);
    let cleared_after = $state([]);
    let detail = $state([]);
    let absent = $state([]);
    const empty = { value: undefined };
    const present = { value: 'Guide' };
    const titled = { title: 'Guide' };

    const shown = (group) => group.map((item) => (item === undefined ? 'none' : String(item))).join('|');
</script>

<input data-k="cleared" type="checkbox" value="Atlas" {...empty} bind:group={cleared} />
<input data-k="cleared_after" type="checkbox" {...empty} value="Atlas" bind:group={cleared_after} />
<input data-k="detail" type="checkbox" value="Atlas" {...present} bind:group={detail} />
<input data-k="absent" type="checkbox" value="Atlas" {...titled} bind:group={absent} />
<output data-m="cleared">{shown(cleared)}</output>
<output data-m="cleared_after">{shown(cleared_after)}</output>
<output data-m="detail">{shown(detail)}</output>
<output data-m="absent">{shown(absent)}</output>
