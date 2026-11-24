<script>
    let { slot = undefined } = $props();
</script>

<button data-received={slot ?? 'none'}>widget</button>
