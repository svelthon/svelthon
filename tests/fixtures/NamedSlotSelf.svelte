<script lang="python">
# A tag read once, given to a named slot of `<svelte:self>`, which takes no
# `<svelte:fragment>`. Both are Svelte 4's, which Svelte 5 still renders.
importjs Tool from "./NamedSlotTool.svelte"

depth: int = 0
Choice = Tool
</script>

{#if depth == 0}
    <!-- svelte-ignore svelte_self_deprecated -->
    <div data-k="self"><svelte:self depth={1}>
        <Choice slot="tools" />
    </svelte:self></div>
{:else}
    <!-- svelte-ignore slot_element_deprecated -->
    <header><slot name="tools">tools fallback</slot></header>
    <!-- svelte-ignore slot_element_deprecated -->
    <main><slot>default fallback</slot></main>
{/if}
