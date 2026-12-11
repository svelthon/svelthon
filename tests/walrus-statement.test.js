// `count := count + 1` in a function of the component, on a statement of its
// own or between parentheses, is `global count` then the write: the markup's
// `:=` writes the same. Python refuses a walrus standing alone, so no meaning
// of Python's changes there; on a name the component does not have, and in a
// `.py`, the walrus is Python's.
import { test, expect } from 'vitest';
import { flushSync } from 'svelte';
import { mount } from './mounted.js';
import { compile } from '../src/lib/compile.js';
import WalrusForms from './fixtures/WalrusForms.svelte';
import WalrusGlobal from './fixtures/WalrusGlobal.svelte';
import WalrusStar from './fixtures/WalrusStar.svelte';
import WalrusImportTemporary from './fixtures/WalrusImportTemporary.svelte';

const click = (target, selector) => {
    target.querySelector(selector).click();
    flushSync();
};

// Each form the statement takes, `global` written short: read before it in the
// same function, after the `:` of a compound statement, on the line of the
// `def`, after a `;`, a value over lines; a name of a function around it left
// to Python's `nonlocal`; and the same `global` between parentheses, in a
// function and in a lambda of the script, as in a handler of the markup.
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
    press('toggle');
    seen.push(read('opened'));

    expect(seen).toEqual(['0', 'yes', '2', '[2, 4]', '10', "['noted']", '2', 'AAA', 'AAA', '(1, 2)|tuple', 'sent', '4', '4', 'True']);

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
    // is a parameter: the walrus wrote the component's `__count` past the
    // parameter `_Box__count`.
    expect(refusal('__count = 5\nclass Box:\n    def put(self, _Box__count):\n        __count := 31\n')[0]).toMatch(/`__count` is a parameter of `put`/);

    // And a name spelled otherwise than the one bound and the same to Python,
    // which reads names NFKC-normalised: the Kelvin sign is `K`. Looked up by
    // the text written, it was refused as a name nothing binds.
    expect(refusal('K = 3\ndef f():\n    K := K + 1\n')).toBe('compiled');
    expect(refusal('K = 3\ndef f(K):\n    K := 1\n')[0]).toMatch(/is a parameter of `f`/);
});

