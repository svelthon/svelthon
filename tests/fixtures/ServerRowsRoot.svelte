<script lang="py">
from server_rows import rows

token: object

@effect.root
def watch():
    len(rows)
</script>

<p>{len(rows)}</p>
