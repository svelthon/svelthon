<script>
    // GroupHydrateDefaults in Svelte.
    let plain = $state([]);
    let valued = $state([]);
    let unchecked = $state([]);
    let valued_spread = $state([]);
    let unchecked_spread = $state([]);
    let titled = $state([]);
    let acted = $state([]);
    let flag = $state(false);
    let both = $state([]);

    function noop() {}
</script>

<input data-k="plain" type="checkbox" value="Atlas" bind:group={plain} />
<input data-k="valued" type="checkbox" value="Atlas" defaultValue="atlas" bind:group={valued} />
<input data-k="unchecked" type="checkbox" value="Atlas" defaultChecked={false} bind:group={unchecked} />
<input data-k="valued_spread" type="checkbox" value="Atlas" {...{ defaultValue: 'atlas' }} bind:group={valued_spread} />
<input data-k="unchecked_spread" type="checkbox" value="Atlas" {...{ defaultChecked: false }} bind:group={unchecked_spread} />
<input data-k="titled" type="checkbox" value="Atlas" {...{ title: 'catalogue' }} bind:group={titled} />
<input data-k="acted" type="checkbox" value="Atlas" use:noop bind:group={acted} />
<input data-k="both" type="checkbox" value="Atlas" bind:checked={flag} bind:group={both} />
<p data-k="model">{plain.join(',')}|{valued.join(',')}|{unchecked.join(',')}|{valued_spread.join(',')}|{unchecked_spread.join(',')}|{titled.join(',')}|{acted.join(',')}|{flag}|{both.join(',')}</p>
