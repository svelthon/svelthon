<script lang="py">
count = 0
</script>

<button data-k="typo" onclick={lambda: (coutn := 4)}>typo</button>
<button data-k="count" onclick={lambda: (count := count + 1)}>{count}</button>
