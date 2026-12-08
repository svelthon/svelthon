<script>
    // GroupHydrateDefaults in Svelte.
    let plain = $state([]);
    let valued = $state([]);
    let unchecked = $state([]);
    let valued_spread = $state([]);
    let unchecked_spread = $state([]);
    let titled = $state([]);
</script>

<input data-k="plain" type="checkbox" value="Atlas" bind:group={plain} />
<input data-k="valued" type="checkbox" value="Atlas" defaultValue="atlas" bind:group={valued} />
<input data-k="unchecked" type="checkbox" value="Atlas" defaultChecked={false} bind:group={unchecked} />
<input data-k="valued_spread" type="checkbox" value="Atlas" {...{ defaultValue: 'atlas' }} bind:group={valued_spread} />
<input data-k="unchecked_spread" type="checkbox" value="Atlas" {...{ defaultChecked: false }} bind:group={unchecked_spread} />
<input data-k="titled" type="checkbox" value="Atlas" {...{ title: 'catalogue' }} bind:group={titled} />
<p data-k="model">{plain.join(',')}|{valued.join(',')}|{unchecked.join(',')}|{valued_spread.join(',')}|{unchecked_spread.join(',')}|{titled.join(',')}</p>
