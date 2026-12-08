<script>
    // GroupBareValue in Svelte.
    const describe = (held) => (held.length === 0 ? 'empty' : held[0] === true ? 'bool:True' : `str:${held[0]}`);

    let bare = $state([]);
    let bare_chosen = $state([true]);
    let braced = $state([]);
    let braced_chosen = $state([true]);
    let text = $state([]);
</script>

<input data-k="bare" type="checkbox" value bind:group={bare} />
<input data-k="bare_chosen" type="checkbox" value bind:group={bare_chosen} />
<input data-k="braced" type="checkbox" value={true} bind:group={braced} />
<input data-k="braced_chosen" type="checkbox" value={true} bind:group={braced_chosen} />
<input data-k="text" type="checkbox" value="" bind:group={text} />
<output data-m="bare">{describe(bare)}</output>
<output data-m="bare_chosen">{describe(bare_chosen)}</output>
<output data-m="braced">{describe(braced)}</output>
<output data-m="braced_chosen">{describe(braced_chosen)}</output>
<output data-m="text">{describe(text)}</output>
