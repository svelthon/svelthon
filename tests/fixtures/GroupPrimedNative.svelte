<script>
    // GroupPrimed in Svelte.
    import { prime, relabel } from './prime-field.js';

    let before = $state([]);
    let after = $state([]);
    let plain = $state([]);
    let written = $state([]);
    let both_before = $state([]);
    let both_before_flag = $state(false);
    let both_after = $state([]);
    let both_after_flag = $state(false);
    let relabeled = $state([]);
    let relabeled_braced = $state([]);
    let relabeled_chosen = $state(['Atlas']);
    let relabeled_braced_chosen = $state(['Atlas']);
    let attached_before = $state([]);
    let attached_after = $state([]);
    let attached_both = $state([]);
    let attached_both_flag = $state(false);
    let attached_used = $state([]);
    let attached_radio = $state('');
    let group = $state([]);
</script>

<input type="checkbox" value="Atlas" use:prime bind:group={before} data-k="before" />
<input type="checkbox" value="Guide" bind:group={after} use:prime data-k="after" />
<input type="checkbox" value="Cartes" bind:group={plain} data-k="plain" />
<input type="checkbox" value="Index" checked={true} bind:group={written} data-k="written" />
<input type="checkbox" value="Atlas" bind:checked={both_before_flag} use:prime bind:group={both_before} data-k="both_before" />
<input type="checkbox" value="Atlas" bind:checked={both_after_flag} bind:group={both_after} use:prime data-k="both_after" />
<input type="checkbox" value="Atlas" use:relabel bind:group={relabeled} data-k="relabeled" />
<input type="checkbox" value={'Atlas'} use:relabel bind:group={relabeled_braced} data-k="relabeled_braced" />
<input type="checkbox" value="Atlas" use:relabel bind:group={relabeled_chosen} data-k="relabeled_chosen" />
<input type="checkbox" value={'Atlas'} use:relabel bind:group={relabeled_braced_chosen} data-k="relabeled_braced_chosen" />
<input type="checkbox" value="Atlas" {@attach prime} bind:group={attached_before} data-k="attached_before" />
<input type="checkbox" value="Atlas" bind:group={attached_after} {@attach prime} data-k="attached_after" />
<input type="checkbox" value="Atlas" bind:checked={attached_both_flag} {@attach prime} bind:group={attached_both} data-k="attached_both" />
<input type="checkbox" value="Atlas" use:prime {@attach prime} bind:group={attached_used} data-k="attached_used" />
<input type="radio" name="attached_radio" value="Atlas" {@attach prime} bind:group={attached_radio} data-k="attached_radio" />
<input type="checkbox" value="Atlas" data-k="attached_short" {@attach prime} bind:group>
<output data-m="before">{before.join(',')}</output>
<output data-m="after">{after.join(',')}</output>
<output data-m="plain">{plain.join(',')}</output>
<output data-m="written">{written.join(',')}</output>
<output data-m="both_before">{both_before.join(',')}</output>
<output data-m="both_after">{both_after.join(',')}</output>
<output data-m="relabeled">{relabeled.join(',')}</output>
<output data-m="relabeled_braced">{relabeled_braced.join(',')}</output>
<output data-m="relabeled_chosen">{relabeled_chosen.join(',')}</output>
<output data-m="relabeled_braced_chosen">{relabeled_braced_chosen.join(',')}</output>
<output data-m="attached_before">{attached_before.join(',')}</output>
<output data-m="attached_after">{attached_after.join(',')}</output>
<output data-m="attached_both">{attached_both.join(',')}</output>
<output data-m="attached_used">{attached_used.join(',')}</output>
<output data-m="attached_radio">{attached_radio}</output>
<output data-m="attached_short">{group.join(',')}</output>
