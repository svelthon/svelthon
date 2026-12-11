<script lang="py">
# Every name reached through an import of the module.
from directive_life import business, measured, leased

value = 0.5


def bump():
    global value
    value = 0.75
</script>

<button data-k="bump" onclick={bump}>bump</button>
<p data-k="record" use:business.measured={0.5}>not yet</p>
<p data-k="lease" use:leased={value}>not yet</p>
