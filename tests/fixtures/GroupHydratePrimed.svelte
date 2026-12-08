<script lang="py">
# Empty groups whose control an action ticks as it installs, written before the
# group and after it, on a box, a box `bind:checked` also binds, a box with a
# default of its own, and a radio, or an attachment does: no reader's click,
# hydrated.
importjs { prime } from "./prime-field.js"

early = []
late = []
valued_early = []
both_early = []
both_early_flag = False
radio_early = ""
radio_late = ""
attached = []
attached_radio = ""
</script>

<input data-k="early" type="checkbox" value="Atlas" use:prime bind:group={early} />
<input data-k="late" type="checkbox" value="Atlas" bind:group={late} use:prime />
<input data-k="valued_early" type="checkbox" value="Atlas" defaultValue="atlas" use:prime bind:group={valued_early} />
<input data-k="both_early" type="checkbox" value="Atlas" bind:checked={both_early_flag} use:prime bind:group={both_early} />
<input data-k="radio_early" type="radio" name="radio_early" value="Atlas" use:prime bind:group={radio_early} />
<input data-k="radio_late" type="radio" name="radio_late" value="Atlas" bind:group={radio_late} use:prime />
<input data-k="attached" type="checkbox" value="Atlas" {@attach prime} bind:group={attached} />
<input data-k="attached_radio" type="radio" name="attached_radio" value="Atlas" {@attach prime} bind:group={attached_radio} />
<p data-k="model">{",".join(early)}|{",".join(late)}|{",".join(valued_early)}|{",".join(both_early)}|{radio_early}|{radio_late}|{",".join(attached)}|{attached_radio}</p>
