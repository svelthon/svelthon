<script lang="py">
# `:=` between parentheses on a name of the component, the `global` Python
# declares: what it answers for one written by hand, it answers here.
count = 0
office = 0
tally = 0
gone = 0
clicks = 0

# A comment between the name and the sign, that holds the sign.
def step():
    return (
        count  # The := below advances the counter.
        := count + 1
    )

# The ligature is the `office` Python reads.
def bump():
    return (oﬃce := office + 1)

# A `global` between the lambda and a function with a `tally` of its own.
def outer():
    tally = 10
    def middle():
        global tally
        return lambda: (tally := tally + 1)
    return middle()

# `del` deletes the name the walrus wrote.
def drop():
    (gone := 1)
    del gone

# A debug field keeps the text the author wrote.
def debugged():
    return f"{(count := count + 1)=}"

def templated():
    rendered = t"{(count := count + 1)=}"
    return rendered.strings[0] + "|" + rendered.interpolations[0].expression

stepped = f"{step()}/{count}"
bumped = f"{bump()}/{office}"
tallied = f"{outer()()}/{tally}"
drop()
dropped = "gone" in globals()
debug = debugged()
template = templated()
</script>

<button data-k="positional" onclick={lambda: (lambda clicks=(clicks := clicks + 1): clicks)()}>positional</button>
<button data-k="keyword" onclick={lambda: (lambda *, clicks=(clicks := clicks + 1): clicks)()}>keyword</button>
<p data-k="stepped">{stepped}</p>
<p data-k="bumped">{bumped}</p>
<p data-k="tallied">{tallied}</p>
<p data-k="dropped">{dropped}</p>
<p data-k="debug">{debug}</p>
<p data-k="template">{template}</p>
<p data-k="clicks">{clicks}</p>
