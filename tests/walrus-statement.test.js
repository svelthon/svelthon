// `count := count + 1` on a statement of its own, in a function of the
// component, writes the name a read of it finds there, the component's, with no
// `global`: Reacthon's writing, and the one the markup's `:=` has. Python
// refuses a walrus standing alone, so no meaning of Python's changes: between
// parentheses, and in a `.py`, the walrus is Python's.
import { test, expect } from 'vitest';
import { flushSync } from 'svelte';
import { mount } from './mounted.js';
import { compile } from '../src/lib/compile.js';
import WalrusForms from './fixtures/WalrusForms.svelte';
import WalrusStar from './fixtures/WalrusStar.svelte';

const click = (target, selector) => {
    target.querySelector(selector).click();
    flushSync();
};

// Each form the statement takes: read before it in the same function, after
// the `:` of a compound statement, on the line of the `def`, after a `;`, a
// value over lines, a name of the function around it, and Python's own walrus
// between parentheses, which binds the function's name and leaves the
// component's.
test('a walrus standing alone writes the name a read finds, in each form', async () => {
    const target = document.body.appendChild(document.createElement('div'));

    mount(WalrusForms, { target });
    flushSync();

    const read = (k) => target.querySelector(`p[data-k="${k}"]`).textContent;
    const press = (k) => click(target, `button[data-k="${k}"]`);
    const seen = [];

    press('reset');
    seen.push(read('count'));
    press('show');
    seen.push(read('shown'));
    press('add');
    press('add');
    seen.push(read('count'));
    press('fill');
    seen.push(read('rows'));
    press('noted');
    seen.push(read('count'), read('log'));
    press('advance');
    seen.push(read('stepped'));
    press('match');
    seen.push(read('found'), read('m'));
    press('pairing');
    seen.push(read('pair'));
    press('drive');
    press('advance');
    seen.push(read('received'), read('stepped'));
    press('boxed');
    seen.push(read('boxed'));

    expect(seen).toEqual(['0', 'yes', '2', '[2, 4]', '10', "['noted']", '2', 'AAA', 'module', '(1, 2)|tuple', 'sent', '4', '4']);

    // A name a star import binds, which Python knows once the import has run:
    // the walrus was refused as writing a name nothing binds, `global` or not.
    const starred = document.body.appendChild(document.createElement('div'));
    const count = () => starred.querySelector('p[data-k="count"]').textContent;

    mount(WalrusStar, { target: starred });
    flushSync();

    const counted = [count()];

    click(starred, 'button[data-k="add"]');
    counted.push(count());
    click(starred, 'button[data-k="declared"]');
    counted.push(count());

    expect(counted).toEqual(['3', '4', '5']);

    // A private name in a method mangled as Python mangles it, refused where it
    // is the method's own: the walrus wrote the component's `__count` past the
    // parameter `_Box__count`.
    expect(refusal('__count = 5\nclass Box:\n    def put(self, _Box__count):\n        __count := 31\n')[0]).toMatch(/`__count` is `put`'s own/);

    // And a name spelled otherwise than the one bound and the same to Python,
    // which reads names NFKC-normalised: the Kelvin sign is `K`. Looked up by
    // the text written, it was refused as a name nothing binds.
    expect(refusal('K = 3\ndef f():\n    K := K + 1\n')).toBe('compiled');
    expect(refusal('K = 3\ndef f(K):\n    K := 1\n')[0]).toMatch(/is `f`'s own/);
});

const refusal = (source) => {
    try {
        compile(source, 'Probe', 'src/Probe.svelte');
        return 'compiled';
    } catch (error) {
        return [error.message.split(' (src/')[0].replace(/^svelthon — /, ''), error.start?.line];
    }
};

// Refused at its line, with what to write: where `=` binds the name, a name
// nothing binds, one the function binds itself, a JavaScript import, and a
// name of the function around it that a statement reads before Python takes a
// declaration.
test.for([
    ['the top level', 'count := 0\n', /at the top level of the script, `count = …` binds it/, 1],
    ["a class's body", 'class K:\n    x := 1\n', /in a class's body, `x = …` binds it/, 2],
    ['a typo', 'count = 0\ndef f():\n    conut := 1\n', /nothing in the script binds `conut`/, 3],
    ['a builtin', 'def f():\n    len := 3\n', /nothing in the script binds `len`/, 2],
    ['a parameter', 'count = 0\ndef f(count):\n    count := 1\n', /`count` is `f`'s own, a parameter or a name it binds/, 3],
    ['a name the function binds', 'count = 0\ndef f():\n    count = 2\n    count := 1\n', /`count` is `f`'s own/, 4],
    ['a JavaScript import', 'importjs { thing } from "./thing.js"\ndef f():\n    thing := 1\n', /`thing` is a JavaScript import/, 3],
    ['no value, a comment after the sign', 'count = 0\ndef f():\n    count := # note\n', /`count :=` writes nothing: the value goes after the sign/, 3],
    ['no value, at the end of the line', 'count = 0\ndef f():\n    count :=\n', /`count :=` writes nothing/, 3],
    ['no value, before a `;`', 'count = 0\ndef f():\n    count := ; print()\n', /`count :=` writes nothing/, 3],
    // A value Python refuses after `=`, a bare generator, as it refuses
    // `count = i for i in rows`: grouped, it was taken for one between
    // parentheses, and every check passed by.
    ['a bare generator, in a function', 'count = 0\ndef f():\n    count := i for i in range(3)\n', /SyntaxError/, 3],
    ['a bare generator, at the top level', 'count := i for i in range(3)\n', /SyntaxError/, 1],
    ['a bare generator, on a typo', 'count = 0\ndef f():\n    conut := i for i in range(3)\n', /SyntaxError/, 3],
    // A value that stands only after `=`, a second assignment, as Python
    // refuses `count := a = 1` grouped: every walrus of the component was
    // handed on as an assignment, the valid one before it a local.
    ['a second assignment', 'count = 0\ndef f():\n    count := a = 1\n', /SyntaxError/, 3],
    ['a second assignment, after a walrus', 'count = 0\ndef inc():\n    count := count + 1\ndef f():\n    count := a = 1\n', /SyntaxError/, 5],
    // A `nonlocal` of a name the function around writes with a walrus, the
    // component's and none of that function's: Python finds nothing it binds,
    // where the text handed on bound it, and every check was passed by.
    [
        'a nonlocal of a name the function around writes with a walrus',
        'x = 0\ndef outer():\n    x := 1\n    def inner():\n        nonlocal x\n        x = 2\n    inner()\nz := 3\n',
        /no binding for nonlocal 'x' found/,
        5
    ],
    // Past a header a lambda's `:` comes before: taken for the header's end,
    // the walrus after it was handed on as it stands, Python's SyntaxError.
    ['a typo past a header with a lambda', 'caption = 0\ndef f():\n    if g := lambda t: t: captoin := 1\n', /nothing in the script binds `captoin`/, 3],
    [
        'a name of the function around, read in a compound statement first',
        'def outer():\n    n = 0\n    def inner():\n        if n > 1:\n            n := 0\n    return inner\n',
        /write `nonlocal n` at the top of `inner`/,
        5
    ]
])('a walrus standing alone is refused at %s, at its line', ([, source, message, line]) => {
    const [said, at] = refusal(source);

    expect(said).toMatch(message);
    expect(at).toBe(line);
});

// The lines are kept: what is refused on the line after a walrus is told at
// that line. And `global` writes as it did.
test('a walrus standing alone keeps every line, and global still writes', () => {
    expect(refusal('count = 0\ndef f():\n    count := 1\n    late => count\n')[1]).toBe(4);
    expect(refusal('count = 0\ndef f():\n    global count\n    count = 1\n')).toBe('compiled');
});

// After the header of a compound statement a lambda's own `:` comes before, in
// a condition, a guard, a default of a lambda's parameter: the `:` of the
// lambda was taken for the header's end.
test.for([
    ['an if', 'caption = ""\ndef show(on):\n    if f := str.upper if on else lambda text: text.title(): caption := f("hi")\n'],
    ['a guard', 'caption = ""\ndef show(on):\n    match on:\n        case str() if f := lambda text: text: caption := f(on)\n'],
    ['a lambda in a default', 'caption = ""\ndef show():\n    if f := lambda text, clean=lambda one: one.strip(): clean(text): caption := f(" hi ")\n'],
    ['a while', 'caption = ""\ndef show():\n    while f := lambda: lambda: 0: caption := "x"; break\n']
])('a walrus standing alone past a header with a lambda, in %s, compiles', ([, source]) => {
    expect(refusal(source)).toBe('compiled');
});

// Between parentheses, in a function or a lambda of the script, a walrus that
// makes a name of the component, or of a function around it, a local nothing
// reads is refused at its line: Python binds it there and the write dies with
// the call, in silence, or reads that local unbound, where the same lambda in
// a handler of the markup writes the name. A walrus whose value is read after
// it, a parameter, a name the function binds or declares `global`, and a
// temporary of a name of its own stay Python's.
test.for([
    ['a lambda', 'open = False\ntoggle = lambda: (open := True)\n', 'open', 2],
    ['a lambda that reads the name', 'count = 0\ninc = lambda: (count := count + 1)\n', 'count', 2],
    ['a function', 'shown = False\ndef show():\n    (shown := True)\n', 'shown', 3],
    ['a comprehension in a function', 'last = None\ndef f(rows):\n    [(last := row) for row in rows]\n', 'last', 3],
    ['a lambda in a function, the function’s name', 'def outer():\n    n = 0\n    step = lambda: (n := 1)\n    return step\n', 'n', 3]
])('a walrus between parentheses that writes nothing is refused in %s', ([, source, name, line]) => {
    const [said, at] = refusal(source);

    expect(said).toContain(`\`${name} := …\` between parentheses, in a function or a lambda of the script, binds a \`${name}\` of its own that nothing reads`);
    expect(said).toContain(`\`${name} := …\` on a line of its own in a \`def\`, or the lambda in the markup`);
    expect(at).toBe(line);
});

test.for([
    ['read after it', 'm = "module"\nfound = ""\ndef match():\n    if (m := "aaa".upper()):\n        found := m\n'],
    ['a parameter', 'count = 0\ndef f(count):\n    return (count := count + 1)\n'],
    ['declared global', 'count = 0\ndef f():\n    global count\n    (count := count + 1)\n'],
    ['bound by the function', 'count = 0\ndef f():\n    count = 1\n    (count := count + 1)\n'],
    ['a temporary of its own', 'def f():\n    return [(t := 1), t]\n'],
    ['at the top level', 'count = 0\n(count := 5)\n'],
    ['read by a closure', 'm = 0\ndef f():\n    (m := 1)\n    return lambda: m\n']
])('a walrus between parentheses %s compiles', ([, source]) => {
    expect(refusal(source)).toBe('compiled');
});

// A `.py` and a `.svelte.py` are Python, as their names say.
test('in a .py and a .svelte.py, a walrus between parentheses is Python’s', () => {
    for (const options of [{ plain: true }, { store: true }]) {
        expect(() => compile('open = False\ntoggle = lambda: (open := True)\n', 'probe', 'src/probe.py', options)).not.toThrow();
    }
});

// A `.py` is Python: a walrus standing alone is the `SyntaxError` CPython says.
test('in a .py, a walrus standing alone is still Python’s SyntaxError', () => {
    expect(() => compile('count = 0\ndef f():\n    count := 1\n', 'probe', 'src/probe.py', { plain: true })).toThrow(/SyntaxError/);
});
