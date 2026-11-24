<script lang="python">
# A head whose title and attributes read an expression at the markup's level,
# which the pass holds in a derived everywhere else, a spread a call makes
# among them.
root = {"headword": "cyto-"}
attrs = {"name": "keywords"}
tag = "meta"


def make(name):
    return {"name": name}


def with_headword():
    return {"content": root["headword"]}


def rename():
    global root
    root = {"headword": "neuro-"}
</script>

<svelte:head>
    <title>{root["headword"]} · Étymobio</title>
    <meta name="description" content={root["headword"]} />
    <meta content={root["headword"]} {**attrs} />
    <meta content={root["headword"]} {**make("called")} />
    <meta {**with_headword()} {**make("twice")} />
    <svelte:element this={tag} content={root["headword"]} {**make("element")} />
</svelte:head>

<h1>{root["headword"]}</h1>
<button onclick={rename}>rename</button>
