<script>
    // GroupHydrateHidden in Svelte.
    let picked = $state(['Atlas', 'Guide']);
</script>

<input data-k="atlas" type="checkbox" value="Atlas" bind:group={picked} />
<p data-k="model">{picked.join(',')}</p>
