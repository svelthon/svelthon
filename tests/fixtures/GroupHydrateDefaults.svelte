<script lang="py">
# Boxes holding a default of their own, `defaultValue` or `defaultChecked`,
# written or spread, beside a plain one and one a spread gives a title, all
# empty on the server: what the reader ticks before the script runs is kept,
# but beside an action, which Svelte installs with its group once the page has
# hydrated; and a box `bind:checked` binds beside the group.
plain = []
valued = []
unchecked = []
valued_spread = []
unchecked_spread = []
titled = []
acted = []
flag = False
both = []


def noop(node):
    pass
</script>

<input data-k="plain" type="checkbox" value="Atlas" bind:group={plain} />
<input data-k="valued" type="checkbox" value="Atlas" defaultValue="atlas" bind:group={valued} />
<input data-k="unchecked" type="checkbox" value="Atlas" defaultChecked={False} bind:group={unchecked} />
<input data-k="valued_spread" type="checkbox" value="Atlas" {**{"defaultValue": "atlas"}} bind:group={valued_spread} />
<input data-k="unchecked_spread" type="checkbox" value="Atlas" {**{"defaultChecked": False}} bind:group={unchecked_spread} />
<input data-k="titled" type="checkbox" value="Atlas" {**{"title": "catalogue"}} bind:group={titled} />
<input data-k="acted" type="checkbox" value="Atlas" use:noop bind:group={acted} />
<input data-k="both" type="checkbox" value="Atlas" bind:checked={flag} bind:group={both} />
<p data-k="model">{",".join(plain)}|{",".join(valued)}|{",".join(unchecked)}|{",".join(valued_spread)}|{",".join(unchecked_spread)}|{",".join(titled)}|{",".join(acted)}|{"true" if flag else "false"}|{",".join(both)}</p>
