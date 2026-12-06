<script lang="py">
count = 0
left => 10 - count
</script>

{#if left}
    <button onclick={lambda: (count := count + 1)}>Buy</button>
    <p>{count} sold, {left} left</p>
{:else}
    <p>Sold out</p>
{/if}
