<script lang="py">
# A box whose `value` is written bare, which is `True`, empty or chosen, beside
# `value={True}` and `value=""`.
def describe(held):
    if not held:
        return "empty"
    if held[0] is True:
        return "bool:True"
    return "str:" + held[0]


bare = []
bare_chosen = [True]
braced = []
braced_chosen = [True]
text = []
</script>

<input data-k="bare" type="checkbox" value bind:group={bare} />
<input data-k="bare_chosen" type="checkbox" value bind:group={bare_chosen} />
<input data-k="braced" type="checkbox" value={True} bind:group={braced} />
<input data-k="braced_chosen" type="checkbox" value={True} bind:group={braced_chosen} />
<input data-k="text" type="checkbox" value="" bind:group={text} />
<output data-m="bare">{describe(bare)}</output>
<output data-m="bare_chosen">{describe(bare_chosen)}</output>
<output data-m="braced">{describe(braced)}</output>
<output data-m="braced_chosen">{describe(braced_chosen)}</output>
<output data-m="text">{describe(text)}</output>
