<script lang="py">
count = 5
shown = "no"
rows = []
log = []
found = "none"

# Read before the walrus, in the same function.
def reset():
    if count > 3:
        count := 0

# After the `:` of a compound statement, and on the line of the `def`.
def show():
    if count == 0: shown := "yes"

def add(): count := count + 1

# After a `;`.
def noted():
    log.append("noted"); count := 10

# A value over lines.
def fill():
    rows := [
        count,
        count * 2,
    ]

# A name of the function around it: Python's `nonlocal`, `:=` standing for
# `global`.
def counter():
    n = 0
    def step():
        nonlocal n; n = n + 1
        return n
    return step

step = counter()
stepped = 0

def advance():
    step()
    stepped := step()

# Between parentheses, the same `global`: `m` is the component's, as in the
# markup, and so is `opened` in a lambda of the script.
m = "module"
opened = False
toggle = lambda: (opened := not opened)

def match():
    if (m := "aaa".upper()):
        found := m

# A tuple, as the right-hand side of `=` reads it.
pair = None

def pairing():
    pair := 1, 2

# A value that stands only grouped as an argument, `yield`.
received = "none"

def feed():
    received := yield "ready"

def drive():
    fed = feed()
    next(fed)
    try:
        fed.send("sent")
    except StopIteration:
        pass

# A private name in a method, as Python reads it there: `__count` in `Box` is
# the component's `_Box__count`.
_Box__count = 5

class Box:
    def put(self):
        __count := 4

def boxed():
    Box().put()
</script>

<button data-k="reset" onclick={reset}>reset</button>
<button data-k="show" onclick={show}>show</button>
<button data-k="add" onclick={add}>add</button>
<button data-k="noted" onclick={noted}>noted</button>
<button data-k="fill" onclick={fill}>fill</button>
<button data-k="advance" onclick={advance}>advance</button>
<button data-k="match" onclick={match}>match</button>
<button data-k="pairing" onclick={pairing}>pairing</button>
<button data-k="drive" onclick={drive}>drive</button>
<button data-k="boxed" onclick={boxed}>boxed</button>
<button data-k="toggle" onclick={toggle}>toggle</button>
<p data-k="count">{count}</p>
<p data-k="shown">{shown}</p>
<p data-k="rows">{rows}</p>
<p data-k="log">{log}</p>
<p data-k="stepped">{stepped}</p>
<p data-k="found">{found}</p>
<p data-k="m">{m}</p>
<p data-k="pair">{pair}|{type(pair).__name__}</p>
<p data-k="received">{received}</p>
<p data-k="boxed">{_Box__count}</p>
<p data-k="opened">{opened}</p>
