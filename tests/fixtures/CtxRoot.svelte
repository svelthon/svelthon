<script module>
    import CtxMiddle from './CtxMiddle.svelte';
</script>

<script lang="py">
label: str = "dark"

set_context("theme", label)
</script>

<CtxMiddle />
