<script lang="py">
# A name a star import binds, written by a walrus standing alone, as `global`
# and `=` write it.
from walrus_star import *


def add():
    count := count + 1


def add_declared():
    global count
    count := count + 1
</script>

<button data-k="add" onclick={add}>add</button>
<button data-k="declared" onclick={add_declared}>declared</button>
<p data-k="count">{count}</p>
