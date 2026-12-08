<script lang="py">
# Boxes holding a default of their own, `defaultValue` or `defaultChecked`,
# written or spread, beside a plain one and one a spread gives a title, all
# empty on the server: what the reader ticks before the script runs is kept.
plain = []
valued = []
unchecked = []
valued_spread = []
unchecked_spread = []
titled = []
</script>

<input data-k="plain" type="checkbox" value="Atlas" bind:group={plain} />
<input data-k="valued" type="checkbox" value="Atlas" defaultValue="atlas" bind:group={valued} />
<input data-k="unchecked" type="checkbox" value="Atlas" defaultChecked={False} bind:group={unchecked} />
<input data-k="valued_spread" type="checkbox" value="Atlas" {**{"defaultValue": "atlas"}} bind:group={valued_spread} />
<input data-k="unchecked_spread" type="checkbox" value="Atlas" {**{"defaultChecked": False}} bind:group={unchecked_spread} />
<input data-k="titled" type="checkbox" value="Atlas" {**{"title": "catalogue"}} bind:group={titled} />
<p data-k="model">{",".join(plain)}|{",".join(valued)}|{",".join(unchecked)}|{",".join(valued_spread)}|{",".join(unchecked_spread)}|{",".join(titled)}</p>
