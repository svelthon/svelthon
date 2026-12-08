<script lang="py">
# Groups whose control a spread takes the value from, before the declared value
# or after it, or writes another, or leaves alone.
cleared = []
cleared_after = []
detail = []
absent = []
empty = {"value": None}
present = {"value": "Guide"}
titled = {"title": "Guide"}


def shown(group):
    return "|".join("none" if item is None else str(item) for item in group)
</script>

<input data-k="cleared" type="checkbox" value="Atlas" {**empty} bind:group={cleared} />
<input data-k="cleared_after" type="checkbox" {**empty} value="Atlas" bind:group={cleared_after} />
<input data-k="detail" type="checkbox" value="Atlas" {**present} bind:group={detail} />
<input data-k="absent" type="checkbox" value="Atlas" {**titled} bind:group={absent} />
<output data-m="cleared">{shown(cleared)}</output>
<output data-m="cleared_after">{shown(cleared_after)}</output>
<output data-m="detail">{shown(detail)}</output>
<output data-m="absent">{shown(absent)}</output>
