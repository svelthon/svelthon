<script>
    // DraftAction in Svelte.
    const { renderDraft, options } = $props();
</script>

<section use:renderDraft={options}>draft</section>