// Between parentheses, what Python answers for `global` written by hand: the
// sign looked for in the text was found in a comment, a ligature's length
// spoiled the line, a `global` between a lambda and a function with its own
// name was passed by, `del` deleted a local the walrus never bound, and a debug
// field showed the compiler's call. And in the markup, a lambda's default is
// read around the lambda.
test('a walrus between parentheses is global, as Python answers it', () => {
    const target = document.body.appendChild(document.createElement('div'));

    mount(WalrusGlobal, { target });
    flushSync();

    const read = (k) => target.querySelector(`p[data-k="${k}"]`).textContent;

    expect(['stepped', 'bumped', 'tallied', 'dropped', 'debug', 'template'].map(read)).toEqual([
        '1/1',
        '1/1',
        '1/1',
        'False',
        '(count := count + 1)=2',
        '(count := count + 1)=|(count := count + 1)'
    ]);

    click(target, 'button[data-k="positional"]');
    click(target, 'button[data-k="keyword"]');
    expect(read('clicks')).toBe('2');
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
// nothing binds, a parameter, a JavaScript import.
test.for([
    ['the top level', 'count := 0\n', /at the top level of the script, `count = …` binds it/, 1],
    ["a class's body", 'class K:\n    x := 1\n', /in a class's body, `x = …` binds it/, 2],
    ['a typo', 'count = 0\ndef f():\n    conut := 1\n', /nothing in the script binds `conut`/, 3],
    ['a builtin', 'def f():\n    len := 3\n', /nothing in the script binds `len`/, 2],
    ['a parameter', 'count = 0\ndef f(count):\n    count := 1\n', /`count` is a parameter of `f`/, 3],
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
    // `:=` stands for `global`: the name is the component's, past a function
    // around it, and nothing else.
    [
        'a name of a function around, the component having none',
        'def outer():\n    n = 0\n    def inner():\n        if n > 1:\n            n := 0\n    return inner\n',
        /nothing in the script binds `n`/,
        5
    ]
])('a walrus standing alone is refused at %s, at its line', ([, source, message, line]) => {
    const [said, at] = refusal(source);

    expect(said).toMatch(message);
    expect(at).toBe(line);
});

// As `global` lets it: on a name the function binds besides, and past a
// function around it, read in a compound statement first.
test.for([
    ['on a name the function binds', 'count = 0\ndef f():\n    count = 2\n    count := 1\n'],
    ['past a function around it, read in a compound statement first', 'n = 0\ndef outer():\n    n = 5\n    def inner():\n        if n > 1:\n            n := 0\n    return inner\n']
])('a walrus standing alone %s compiles', ([, source]) => {
    expect(refusal(source)).toBe('compiled');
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

// Between parentheses, in a function or a lambda of the script, a walrus on a
// name of the component writes it, as `global` does, and as the same lambda
// writes it in a handler of the markup: one sign, one meaning. A name the
// component does not have is a temporary, Python's, and so is a walrus at the
// top level, and a private name the class spells otherwise than any name of
// the component.
test.for([
    ['a lambda', 'open = False\ntoggle = lambda: (open := True)\n'],
    ['a lambda that reads the name', 'count = 0\ninc = lambda: (count := count + 1)\n'],
    ['a function', 'shown = False\ndef show():\n    (shown := True)\n'],
    ['a comprehension in a function', 'last = None\ndef f(rows):\n    [(last := row) for row in rows]\n'],
    ['read after it', 'm = "module"\nfound = ""\ndef match():\n    if (m := "aaa".upper()):\n        found := m\n'],
    ['declared global', 'count = 0\ndef f():\n    global count\n    (count := count + 1)\n'],
    ['a temporary of its own', 'def f():\n    return [(t := 1), t]\n'],
    ['a temporary in a lambda in a function', 'def outer():\n    n = 0\n    step = lambda: (n := 1)\n    return step\n'],
    ['at the top level', 'count = 0\n(count := 5)\n'],
    ['the recursive lambda it binds', 'recur = "outside"\ndef factory():\n    return (recur := lambda n: 1 if n == 0 else n * recur(n - 1))\n'],
    ['past a function around it, in a def', 'count = 0\ndef outer():\n    count = 5\n    def inner():\n        return (count := count + 1)\n    return inner\n'],
    ['on a name the function binds', 'count = 0\ndef f():\n    count = 1\n    (count := count + 1)\n'],
    ['in a lambda that reads no name of the function around it', 'count = 0\ndef outer():\n    count = 5\n    return lambda: (count := 1)\n'],
    ['in a function with a docstring', 'count = 0\ndef f():\n    "Count."\n    (count := 1)\n'],
    ['of a private name the component does not have', '__caption = "outside"\nclass Badge:\n    def label(self):\n        (__caption := "ready")\n        return _Badge__caption\n'],
    ['of a private name the component has under the class’s spelling', '_Badge__caption = "canonical"\nclass Badge:\n    def label(self):\n        return (__caption := "ready")\n']
])('a walrus between parentheses %s compiles', ([, source]) => {
    expect(refusal(source)).toBe('compiled');
});

// Refused at its line as Python refuses `global` for a parameter, a lambda's
// included; and where a lambda, which declares nothing, reads the name of a
// function around it, or a method the private name it binds itself, which the
// write through the namespace would pass by.
test.for([
    ['a parameter', 'count = 0\ndef f(count):\n    return (count := count + 1)\n', /`count` is a parameter of `f`/, 3],
    ['a lambda’s parameter', 'open = False\ntoggle = lambda open: (open := True)\n', /`open` is a parameter of the lambda/, 2],
    ['a read in a lambda of a function around', 'count = 0\ndef outer():\n    count = 5\n    return lambda: (count := count + 1)\n', /finds the one of the function around it/, 4],
    ['a private name a method binds', '_Box__count = 5\nclass Box:\n    def put(self):\n        __count = 1\n        return (__count := 2)\n', /finds `put`'s own/, 5]
])('a walrus between parentheses is refused with %s', ([, source, message, line]) => {
    const [said, at] = refusal(source);

    expect(said).toContain('writes the component');
    expect(said).toMatch(message);
    expect(at).toBe(line);
});

// A JavaScript import, which `global` then `=` may not write, between
// parentheses as on a line of its own: kept a temporary of the function, the
// walrus left the import as it was.
test.for([
    ['in a function', 'importjs { label } from "./label.js"\ndef f():\n    return (label := "Guide")\n', 3],
    ['in a comprehension of a function', 'importjs { label } from "./label.js"\ndef f(rows):\n    return [(label := row) for row in rows]\n', 3],
    ['in a lambda', 'importjs { label } from "./label.js"\nrename = lambda: (label := "Guide")\n', 2]
])('a walrus between parentheses on a JavaScript import is refused, %s', ([, source, line]) => {
    const [said, at] = refusal(source);

    expect(said).toMatch(/`label` is a JavaScript import/);
    expect(at).toBe(line);
});

// Where the walrus is no `global`, a class's body and an argument of the
// markup or of a handler, it binds a name of its own, as Python binds it:
// refused as a write of the import, the component was refused.
test('a walrus on the name of a JavaScript import binds its own where it is no global', () => {
    const target = document.body.appendChild(document.createElement('div'));

    mount(WalrusImportTemporary, { target });
    flushSync();

    const read = (k) => target.querySelector(`p[data-k="${k}"]`).textContent;

    click(target, 'button');
    expect(['class', 'markup', 'handed'].map(read)).toEqual(['Guide/Atlas', 'Guide/Atlas', 'Guide/Atlas']);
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
