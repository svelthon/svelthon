<script lang="py">
    # An effect that ticks a control of the group and tells it by a `change`.
    importjs { announce } from "./group_announce.js"
    form = {"selected": []}
    field = None
    armed = False

    def arm():
        global armed
        armed = True

    def clear():
        global form
        form = {"selected": []}

    def relay():
        if armed and field is not None:
            announce(field)

    => relay()
</script>

<input type="checkbox" data-k="field" value="Atlas" bind:this={field} bind:group={form["selected"]} />
<button data-k="arm" onclick={arm}>Arm</button>
<button data-k="clear" onclick={clear}>Clear</button>
<p data-k="selected">{",".join(form["selected"])}</p>
