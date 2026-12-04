<script module>
    import { cubicOut } from 'svelte/easing';
</script>

<script lang="py">
    importjs { tweened } from "svelte/motion"
    importjs Child from "./Child.svelte"
    from helpers import double

    count = double(2)
</script>

<p>{count}</p>
