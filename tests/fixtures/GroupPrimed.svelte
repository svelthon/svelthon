<script lang="py">
# A field's action ticking its control at the install, written before the group
# and after it, also on a box `bind:checked` binds, beside a plain group and one
# whose markup writes `checked`; and one writing the control's value, which
# stands for the choice its tag declares, empty or chosen.
importjs { prime, relabel } from "./prime-field.js"

before = []
after = []
plain = []
written = []
both_before = []
both_before_flag = False
both_after = []
both_after_flag = False
relabeled = []
relabeled_braced = []
relabeled_chosen = ["Atlas"]
relabeled_braced_chosen = ["Atlas"]
</script>

<input type="checkbox" value="Atlas" use:prime bind:group={before} data-k="before" />
<input type="checkbox" value="Guide" bind:group={after} use:prime data-k="after" />
<input type="checkbox" value="Cartes" bind:group={plain} data-k="plain" />
<input type="checkbox" value="Index" checked={True} bind:group={written} data-k="written" />
<input type="checkbox" value="Atlas" bind:checked={both_before_flag} use:prime bind:group={both_before} data-k="both_before" />
<input type="checkbox" value="Atlas" bind:checked={both_after_flag} bind:group={both_after} use:prime data-k="both_after" />
<input type="checkbox" value="Atlas" use:relabel bind:group={relabeled} data-k="relabeled" />
<input type="checkbox" value={"Atlas"} use:relabel bind:group={relabeled_braced} data-k="relabeled_braced" />
<input type="checkbox" value="Atlas" use:relabel bind:group={relabeled_chosen} data-k="relabeled_chosen" />
<input type="checkbox" value={"Atlas"} use:relabel bind:group={relabeled_braced_chosen} data-k="relabeled_braced_chosen" />
<output data-m="before">{",".join(before)}</output>
<output data-m="after">{",".join(after)}</output>
<output data-m="plain">{",".join(plain)}</output>
<output data-m="written">{",".join(written)}</output>
<output data-m="both_before">{",".join(both_before)}</output>
<output data-m="both_after">{",".join(both_after)}</output>
<output data-m="relabeled">{",".join(relabeled)}</output>
<output data-m="relabeled_braced">{",".join(relabeled_braced)}</output>
<output data-m="relabeled_chosen">{",".join(relabeled_chosen)}</output>
<output data-m="relabeled_braced_chosen">{",".join(relabeled_braced_chosen)}</output>
