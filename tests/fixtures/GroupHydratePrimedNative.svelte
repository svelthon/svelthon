<script>
    // GroupHydratePrimed in Svelte.
    import { prime } from './prime-field.js';

    let early = $state([]);
    let late = $state([]);
    let valued_early = $state([]);
    let both_early = $state([]);
    let both_early_flag = $state(false);
    let radio_early = $state('');
    let radio_late = $state('');
</script>

<input data-k="early" type="checkbox" value="Atlas" use:prime bind:group={early} />
<input data-k="late" type="checkbox" value="Atlas" bind:group={late} use:prime />
<input data-k="valued_early" type="checkbox" value="Atlas" defaultValue="atlas" use:prime bind:group={valued_early} />
<input data-k="both_early" type="checkbox" value="Atlas" bind:checked={both_early_flag} use:prime bind:group={both_early} />
<input data-k="radio_early" type="radio" name="radio_early" value="Atlas" use:prime bind:group={radio_early} />
<input data-k="radio_late" type="radio" name="radio_late" value="Atlas" bind:group={radio_late} use:prime />
<p data-k="model">{early.join(',')}|{late.join(',')}|{valued_early.join(',')}|{both_early.join(',')}|{radio_early}|{radio_late}</p>
