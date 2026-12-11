<script lang="py">
# Where the walrus is no `global`, it binds a name of its own, as Python binds
# it, a JavaScript import's name among them: a class's body, an argument of the
# markup and of a handler.
importjs { label } from "./walrus_import.js"

class Card:
    title = (label := "Guide")

def shown(text):
    return text

handed = "none"

def record(text):
    global handed
    handed = text
</script>

<p data-k="class">{Card.title}/{label}</p>
<p data-k="markup">{shown(label := "Guide")}/{label}</p>
<button onclick={lambda: record(label := "Guide")}>record</button>
<p data-k="handed">{handed}/{label}</p>
