<script>
    // The witness for GroupEffectChange, in Svelte.
    import { announce } from './group_announce.js';

    let form = $state({ selected: [] });
    let field = $state();
    let armed = $state(false);

    $effect(() => {
        if (armed && field) announce(field);
    });
</script>

<input type="checkbox" data-k="field" value="Atlas" bind:this={field} bind:group={form.selected} />
<button data-k="arm" onclick={() => (armed = true)}>Arm</button>
<button data-k="clear" onclick={() => (form = { selected: [] })}>Clear</button>
<p data-k="selected">{form.selected.join(',')}</p>
