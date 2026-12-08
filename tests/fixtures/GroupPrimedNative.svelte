<script>
    // GroupPrimed in Svelte.
    import { prime } from './prime-field.js';

    let before = $state([]);
    let after = $state([]);
    let plain = $state([]);
    let written = $state([]);
    let both_before = $state([]);
    let both_before_flag = $state(false);
    let both_after = $state([]);
    let both_after_flag = $state(false);
</script>

<input type="checkbox" value="Atlas" use:prime bind:group={before} data-k="before" />
<input type="checkbox" value="Guide" bind:group={after} use:prime data-k="after" />
<input type="checkbox" value="Cartes" bind:group={plain} data-k="plain" />
<input type="checkbox" value="Index" checked={true} bind:group={written} data-k="written" />
<input type="checkbox" value="Atlas" bind:checked={both_before_flag} use:prime bind:group={both_before} data-k="both_before" />
<input type="checkbox" value="Atlas" bind:checked={both_after_flag} bind:group={both_after} use:prime data-k="both_after" />
<output data-m="before">{before.join(',')}</output>
<output data-m="after">{after.join(',')}</output>
<output data-m="plain">{plain.join(',')}</output>
<output data-m="written">{written.join(',')}</output>
<output data-m="both_before">{both_before.join(',')}</output>
<output data-m="both_after">{both_after.join(',')}</output>
