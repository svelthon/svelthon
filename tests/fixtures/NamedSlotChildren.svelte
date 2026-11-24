<script lang="python">
# A tag the pass reads once, under a name of its own, as the child a named
# slot takes.
importjs Frame from "./NamedSlotFrame.svelte"
importjs Quoted from "./NamedSlotQuoted.svelte"
importjs Tool from "./NamedSlotTool.svelte"
importjs Label from "./NamedSlotLabel.svelte"

tag = "button"
disabled = False
Choice = Tool
Labeled = Label
</script>

<div data-k="element"><Frame>
    <svelte:element this={tag} slot="tools" disabled={disabled}>dynamic</svelte:element>
</Frame></div>
<div data-k="component"><Frame>
    <svelte:component this={Choice} slot="tools" />
</Frame></div>
<div data-k="alias"><Frame>
    <Choice slot="tools" />
</Frame></div>
<div data-k="unquoted"><Frame>
    <Choice slot=tools />
</Frame></div>
<!-- A component is handed its `slot` as a prop too, and a name holding a
     quote keeps the quotes it is written between. -->
<div data-k="prop"><Frame>
    <Labeled slot="tools" />
</Frame></div>
<div data-k="literal"><Quoted>
    <Labeled slot='tools "compact"' />
</Quoted></div>
<!-- An element's slot the browser fills, from the child's own attribute. -->
<div data-k="shadow"><tool-shell>
    <svelte:element this={tag} disabled={disabled} slot="tools">shadow</svelte:element>
</tool-shell></div>
