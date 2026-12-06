<script lang="py">
count = 0
left => 10 - count

def buy():
    count := count + 1
</script>

{#if left}
    <button onclick={buy}>Buy</button>
    <p>{count} sold, {left} left</p>
{:else}
    <p>Sold out</p>
{/if}
