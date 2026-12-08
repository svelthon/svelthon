<script lang="py">
# A group holding a choice no box shows, "Guide", beside the box of "Atlas".
picked = ["Atlas", "Guide"]
</script>

<input data-k="atlas" type="checkbox" value="Atlas" bind:group={picked} />
<p data-k="model">{",".join(picked)}</p>
