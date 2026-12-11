// @vitest-environment node
//
// The markup pass, exercised directly. Every other test reaches it through the
// Vite plugin, which runs in another process — so coverage saw 0 % of its 801
// lines and nothing here was ever measured. These are string in, string out:
// what the preprocessor hands Svelte, before Brython sees any of it.
import { test, expect, describe } from 'vitest';
import {
    walrus,
    overMarkup,
    pythonExpressions,
    pythonRanges,
    collector,
    pythonScript
} from '../src/lib/markup.js';

// The directive heads the markup pass compiles, read off the functions it
// generates, through the markup the preprocessor hands it: a script and a
// comment are not markup.
const directiveHeads = (content) => {
    const defs = [];

    overMarkup(content, (markup, offset) =>
        pythonExpressions(markup, collector(defs), undefined, { filename: 'Probe.svelte', content, offset })
    );

    return ['old', 'fx'].filter((head) => defs.some((def) => def.includes(`${head}.fade`)));
};
// Moved out of markup.js: what a `<script module>` declares is a JavaScript
// question, and Svelte's parser is the thing that owns that grammar.
import { moduleImports, compileOptionsFor } from '../src/lib/svelthon.js';
import { parse } from 'svelte/compiler';

// A Python expression that calls nothing, as the markup reads it: from its
// derived, or afresh once it has read JavaScript's own data (`unmemoized`),
// written between `before` and `after`.
const READ = String.raw`\(__brycomp_expr_reread\.(__brycomp_expr_\w+) \? \1_read\.value : \1_memo\)`;
const read = (before, after = '') => new RegExp(`${before}${READ}${after}`);

// And a prop handed to a component, a name or a member, through a getter made
// once beside the derived it reads, and telling a Python child its parent is
// Python.
const handed = (name) =>
    `{const ${name}_memo = $derived(__brycomp_pybridge.reading(__brycomp_expr_reread, '${name}', () => ${name}()))}` +
    `{const ${name}_read = { expression: () => ${name}(), held: () => ${name}_memo, get value() { return ` +
    `__brycomp_pybridge.handed(__brycomp_expr_reread.${name} ? __brycomp_pybridge.reading(__brycomp_expr_reread, '${name}', this.expression, this.held) : ${name}_memo); } }}`;

// `(x := 1)` in a template writes the component's name through the namespace,
// which is what makes it reach the signal. Python's own grammar forces the
// parentheses inside a lambda, and that parenthesised form is the only one
// rewritten — `f(x := 1)` keeps its meaning as a temporary the call consumes.
describe('the walrus', () => {
    // Every form of the grammar, in one table: what is rewritten, what is left
    // alone, and why. Two defects were found here by writing it out — a call's
    // parenthesis taken for a group, and a tuple losing every assignment but the
    // first — so the table is the test rather than a script beside it.
    test.for([
        // The form svelte.dev uses, and the one the documentation shows.
        ['lambda: (count := count + 1)', 'lambda: __brycomp_assign("count", count + 1)'],

        // Several names at once. Python has no comma operator, so this is a
        // *tuple* whose elements assign — and it stays one. The parentheses are
        // already required for a single assignment, so this form costs the
        // author no new syntax.
        [
            'lambda: (a := 1, b := 2)',
            'lambda: (__brycomp_assign("a", 1), __brycomp_assign("b", 2))'
        ],
        [
            'lambda: (a := 1, b := 2, c := 3)',
            'lambda: (__brycomp_assign("a", 1), __brycomp_assign("b", 2), __brycomp_assign("c", 3))'
        ],

        // Only some elements assign; the others cross untouched.
        ['lambda: (x + 1, a := 2)', 'lambda: (x + 1, __brycomp_assign("a", 2))'],

        ['lambda: (a := (b := 2))', 'lambda: __brycomp_assign("a", __brycomp_assign("b", 2))'],
        ['lambda: (x + (y := 2))', 'lambda: (x + __brycomp_assign("y", 2))'],
        [
            'lambda: ((a := 1) if c else (b := 2))',
            'lambda: (__brycomp_assign("a", 1) if c else __brycomp_assign("b", 2))'
        ],
        ['lambda: ((a := 1), f(2))', 'lambda: (__brycomp_assign("a", 1), f(2))'],

        // The value may hold anything, including what would look like a
        // separator: the split is made at depth zero.
        ['lambda: (a := f(1, 2))', 'lambda: __brycomp_assign("a", f(1, 2))'],
        ['lambda: (a := (1, 2))', 'lambda: __brycomp_assign("a", (1, 2))'],

        // A call's own parenthesis belongs to the callee. Consuming it rewrote
        // `f(x := 1)` as `f__assign("x", 1)` — a call to a name that does not
        // exist, so the handler did nothing and said nothing.
        ['f(x := 1)', 'f(x := 1)'],
        ['obj.m(x := 1)', 'obj.m(x := 1)'],
        ['items[0](x := 1)', 'items[0](x := 1)'],

        // Doubling the parentheses is what asks for the assignment.
        ['f((x := 1))', 'f(__brycomp_assign("x", 1))'],
        ['f(key=(x := 1))', 'f(key=__brycomp_assign("x", 1))'],
        ['d[(a := 1)]', 'd[__brycomp_assign("a", 1)]'],
        ['{(a := 1): 2}', '{__brycomp_assign("a", 1): 2}'],
        [
            'sorted(items, key=lambda i: (n := i))',
            'sorted(items, key=lambda i: __brycomp_assign("n", i))'
        ],

        // A string is opaque, which is what keeps a template from rewriting
        // text that happens to look like code.
        ['"(quoted := no)"', '"(quoted := no)"'],
        ["'(also := no)'", "'(also := no)'"],
        ['"a \\" (x := 1)"', '"a \\" (x := 1)"'],

        ['lambda: (a == 1)', 'lambda: (a == 1)'],
        ['count + 1', 'count + 1']
    ])('%s', ([source, expected]) => expect(walrus(source)).toBe(expected));

    // Python allows a space between a callee and its parenthesis, so `f (x)` is
    // a call and `not (x)` is not, and the only thing that tells them apart is
    // whether the word is a keyword.
    //
    // This used to read the last character alone, take the space for "nothing
    // callable here", and rewrite `f (x := 1)` into `f __brycomp_assign("x", 1)`, which
    // is a syntax error on a line the author never wrote. It was recorded here
    // as a known limit, on the grounds that telling the two apart would take a
    // keyword table. It took one regex.
    describe('a call and a group are told apart across a space', () => {
        test.for([
            // A call: the walrus keeps Python's own meaning, a temporary the
            // call consumes, so nothing is rewritten.
            ['f (x := 1)', 'f (x := 1)'],
            ['items[0] (x := 1)', 'items[0] (x := 1)'],
            ['toggle ((open := not open))', 'toggle (__brycomp_assign("open", not open))'],

            // A keyword cannot be called, so the parenthesis after one is a
            // group whatever the spacing.
            ['not (open := True)', 'not __brycomp_assign("open", True)'],
            ['a and (x := 1)', 'a and __brycomp_assign("x", 1)'],
            ['1 if (x := 2) else 0', '1 if __brycomp_assign("x", 2) else 0'],
            ['return (x := 1)', 'return __brycomp_assign("x", 1)'],
            ['lambda: (x := 1)', 'lambda: __brycomp_assign("x", 1)'],

            // And a word that merely ends in a keyword is not one.
            ['isnot (x := 1)', 'isnot (x := 1)'],
            ['obj.for_ (x := 1)', 'obj.for_ (x := 1)']
        ])('%s', ([source, expected]) => expect(walrus(source)).toBe(expected));
    });

    // A string is opaque by design, the rule that protects `"(a := 1)"`. An
    // f-string's fields are code, and a walrus there writes as anywhere else.
    test('a walrus inside an f-string field is rewritten, not one inside a string', () => {
        expect(walrus('f"{(a := 1)}"')).toBe('f"{__brycomp_assign("a", 1)}"');
        expect(walrus('"{(a := 1)}"')).toBe('"{(a := 1)}"');
    });
});

// Python is full of braces — dict literals, f-strings — so a `<script>` or a
// `<style>` body must never be walked as markup. Rewriting them would be
// catastrophic, and silently so.
describe('overMarkup walks the markup and nothing else', () => {
    const component = [
        '<script lang="py">',
        'sizes = {"a": 1}',
        'label = f"{sizes}"',
        '</script>',
        '',
        '<p>{label}</p>',
        '',
        '<style>',
        '  p { color: red }',
        '</style>'
    ].join('\n');

    test('a script body is never handed to the transform', () => {
        const seen = [];
        overMarkup(component, (part) => {
            seen.push(part);
            return part;
        });

        expect(seen.join('')).not.toContain('sizes = ');
        expect(seen.join('')).not.toContain('f"{sizes}"');
    });

    test('a style body is not either', () => {
        const seen = [];
        overMarkup(component, (part) => {
            seen.push(part);
            return part;
        });

        expect(seen.join('')).not.toContain('color: red');
    });

    test('the markup is, and the file comes back whole', () => {
        expect(overMarkup(component, (part) => part)).toBe(component);
        expect(overMarkup(component, (part) => part.replace('{label}', 'X'))).toContain('<p>X</p>');
    });

    // Whatever characters the file holds, those that stand for a script or a
    // style while the markup is walked among them: a control character in the
    // text is the author's, and stays.
    test('the file comes back whole whatever characters its markup holds', () => {
        const held = component.replace('<p>{label}</p>', '<p>\u0001\u0002{label}\u0002</p>\n<b>\u0001</b>');

        expect(overMarkup(held, (part) => part)).toBe(held);
        expect(overMarkup(held, (part) => part.replace('{label}', 'X'))).toContain('<p>\u0001\u0002X\u0002</p>');
    });

    // HTML allows whitespace before the `>` of a closing tag and Svelte parses
    // it — its own parser fixture is named `whitespace-after-style-tag`. The
    // pattern required the tag to end immediately, so a block closed that way
    // stayed open and its body was walked as markup: the CSS rule below lost its
    // declaration to `{__brycomp_expr_0()}`, and a Python block closed the same way was
    // never handed to the script hook at all.
    test('a closing tag may hold whitespace before its bracket', () => {
        const spaced = [
            '<script lang="py">',
            'sizes = {"a": 1}',
            '</script >',
            '<p>{label}</p>',
            '<style>p { color: red }</style >'
        ].join('\n');

        const seen = [];
        overMarkup(spaced, (part) => {
            seen.push(part);
            return part;
        });

        expect(seen.join('')).not.toContain('sizes = ');
        expect(seen.join('')).not.toContain('color: red');
        expect(seen.join('')).toContain('{label}');
    });

    // What a caller needs to map what it finds back onto the original rather
    // than only rewrite it: a position in the markup handed over, plus the
    // offset, is the same position in the file.
    test('a position in the markup counts on the file', () => {
        const seen = [];
        overMarkup(component, (part, offset) => {
            seen.push([part, offset]);
            return part;
        });

        expect(seen).toHaveLength(1);

        const [[part, offset]] = seen;

        expect(offset + part.indexOf('{label}')).toBe(component.indexOf('{label}'));
    });
});

// One hidden Python function per distinct expression, appended to the
// component's own source — never prepended, so the author's line numbers stay
// true and error messages keep pointing at the right line.
describe('the collector', () => {
    test('names one function per expression', () => {
        const defs = [];
        const collect = collector(defs);

        expect(collect('count', null, [])).toBe('__brycomp_expr_0');
        expect(collect('other', null, [])).toBe('__brycomp_expr_1');
        expect(defs).toHaveLength(2);
    });

    test('the same expression twice is collected once', () => {
        const defs = [];
        const collect = collector(defs);

        expect(collect('count', null, [])).toBe('__brycomp_expr_0');
        expect(collect('count', null, [])).toBe('__brycomp_expr_0');
        expect(defs).toHaveLength(1);
    });

    test('a wrapper is part of the identity', () => {
        const defs = [];
        const collect = collector(defs);

        collect('items', null, []);
        collect('items', 'repr', []);

        expect(defs).toHaveLength(2);
        expect(defs[1]).toContain('return repr(items)');
    });

    test('so are the block names in scope', () => {
        const defs = [];
        const collect = collector(defs);

        collect('it', null, []);
        collect('it', null, ['it']);

        expect(defs).toHaveLength(2);
        expect(defs[1]).toContain('def __brycomp_expr_1(it):');
    });

    // A binding writes back. A module-level name assigned inside a function is
    // local unless declared, so the write would land in a frame nobody reads.
    test('an assignment declares the name it writes', () => {
        const defs = [];
        const collect = collector(defs);

        expect(collect('count', null, [], true)).toBe('__brycomp_expr_set_0');
        expect(defs[0]).toContain('global count');
    });

    test('but a block’s own name is already a parameter', () => {
        const defs = [];
        collector(defs)('it', null, ['it'], true);

        expect(defs[0]).not.toContain('global');
    });

    test('and a member expression has nothing to declare', () => {
        const defs = [];
        collector(defs)('obj.attr', null, [], true);

        expect(defs[0]).not.toContain('global');
        expect(defs[0]).toContain('(obj.attr) = ');
    });

    // Between braces an expression may run over several lines; both functions
    // keep it between parentheses, where Python allows that too.
    test.for([
        ['a read without a wrapper', 'lambda:\n    go()', null, false],
        ['a read with a wrapper', 'count +\n    1', '__brycomp_text', false],
        ['a write', 'row\n    .label', null, true]
    ])('%s keeps its line continuation', ([, written, wrapper, assign]) => {
        const defs = [];
        collector(defs)(written, wrapper, [], assign);

        expect(defs[0]).toContain(`(${written})`);
    });
});

// What the editor colours. The ranges are the answer the compiler already
// computes, borrowed rather than guessed at a second time.
describe('pythonRanges', () => {
    const component = '<script lang="py">\nname = "x"\n</script>\n\n<p>{name}</p>\n';

    test('finds the expression inside the markup', () => {
        const ranges = pythonRanges(component);

        expect(ranges).toHaveLength(1);
        expect(component.slice(ranges[0].from, ranges[0].to)).toBe('name');
    });

    // Past the brace and the blanks, a block's keyword and a handler's
    // rewrite: the range is the text the author wrote, where it is written.
    test('each range is the expression as written, wherever it stands in its braces', () => {
        const spaced = component.replace(
            '<p>{name}</p>',
            '<p>{  name.upper()  }</p>{#if len(name) > 1}a{/if}<button onclick={lambda: print(name)}>b</button>'
        );

        expect(pythonRanges(spaced).map((r) => spaced.slice(r.from, r.to))).toEqual([
            'name.upper()',
            'len(name) > 1',
            'lambda: print(name)'
        ]);
    });

    test('a dict literal in the script is not one of them', () => {
        const withDict = component.replace('name = "x"', 'sizes = {"a": 1}\nname = "x"');

        for (const range of pythonRanges(withDict)) {
            expect(withDict.slice(range.from, range.to)).not.toContain('"a"');
        }
    });

    test('they come back in order', () => {
        const two = component.replace('<p>{name}</p>', '<p>{name}</p><p>{name.upper()}</p>');
        const ranges = pythonRanges(two);

        expect(ranges.map((r) => r.from)).toEqual([...ranges.map((r) => r.from)].sort((a, b) => a - b));
    });

    test('a component with no markup expression has none', () => {
        expect(pythonRanges('<script lang="py">\nname = "x"\n</script>\n<p>plain</p>')).toEqual([]);
    });
});

// Names declared in `<script module>` live in JavaScript. Python cannot import
// them, but they are in scope for the generated code, so they are published into
// the namespace — which means they have to be found first.
describe('moduleImports', () => {
    const withModule = (body) => `<script module>\n${body}\n</script>\n<p>x</p>`;

    // The table is the test, because a grammar reconstituted by regular
    // expressions fails in **both** directions and this one did:
    //
    // - it invented a binding for an import that was commented out or quoted in
    //   a string, and the component died at mount with `Missing is not
    //   defined`, about a name present in no running code;
    // - it read one name per declaration, so `const first = 1, second = 2`
    //   published `first` alone and Python raised `NameError` on the other —
    //   a line break was the difference. Destructuring published nothing.
    //
    // Nine of the nineteen rows below were wrong, and two were reported. What
    // closed them is not a wider regex: JavaScript is Svelte's grammar, and the
    // preprocessor asks Svelte's own parser for it.
    test.for([
        ['import Nested from "./Nested.svelte"', ['Nested']],
        ['import { a, b } from "./m.js"', ['a', 'b']],
        ['import { a as b } from "./m.js"', ['b']],
        ['import Default, { a } from "./m.js"', ['Default', 'a']],
        ['import * as all from "./m.js"', ['all']],
        ['import "./side-effect.js"', []],
        // What is not code, and must declare nothing.
        ['// import Missing from "./none.js"\nconst kept = 1', ['kept']],
        ['/* import Missing from "./none.js" */\nconst kept = 1', ['kept']],
        ['const s = "import Missing from \'m\'"', ['s']],
        ['const s = `import Missing from "m"`', ['s']],
        // One declaration, several names.
        ['const first = 1, second = 2', ['first', 'second']],
        ['let first, second', ['first', 'second']],
        ['const { first, second } = obj', ['first', 'second']],
        ['const { first: one } = obj', ['one']],
        ['const [first, second] = arr', ['first', 'second']],
        ['const [{ deep }, ...rest] = arr', ['deep', 'rest']],
        // The shapes that already worked, kept so a repair cannot move them.
        ['function helper() { return 1 }', ['helper']],
        ['class Thing {}', ['Thing']],
        ['export const shared = 1', ['shared']],
        // Only the block's *own* level: a name scoped inside a function is not
        // in scope for the component, and publishing it gave a ReferenceError
        // at render for a variable the author had scoped correctly.
        ['function outer() {\n    const inner = 1\n    return inner\n}', ['outer']],
        // A `var` is the module's wherever it is written; what a block scopes
        // stays in the block, and a function body keeps its own.
        ['if (true) { var twice = (v) => v * 2 }', ['twice']],
        ['for (var i = 0; i < 1; i++) {}', ['i']],
        ['try { var t = 1 } catch (e) { var c = 2 }', ['t', 'c']],
        ['if (true) { var { a: aa, ...rest } = {} }', ['aa', 'rest']],
        ['if (true) { let a = 1; function inner() {} }', []],
        ['const f = () => { var z = 1 }', ['f']]
    ])('%s', ([source, names]) => {
        expect(moduleImports(withModule(source)).sort()).toEqual([...names].sort());
    });

    // A TypeScript block parses as TypeScript, and what exists only as a type
    // publishes no name. What the transform Svelte runs makes a value does:
    // an `enum`, a namespace holding a value, an `import X = A.B`. Read off
    // the JavaScript it emits; an `enum` and a namespace were missed, and
    // Python raised `NameError` on `Colour.Red`.
    test.for([
        ['function twice(v: number): number { return v * 2 }', ['twice']],
        ['import type { A } from "./a"', []],
        ['import { type A, b } from "./a"', ['b']],
        ['export type T = number', []],
        ['interface I { x: number }', []],
        ['declare const x: number', []],
        ['enum Colour { Red = 7 }', ['Colour']],
        ['export enum Colour { Red = 7 }', ['Colour']],
        ['declare enum Colour { Red = 7 }', []],
        ['namespace Colour { export const Red = 7 }', ['Colour']],
        ['export namespace Colour { export const Red = 7 }', ['Colour']],
        ['namespace Colour.Inner { export const Red = 7 }', ['Colour']],
        // Its `var` is the function's the namespace becomes.
        ['namespace Colour { export var Red = 7 }', ['Colour']],
        ['namespace Colour { export type Red = 7; export interface Blue {} }', []],
        ['namespace Colour { namespace Inner { export type Red = 7 } }', []],
        ['declare namespace Colour { const Red: 7 }', []],
        // What a namespace declares ambient is erased in it as at the top: a
        // `len` of the kind took the builtin's place.
        ['namespace len { export declare const version: number }', []],
        ['namespace len { export declare function size(): number }', []],
        ['namespace len { export declare class Size {} }', []],
        ['namespace len { namespace Inner { export declare const version: number } }', []],
        ['namespace Colour { export declare const version: number; export const Red = 7 }', ['Colour']],
        ['namespace Colour { export const Red = 7 }\nimport Red = Colour.Red', ['Colour', 'Red']]
    ])('in TypeScript, %s', ([source, names]) => {
        const typed = `<script module lang="ts">\n${source}\n</script>\n<p>x</p>`;

        expect(moduleImports(typed).sort()).toEqual([...names].sort());
    });

    // A block Svelte is about to refuse itself: publishing nothing leaves its
    // message, which names the line, as the only one the author sees.
    test('a module script that does not parse declares nothing', () => {
        expect(moduleImports(withModule('const = = 1'))).toEqual([]);
    });

    test('a component without a module script declares nothing', () => {
        expect(moduleImports('<p>{x}</p>')).toEqual([]);
    });

    test('an instance script is not a module script', () => {
        expect(moduleImports('<script lang="py">\nx = 1\n</script>')).toEqual([]);
    });

    // Quoted in a comment, a block is documentation: the one below it is read.
    test('a module script in a comment is not the module script', () => {
        const source =
            "<!-- <script module>import Old from './old.js';</script> -->\n" +
            "<script module>\n    import { format } from './format.js';\n</script>";

        expect(moduleImports(source)).toEqual(['format']);
    });

    // A comment is one only in the markup: inside the block, the delimiters are
    // the author's strings.
    test.for([
        ["const opening = '<!--';\nconst answer = 42;\nconst closing = '-->';", ['opening', 'answer', 'closing']],
        ["const opening = '<!--';\nconst answer = 42;", ['opening', 'answer']]
    ])('comment delimiters in a string of the block: %s', ([body, names]) => {
        expect(moduleImports(withModule(body)).sort()).toEqual([...names].sort());
    });
});

// The other readings of the raw text follow the same rule.
describe('a declaration in a comment', () => {
    test('does not make a custom element', () => {
        expect(compileOptionsFor('<!-- <svelte:options customElement="my-tag" /> -->\n<p>x</p>')).toBeUndefined();
        // After markup, and after another comment, in markup whose Python
        // expressions Svelte does not parse, read by the scanner: each comment
        // is blanked from its start to its end, wherever it stands.
        expect(
            compileOptionsFor(
                `<p>${'a'.repeat(60)}</p>\n<!-- one -->\n<!-- <svelte:options customElement="my-tag" /> -->\n<p>{a if b else c}</p>`
            )
        ).toBeUndefined();
    });

    test('control: the declaration itself does', () => {
        expect(compileOptionsFor('<svelte:options customElement="my-tag" />\n<p>x</p>')).toEqual({
            customElement: true
        });
    });

    // Nor does `{null}`, which Svelte's parser skips, in markup it parses or
    // in Python's: compiled as one, a component nothing made an element was.
    test.for([['<p>x</p>'], ['<p>{a if b else c}</p>']])('nor does customElement={null}, before %s', ([markup]) => {
        expect(compileOptionsFor(`<svelte:options customElement={null} />\n${markup}`)).toBeUndefined();
    });

    test('and names no directive module', () => {
        expect(directiveHeads('<!-- <p in:old.fade>a</p> -->\n<p in:fx.fade>a</p>')).toEqual(['fx']);
    });
});

// Nor does one in a script's string: an option and a directive are the markup's.
describe('a declaration in a string of a script', () => {
    const quoted = (text) => `<script module>\n    const example = '${text}';\n</script>\n`;

    test('does not make a custom element', () => {
        expect(compileOptionsFor(quoted('<svelte:options customElement="my-tag" />') + '<p>x</p>')).toBeUndefined();
    });

    test('and names no directive module', () => {
        expect(directiveHeads(quoted('<p in:old.fade>a</p>') + '<p in:fx.fade>a</p>')).toEqual(['fx']);
    });

    test('nor does one quoted in an attribute or an expression', () => {
        const option = '<svelte:options customElement="my-tag" />';
        expect(compileOptionsFor(`<div title='${option}'>x</div>`)).toBeUndefined();
        expect(compileOptionsFor(`<p>{'${option}'}</p>`)).toBeUndefined();
        // On a tag whose name starts past ASCII, which is a tag to Svelte.
        expect(compileOptionsFor(`<Étiquette title='${option}' />`)).toBeUndefined();
    });

    // An expression ends where its brace closes, strings and nested braces
    // stepped over: a template literal and a Python expression holding a dict
    // made a custom element of a component that only displays the tag.
    test('nor one in a template literal or beside a dict, where the real one still does', () => {
        const option = "<svelte:options customElement='fake-name' />";

        expect(compileOptionsFor(`<p>{\`${option}\`}</p>`)).toBeUndefined();
        expect(compileOptionsFor(`<p>{"${option}" if {"x": 1} else ""}</p>`)).toBeUndefined();
        expect(
            compileOptionsFor('<svelte:options customElement={{ tag: "my-tag", props: { size: { type: "Number" } } }} />')
        ).toEqual({ customElement: true });
    });

    // A JavaScript expression by JavaScript's rules, as Svelte's parser reads
    // it: a brace in a comment, or in a template literal inside another, ended
    // the expression for the scanner made for Python.
    test('nor one beside a brace in a JavaScript comment or a nested template literal', () => {
        const option = '<svelte:options customElement="fake-name" />';

        for (const source of [
            `<p>{/* } */ '${option}'}</p>`,
            `<p>{// }\n '${option}'}</p>`,
            `<p>{\`\${\`}\`} ${option}\`}</p>`
        ]) {
            expect(parse(source, { modern: true }).options).toBeNull();
            expect(compileOptionsFor(source)).toBeUndefined();
        }
    });
});

// A script's attributes are read as names and values: a value is not a name.
describe('the attributes that select a script', () => {
    test('a word module inside another attribute does not make the module script', () => {
        const source =
            '<script lang="py" generics="T extends { module: string }">\nx = 1\n</script>\n' +
            "<script module>\n    const shared = 'ok';\n</script>";

        expect(moduleImports(source)).toEqual(['shared']);
    });

    test('lang=py inside another attribute does not make a Python script', () => {
        expect(pythonScript('<script title="lang=py">\nconst x = 1;\n</script>')).toBeNull();
    });

    test('control: context="module" still does', () => {
        expect(moduleImports("<script context=\"module\">\n    const shared = 'ok';\n</script>")).toEqual(['shared']);
    });
});

// Where a script stands, as Svelte's parser decides it: at the root it is the
// component's, inside an element or a block it is an element, and in a string,
// an attribute's value or a comment it is text.
describe('the script of a component', () => {
    const PYTHON = "<script lang='py'> x = 1 </script>";
    const MODULE = "<script module> const shared = 'ok'; </script>";

    test.for([
        ['an element', (block) => `<div>${block}</div>`],
        ['a component named as a void element', (block) => `<Input>${block}</Input>`],
        ['a block', (block) => `{#if shown}${block}{/if}`],
        ['a Python string', (block) => `{"${block}"}`],
        ['an attribute', (block) => `<input title="> ${block}">`],
        ['a comment', (block) => `<!-- ${block} -->`]
    ])('is not one in %s', ([, around]) => {
        expect(pythonScript(around(PYTHON))).toBeNull();
        expect(moduleImports(around(MODULE))).toEqual([]);
    });

    test('control: after the markup, once its elements close, it is', () => {
        const before = '<div><p>a</p></div><br><span />{#if shown}<Input />{/if}\n';

        expect(pythonScript(before + PYTHON)).not.toBeNull();
        expect(moduleImports(before + MODULE)).toEqual(['shared']);
    });
});

// The pass itself: every expression the markup reads becomes a call to a hidden
// function, and the block syntax around it survives untouched.
describe('pythonExpressions', () => {
    const rewrite = (markup) => {
        const defs = [];
        const out = pythonExpressions(markup, collector(defs));

        return { out, defs };
    };

    // Read from its derived while it reads only Python's, and afresh once it
    // reads JavaScript's own data, which nothing follows; the derived declared
    // at the markup's end.
    test('an interpolation becomes a call', () => {
        const { out, defs } = rewrite('<p>{count}</p>');
        const fresh = "__brycomp_pybridge.reading(__brycomp_expr_reread, '__brycomp_expr_0', () => __brycomp_expr_0())";
        const afresh = "__brycomp_pybridge.reading(__brycomp_expr_reread, '__brycomp_expr_0', this.expression, this.held)";

        // `__brycomp_text` is the wrapper an interpolation gets: Python's str(), so a
        // list renders `['a']` rather than JavaScript's `a`.
        expect(out).toBe(
            '<p>{(__brycomp_expr_reread.__brycomp_expr_0 ? __brycomp_expr_0_read.value : __brycomp_expr_0_memo)}</p>' +
                `{const __brycomp_expr_0_memo = $derived(${fresh})}` +
                `{const __brycomp_expr_0_read = { expression: () => __brycomp_expr_0(), held: () => __brycomp_expr_0_memo, get value() { return ${afresh}; } }}`
        );
        expect(defs[0]).toContain('return __brycomp_text(count)');
    });

    test('a block keeps its syntax and rewrites only its expression', () => {
        const { out } = rewrite('{#if items}<p>x</p>{/if}');

        expect(out).toMatch(/^\{#if .*\}<p>x<\/p>\{\/if\}$/);
        expect(out).not.toContain('{#if items}');
    });

    test('an {#each} names its row, and the row is in scope below', () => {
        const { out, defs } = rewrite('{#each items as it}<li>{it}</li>{/each}');

        expect(out).toContain(' as it');
        expect(defs.some((one) => one.startsWith('def __brycomp_expr_1(it):'))).toBe(true);
    });

    test('text around the expressions is left alone', () => {
        const { out } = rewrite('<p>before {x} after</p>');

        expect(out).toContain('before ');
        expect(out).toContain(' after');
    });
});

// The block vocabulary. Each one declares names, holds an expression, or both,
// and the pass has to tell which is which — a name is not compiled, an
// expression is. These were the paths nothing reached.
describe('the blocks that declare names', () => {
    const rewrite = (markup) => {
        const defs = [];
        const out = pythonExpressions(markup, collector(defs));

        return { out, defs };
    };

    // Both names are in scope; each expression takes only the one it reads.
    test('{#each} with an index declares both names', () => {
        const { defs } = rewrite('{#each rows as row, i}<li>{row}{i}</li>{/each}');

        expect(defs.some((one) => /^def __brycomp_expr_\d+\(row\):/m.test(one))).toBe(true);
        expect(defs.some((one) => /^def __brycomp_expr_\d+\(i\):/m.test(one))).toBe(true);
        expect(rewrite('{#each rows as row, i}<li>{row * i}</li>{/each}').defs.some(
            (one) => /^def __brycomp_expr_\d+\(row, i\):/m.test(one)
        )).toBe(true);
    });

    test('{#each} keyed evaluates the key in the row’s scope', () => {
        const { out, defs } = rewrite('{#each rows as row (row.id)}<li>{row}</li>{/each}');

        expect(out).toContain('(__brycomp_rows_1.noted(__brycomp_index_1, __brycomp_expr_');
        expect(defs.some((one) => one.includes('__brycomp_key(row.id)'))).toBe(true);
    });

    test('{#await} splits the promise from the name it declares', () => {
        const { out, defs } = rewrite('{#await later() then value}{value}{/await}');

        expect(out).toMatch(/\{#await __brycomp_expr_py_\d+\(\) then value\}/);
        expect(defs.some((one) => /^def __brycomp_expr_\d+\(value\):/m.test(one))).toBe(true);
    });

    // The split is made at depth zero, so a `then` inside the call's own string
    // is not mistaken for the clause.
    test('{#await} is not cut inside its own string', () => {
        const { out } = rewrite('{#await f(" then ")}waiting{/await}');

        expect(out).toMatch(/^\{#await __brycomp_expr_py_\d+\(\)\}waiting\{\/await\}$/);
    });

    test('{:then} and {:catch} cross unchanged', () => {
        const { out } = rewrite('{#await p}w{:then value}{value}{:catch failure}{failure}{/await}');

        expect(out).toContain('{:then value}');
        expect(out).toContain('{:catch failure}');
    });

    test('{#snippet} declares its parameters and holds no expression', () => {
        const { out, defs } = rewrite('{#snippet row(item, index)}<li>{item}</li>{/snippet}');

        expect(out).toContain('{#snippet row(__brycomp_argument_0, __brycomp_argument_1)}');
        // A bare parameter reads its argument where it is read, as Svelte's
        // own does, and declares nothing.
        expect(out).toContain('__brycomp_pybridge.received(__brycomp_pybridge.param(__brycomp_argument_0, __brycomp_snippet_0, 0))');
        expect(out).not.toContain('{const item');

        // Its own name comes first: it lives in the scope that encloses the
        // block, and an enclosing scope reaches into it.
        expect(defs.some((one) => /^def __brycomp_expr_\d+(?:_late)?\(item\):/m.test(one))).toBe(true);
    });

    // `{x = e}` and `{y => e}` are the two signs the script already uses, put in
    // the markup. Svelte spells them `{let x = …}` and `{const y = $derived(…)}`,
    // which are JavaScript keywords in a Python file.
    test('{y => e} declares a derived and compiles its value', () => {
        const { out, defs } = rewrite('{#each rows as row}{half => row / 2}{half}{/each}');

        expect(out).toContain('{const half = $derived(');
        expect(defs.some((one) => one.includes('row / 2'))).toBe(true);
    });

    // `$state.raw` and never `$state`: the latter deep-proxies, and a Brython
    // object behind a JavaScript proxy fails its own type checks. Measured on
    // 5.56.9, one that nothing writes to compiles to a bare binding anyway, so
    // the powerful form costs nothing when the power is unused.
    test('{x = e} declares state, raw', () => {
        const { out } = rewrite('{n = 2}<p>{n}</p>');

        expect(out).toContain('{let n = $state.raw(');
        expect(out).not.toContain('$state(');
    });

    test('and the name it declares enters the scope after it, never before', () => {
        const { defs } = rewrite('{#each rows as row}{half => row / 2}{half}{/each}');

        // The declaration reads the block's name and not its own; the
        // interpolation after it reads the declaration and not the block's.
        expect(defs.some((one) => /^def __brycomp_expr_py_\d+\(row\):/m.test(one))).toBe(true);
        expect(defs.some((one) => /^def __brycomp_expr_\d+(?:_late)?\(half\):/m.test(one))).toBe(true);
    });

    // The sign has to be an assignment, not a comparison or a keyword argument.
    test('and a comparison is not a declaration', () => {
        for (const one of ['{a == b}', '{a <= b}', '{a != b}', '{f(a=1)}', '{d["k"]}']) {
            expect(rewrite(one).out, one).not.toContain('$state.raw');
        }
    });

    // A `bind:` on a name the markup declared cannot be written by the pair's
    // setter: the generated `def` receives that name as a *parameter*, so the
    // write would land on the parameter and die with the call. Svelte knows how
    // to write those, so the setter writes the name itself; the read still goes
    // through Python, since the cell holds a Python value. What it writes is
    // followed as what the declaration put there is (`__brycomp_pybridge.state`).
    test('a bind: on a markup name is written by Svelte and read through Python', () => {
        expect(rewrite('{draft = name}<input bind:value={draft} />').out).toMatch(
            /bind:value=\{__brycomp_pybridge\.boundRead\(\(\) => __brycomp_expr_scalar_\d+\(__brycomp_follow\(draft\)\)\), \(__brycomp_value\) => draft = __brycomp_pybridge\.state\(__brycomp_pyBind\(__brycomp_value\)\)\}/
        );
        expect(rewrite('{value = ""}<input bind:value />').out).toContain(
            '(__brycomp_value) => value = __brycomp_pybridge.state(__brycomp_pyBind(__brycomp_value))'
        );
    });

    // Same failure, and it was there before markup declarations existed: an
    // `{#each}` alias is a parameter too. Svelte refuses a write to one in
    // runes mode, the pair's as it does the bare binding's.
    test('and so is one on a block s own alias', () => {
        expect(rewrite('{#each xs as row}<input bind:value={row} />{/each}').out).toContain(
            '(__brycomp_value) => row = __brycomp_pybridge.state(__brycomp_pyBind(__brycomp_value))'
        );
    });

    test('while a target the script owns keeps the pair', () => {
        const { out } = rewrite('<input bind:value={name} />');

        expect(out).toContain('__brycomp_expr_set_');
        expect(rewrite('<input bind:value={obj.field} />').out).toContain('__brycomp_expr_set_');
    });

    // `:=` writes through the namespace, which holds the script's names and
    // nothing else, so a markup name of the same spelling would be written in
    // the wrong scope. Refused rather than sent there.
    test('the walrus refuses a name the markup declared', () => {
        expect(() => rewrite('{open = False}<button onclick={(open := not open)}>x</button>'))
            .toThrow(/declared by the markup/);
    });

    // Only a write: the text `__brycomp_assign("open"` in a string, or at the end of a
    // name, `record__assign("open", open)`, writes nothing, and the handler was
    // refused; a walrus in an f-string's field writes.
    test.for([
        ['a string', `<button onclick={lambda: show('|__brycomp_assign("open", 1)')}>x</button>`, false],
        ['a name', '<button onclick={lambda: record__assign("open", open)}>x</button>', false],
        ['an f-string field', '<button onclick={lambda: show(f"{(open := 1)}")}>x</button>', true]
    ])('the text of a write to a markup name, in %s, is refused only where it writes', ([, handler, refused]) => {
        const run = () => rewrite(`{open = False}${handler}`);

        if (refused) expect(run).toThrow(/declared by the markup/);
        else expect(run).not.toThrow();
    });

    test('and still writes one the script owns', () => {
        expect(rewrite('<button onclick={(open := not open)}>x</button>').out).toContain(
            '__brycomp_event('
        );
    });

    test('{:else if} compiles its condition through truthy', () => {
        const { defs } = rewrite('{#if a}x{:else if b}y{/if}');

        expect(defs.some((one) => one.includes('__brycomp_truthy(b)'))).toBe(true);
    });

    test('{:else} alone crosses unchanged', () => {
        expect(rewrite('{#if a}x{:else}y{/if}').out).toContain('{:else}');
    });
});

// `{@render}` takes a call, and each of its arguments is an expression of its
// own — a comma inside one of them is not a separator.
describe('{@render}', () => {
    const rewrite = (markup) => {
        const defs = [];
        return { out: pythonExpressions(markup, collector(defs)), defs };
    };

    // An argument that calls nothing, handed inside a getter Svelte does not
    // look into, so it is read again at each read of its parameter, as
    // Svelte's own is; one that calls something is held as Svelte holds it.
    const READ = String.raw`\(\{ get value\(\) \{ return __brycomp_expr_py_\d+\(\); \} \}\)\.value`;
    const pattern = (text) => new RegExp(text.replaceAll('READ', READ));

    test('each argument is compiled separately', () => {
        const { out } = rewrite('{@render row(item, index)}');

        expect(out).toMatch(pattern(String.raw`\(READ, READ\)\}$`));
    });

    test('a comma inside an argument is not a separator', () => {
        const { out, defs } = rewrite('{@render row(f(a, b))}');

        expect(out).toMatch(/\(__brycomp_expr_py_\d+\(\)\)\}$/);
        expect(defs.some((one) => one.includes('f(a, b)'))).toBe(true);
    });

    // Svelte hands a snippet its arguments by position: `b=2` was compiled as
    // the expression `(b=2)`, a syntax error. A comparison is an expression.
    test('an argument a call names is refused, and a comparison is none', () => {
        expect(() => rewrite('{@render row(1, b=2)}')).toThrow('`b=2` names its argument');
        expect(() => rewrite('{@render row(1, b == 2, f(c=3))}')).not.toThrow();
    });

    // Nor a spread, which Svelte refuses (`render_tag_invalid_spread_argument`):
    // `(*args)` was refused in the words of a text nobody wrote.
    test.for(['*args', '**kw'])('an argument %s is refused as a spread', (spread) => {
        expect(() => rewrite(`{@render row(${spread})}`)).toThrow(
            `\`${spread}\` unpacks its arguments: Svelte hands a snippet its arguments by position`
        );
    });

    // A snippet the markup declares is Python and is handed Python values,
    // called by its name.
    test('a snippet the markup declares keeps its arguments Python', () => {
        const { out } = rewrite('{#snippet row(x)}{x}{/snippet}{@render row(half)}');

        expect(out).toMatch(pattern(String.raw`\{@render row\(READ\)\}$`));
    });

    // Any other may be a Python parent's or a JavaScript one's, so the snippet
    // rendered decides, handed Python values: `children`, an alias, and an
    // attribute, read as Python reads one.
    test('a name the markup does not declare is decided by the snippet rendered', () => {
        const { out } = rewrite('{@render other?.(half)}');

        expect(out).toMatch(pattern(String.raw`^\{@render __brycomp_pybridge\.snippet\(__brycomp_expr_py_\d+\(\), \[\]\)\?\.\(READ\)\}$`));
    });

    test('a name beside the markup snippets, or an attribute, is decided by the snippet rendered', () => {
        const { out } = rewrite('{#snippet row(x)}{x}{/snippet}{@render other?.(half)}{@render holder.fn(half)}');

        expect(out).toMatch(
            pattern(
                String.raw`\{@render __brycomp_pybridge\.snippet\(__brycomp_expr_py_\d+\(\), \[row\]\)\?\.\(READ\)\}\{@render __brycomp_pybridge\.snippet\(__brycomp_expr_py_\d+\(\), \[row\]\)\(READ\)\}$`
            )
        );
    });

    // The call is the last group, not the first parenthesis: a grouped callee
    // and a factory's call are the callee, compiled whole, and what follows them
    // are the arguments, Python too.
    test('a grouped callee and a factory are read whole, and the last group is the call', () => {
        const { out, defs } = rewrite('{@render (first)(x)}{@render pick(a, b)(True)}');

        expect(out).toMatch(
            pattern(
                String.raw`^\{@render __brycomp_pybridge\.snippet\(__brycomp_expr_py_\d+\(\), \[\]\)\(READ\)\}\{@render __brycomp_pybridge\.snippet\(__brycomp_expr_py_\d+\(\), \[\]\)\(READ\)\}$`
            )
        );
        expect(defs.some((one) => one.includes('pick(a, b)'))).toBe(true);
        expect(defs.some((one) => one.includes('True'))).toBe(true);
    });

    test('a snippet rendered without arguments is called with none', () => {
        expect(rewrite('{@render row()}').out).toBe('{@render __brycomp_pybridge.snippet(__brycomp_expr_py_0(), [])()}');
    });

    // A snippet this markup declares says it is Python's first of all, and only
    // then takes its arguments apart, by position, a pattern and a default
    // included: Svelte is handed plain parameters and reads none of them first.
    // A positional pattern's row is taken apart once, and its elements are read
    // where they are read (`unpackPositional`).
    test('a snippet the markup declares announces itself, then takes its arguments apart', () => {
        const { out } = rewrite('{#snippet row([x, z], y=1)}{y}{/snippet}');

        expect(out).toMatch(
            /^\{#snippet row\(__brycomp_argument_0, __brycomp_argument_1\)\}\{let __brycomp_snippet_0 = __brycomp_pybridge\.pythonSnippet\(row\)\}\{const __brycomp_unpacked_0 = \$derived\(__brycomp_pybridge\.param\(__brycomp_argument_0, __brycomp_snippet_0, 0\)\)\}\{const __brycomp_unpacked_1 = \$derived\(__brycomp_pybridge\.positional\(__brycomp_unpacked_0, 2\)\)\}\{const y = \$derived\(__brycomp_pybridge\.param\(__brycomp_argument_1, __brycomp_snippet_0, 1, \(\) => __brycomp_expr_lazy_\d+\(/
        );
    });

    // Alone it is Svelte's, and crosses unchanged; the names it takes are read
    // by Python, which `debug-tag.test.js` runs.
    test('{@debug} alone crosses unchanged', () => {
        expect(rewrite('{@debug}').out).toBe('{@debug}');
    });

    // A `>` of the text before a `{@debug}` is no end of a tag: with no `<`
    // before it at all, `x -> {@debug x}` was taken for one, and the pass threw
    // looking for its name. What it renders is `debug-tag.test.js`'s.
    test.for([['x -> {@debug x} done'], ['x -> {@debug x} {@debug x} done']])('%s compiles', ([markup]) => {
        expect(() => rewrite(markup)).not.toThrow();
    });
});

// An attribute is not a text node: what goes in one may be a value rather than
// its rendering, a directive whose name is Python, or a spread. Each shape has
// its own wrapper, and getting them wrong is how JavaScript leaks into a
// template.
describe('the attribute pass', () => {
    const rewrite = (markup) => {
        const defs = [];
        return { out: pythonExpressions(markup, collector(defs)), defs };
    };

    test('an interpolation inside a quoted value', () => {
        const { out, defs } = rewrite('<p class="row {kind}">x</p>');

        expect(out).toMatch(read('class="row \\{', '\\}"'));
        expect(defs[0]).toContain('__brycomp_text(kind)');
    });

    // The value itself, not its rendering: `data-v={items}` must carry the list.
    test('a bare attribute value keeps the value', () => {
        const { defs } = rewrite('<p data-v={items}>x</p>');

        expect(defs[0]).not.toContain('__brycomp_text');
    });

    test('class: takes a condition, so it goes through truthy', () => {
        const { defs } = rewrite('<p class:active={current == "a"}>x</p>');

        expect(defs.some((one) => one.includes('__brycomp_truthy'))).toBe(true);
    });

    // HTML lets an attribute follow a quoted value with no space, and Svelte's
    // parser follows HTML. Five sites decided where a name begins and two read a
    // class that did not exclude the quote, so `title="y"onclick` was the name
    // and matched no rule at all.
    test.for([
        ['a handler', '<b title="y"onclick={go}>x</b>', /onclick=\{function \(\.\.\.\$\$args\) \{ __brycomp_event\(/],
        ['a binding', '<input title="y"bind:value={x}>', /bind:value=\{__brycomp_pybridge\.boundRead\(\(\) =>/],
        ['the shorthand', "<input title='y'bind:value>", /bind:value=\{__brycomp_pybridge\.boundRead\(\(\) =>/],
        ['a class', '<b title="y"class:on={x}>x</b>', read('class:on=\\{', '\\}')]
    ])('%s keeps its rule with no space before it', ([, markup, shape]) => {
        expect(rewrite(markup).out).toMatch(shape);
    });

    test('and let: is still refused there', () => {
        expect(() => rewrite('<b title="y"let:a={x}>x</b>')).toThrow(/Svelte 4 slot syntax/);
    });

    // Svelte accepts a space after the `=`, and its own parser fixture
    // `attribute-with-whitespace` is such a line. The attribute was read off what
    // had been written with a pattern anchored at `=`, so a space meant nothing
    // matched: every rule was skipped and the value fell through to the
    // shorthand expansion, which wrote `title= x={…}`. Svelte then answered
    // `Expected token >` about a token the author never typed.
    test.for([
        ['a handler', '<b onclick= {go}>x</b>', /onclick= \{function \(\.\.\.\$\$args\) \{ __brycomp_event\(/],
        ['a binding', '<input bind:value= {x}>', /bind:value= \{__brycomp_pybridge\.boundRead\(\(\) =>/],
        ['a class', '<b class:on= {x}>x</b>', read('class:on= \\{', '\\}')],
        ['a plain attribute', '<b title= {x}>x</b>', read('title= \\{', '\\}')]
    ])('%s keeps its rule across a space after the =', ([, markup, shape]) => {
        expect(rewrite(markup).out).toMatch(shape);
    });

    // Python's spelling, because Python has one. What comes out is
    // JavaScript's `...`, since that is what Svelte reads.
    test('a spread is written the Python way and compiled as one expression', () => {
        const { out, defs } = rewrite('<div {**attrs}></div>');

        expect(out).toMatch(read('\\{\\.\\.\\.', '\\}'));
        expect(defs[0]).toContain('attrs');
    });

    test('and `...` in that position is refused, naming the Python spelling', () => {
        expect(() => rewrite('<div {...attrs}></div>')).toThrow(/\{\*\*attrs\}/);
        expect(() => rewrite('<div {...attrs}></div>')).toThrow(/Ellipsis/);
    });

    // The other position. A spread fills a tag's attributes, so outside a tag
    // there is nothing for it to spread into, in either spelling. Left to fall
    // through, `{**attrs}` reached Brython as `__brycomp_text(**attrs)` and the author
    // read a syntax error about a missing comma, on a line they never wrote.
    test.for([['the Python spelling', '**'], ['the JavaScript one', '...']])(
        'a spread outside a tag is refused, in %s',
        ([, marker]) => {
            expect(() => rewrite(`<p>{${marker}attrs}</p>`)).toThrow(/svelthon — /);
            expect(() => rewrite(`<p>{${marker}attrs}</p>`)).toThrow(/\{\*\*attrs\}/);
        }
    );

    test('and the one written with `...` is told about Ellipsis as well', () => {
        expect(() => rewrite('<p>{...attrs}</p>')).toThrow(/Ellipsis/);
        expect(() => rewrite('<p>{**attrs}</p>')).not.toThrow(/Ellipsis/);
    });

    // `...` is refused where a spread would go, and nowhere else: it is a Python
    // object, and it keeps its meaning wherever an expression is read.
    test('`...` stays Python\u2019s Ellipsis in an expression', () => {
        expect(rewrite('<p>{...}</p>').out).toMatch(read('\\{', '\\}'));
        expect(rewrite('<p>{[..., 1]}</p>').defs[0]).toContain('[..., 1]');
    });

    test('a shorthand attribute keeps its name and gains a value', () => {
        expect(rewrite('<input {value} />').out).toMatch(read('value=\\{', '\\}'));
        expect(rewrite('<input {value} />').out).toContain('__brycomp_expr_scalar_');
    });

    // And it compiles to exactly what the long spelling does.
    test.for(['<input {value} />', '<a {href}>x</a>', '<button {onclick}>x</button>', '<Child {oncalculate} />', '<Child {cb} />'])(
        'the shorthand %s compiles as its long spelling',
        (short) => {
            const name = short.match(/\{(\w+)\}/)[1];
            const long = short.replace(`{${name}}`, `${name}={${name}}`);

            expect(rewrite(short).out).toBe(rewrite(long).out);
        }
    );

    // `class:active` is Svelte's `class:active={active}`. Unexpanded, Svelte read
    // the raw cell with JavaScript's truth, so None and `[]` set the class.
    test.for([
        ['<p class:active>x</p>', '<p class:active={active}>x</p>'],
        ['<p class:active></p>', '<p class:active={active}></p>'],
        ['<p style:color>x</p>', '<p style:color={color}>x</p>'],
        ['<p style:color|important>x</p>', '<p style:color|important={color}>x</p>']
    ])('the directive shorthand %s compiles as its long spelling', ([short, long]) => {
        expect(rewrite(short).out).toBe(rewrite(long).out);
    });

    // Three attribute kinds that are not expressions. Two of them were compiled
    // as if they were, and each failure lands in someone else's compiler with a
    // message about a line the author never wrote.
    //
    // `bind:group` is the same shape as the spread and the accented name: a rule
    // wired into one of two spellings. The long form has refused the pair from
    // the start, for the reason written above `GROUP_DIRECTIVE`, and the
    // shorthand went round it.
    test('bind:group refuses the pair in both spellings', () => {
        // The binding is named as Python reads it, its tree, which the bare
        // spelling gives as `group` — its own name.
        const action =
            /__brycomp_pybridge\.groupAttach\(\(\) => \(\{ current: __brycomp_expr_py_\d+\(\), write: \(__brycomp_value\) => __brycomp_expr_set_\d+\(__brycomp_pyBind\(__brycomp_value\)\), chosen: undefined, fielded: false, binding: "Name\(\\"(choix|group)\\",Load\(\)\)", scope: __brycomp_py, where: \[\], spread: false \}\)\)/;

        expect(rewrite('<input bind:group={choix}>').out).toMatch(action);
        expect(rewrite('<input bind:group>').out).toMatch(action);
    });

    // `<mfenced>`, which MathML Core left out and no browser draws, the one
    // element whose attribute of the boolean table, `open`, is text: refused,
    // saying what to write, where a delimiter was written `"true"`. The element
    // alone, as Svelte tells one: a component of that name is the author's.
    test('an mfenced is refused as obsolete, saying to write its delimiters as mo', () => {
        expect(() => rewrite('<math><mfenced open={left}><mi>x</mi></mfenced></math>')).toThrow(/`<mfenced>` is obsolete.*`<mo>`/);
        expect(() => rewrite('<Mfenced label={label} />')).not.toThrow();
    });

    // Once on an element, as Svelte allows it (`attribute_duplicate`): where the
    // tag writes `checked` itself, no second `checked` stood in the way, and a
    // control in two groups was taken from each by the other.
    test('a second bind:group on one element is refused, as Svelte refuses it', () => {
        for (const written of ['checked={False}', 'bind:checked={on}']) {
            expect(() => rewrite(`<input type="checkbox" ${written} bind:group={left} bind:group={right}>`)).toThrow(
                /`bind:group` is written twice on one element.*attributes need to be unique/
            );
        }
        expect(() => rewrite('<input type="checkbox" checked={False} bind:group={left}>')).not.toThrow();
    });

    // Svelte takes an unquoted attribute value with an interpolation glued onto
    // it. The name was read backwards from the `=` and the value forwards from
    // the `{`, and the text between them went into neither: `red` was swallowed
    // into a name nobody wrote, and Svelte answered `Expected token >` about a
    // token the author never typed. Every quoted spelling was already right.
    test('an unquoted value keeps the text before its interpolation', () => {
        const { out, defs } = rewrite('<div style:color=red{variable}></div>');

        expect(out).toMatch(read('style:color=red\\{', '\\}'));
        expect(out).not.toContain('redvariable');

        // The same wrapper the quoted spelling gets: what is written beside text
        // is text, so Python's `str()` and not JavaScript's.
        expect(defs.join('\n')).toContain('__brycomp_text(variable)');
    });

    // Every word of the argument for rewriting `bind:group` into an action is
    // about `<input>`. A component has no group machinery: Svelte reads the
    // directive there as the prop of that name. The rewrite was applied to the
    // tag kind it was never written for, and Svelte refused its own output.
    // `<svelte:self>` in a component written in Python is that component, and is
    // handed the Python value, a float as a float, as any Python child is.
    test('<svelte:self> is handed the Python values', () => {
        expect(rewrite('<svelte:self value={x} />').out).toBe(`<svelte:self value={__brycomp_expr_child_0_read.value} />${handed('__brycomp_expr_child_0')}`);
    });

    test('bind:group on a component is a prop binding, not an action', () => {
        const pair = /bind:group=\{__brycomp_pybridge\.crossing\[__brycomp_pybridge\.pair\(/;

        expect(rewrite('<Card bind:group={chosen} />').out).toMatch(pair);
        expect(rewrite('<Card bind:group={chosen} />').out).not.toContain('groupAttach');
        expect(rewrite('<forms.Card bind:group={chosen} />').out).toMatch(pair);
        expect(rewrite('<input bind:group={chosen}>').out).toContain('__brycomp_pybridge.groupAttach(');
    });

    // Svelte refuses the read/write pair for a binding called `group` wherever
    // it is written, so the expression has to be one it can read itself.
    test('and only a plain name, since Svelte has to read it', () => {
        expect(() => rewrite('<Card bind:group={row.pick} />')).toThrow(/can only bind a plain name/);
    });

    // The tag's own value, which is the only attribute a directive reads beside
    // itself: a DOM value is text, so the action cannot ask the node for it. It
    // is passed on either side of the binding.
    // The tag's value goes with the binding, and to the server for `checked`,
    // whether written longhand, as the shorthand or as a lone interpolation
    // between quotes, each marked as the field's own, which the browser reads
    // off the element, as is text holding an interpolation; static text is
    // the node's. The value goes as Python's, which the group compares as
    // Python does.
    test('and takes the tag value with it', () => {
        const served = /checked=\{__brycomp_pybridge\.groupChecked\(\(\) => __brycomp_expr_py_\d+\(\), \(\) => __brycomp_expr_py_\d+\(\), (?:true|false)\)\}/;
        // The field's value a getter, which only the group's read of what it
        // follows evaluates.
        const action = /__brycomp_pybridge\.groupAttach\(\(\) => \(\{ .+, get chosen\(\) \{ return __brycomp_expr_py_\d+\(\); \}, fielded: true, binding: "(?:[^"\\]|\\.)*", scope: __brycomp_py, where: \[\], spread: false \}\)\)/;

        for (const tag of [
            '<input bind:group={choix} value={n}>',
            '<input value={n} bind:group={choix}>',
            '<input bind:group value={n}>',
            '<input {value} bind:group={choix}>',
            '<input value="{n}" bind:group={choix}>'
        ]) {
            expect(rewrite(tag).out).toMatch(served);
            expect(rewrite(tag).out).toMatch(action);
        }

        // Static text as it declares it, which an action writing the node's
        // `value` does not move.
        expect(rewrite('<input bind:group={choix} value="a">').out).toMatch(/, chosen: "a", fielded: false, /);
        expect(rewrite('<input bind:group={choix}>').out).toMatch(/, chosen: undefined, fielded: false, /);
        expect(rewrite('<input bind:group={choix} value="a-{n}">').out).toMatch(/, get chosen\(\) \{ return "a-" \+ __brycomp_expr_\d+\(\); \}, fielded: true, /);
    });

    // Svelte reads `<svelte:options>` at compile time and requires literals, so
    // its values are configuration rather than expressions and stay untouched.
    // The quoted spelling always worked, having no braces to catch the eye; the
    // object form of `customElement`, which is how shadow mode and props are
    // configured, came out as `customElement={__brycomp_expr_0()}` and Svelte answered
    // that it must be a string literal.
    test.for([
        ['<svelte:options runes={False} />'],
        ['<svelte:options customElement={{"tag": "x"}} />'],
        ['<svelte:options namespace="svg" />']
    ])('%s is left alone', ([body]) => {
        expect(rewrite(body).out).toBe(body);
    });

    // Svelte 4 slot syntax, which snippets replaced. Refused rather than passed
    // through, which is this pass's rule for anything it does not handle, and
    // here the rule earns itself: `let:item={row}` compiled to a call and Svelte
    // died inside itself on `Cannot read properties of undefined (reading
    // 'map')`, while `let:item` on its own declared a name no expression of ours
    // can see.
    test.for([['<Card let:item={row}>a</Card>'], ['<Card let:item>a</Card>']])(
        '%s is refused',
        ([body]) => {
            expect(() => rewrite(body)).toThrow(/^svelthon — /);
            expect(() => rewrite(body)).toThrow(/\{#snippet/);
        }
    );

    test('bind: gets a getter and a setter', () => {
        const { out, defs } = rewrite('<input bind:value={name} />');

        expect(out).toContain('() =>');
        expect(defs.some((one) => one.startsWith('def __brycomp_expr_set_'))).toBe(true);
    });

    test('{@html} renders through Python’s str, a TrustedHTML aside', () => {
        const { out, defs } = rewrite('{@html markup_text}');

        expect(out).toMatch(/\{@html __brycomp_expr_\d+\(\)\}/);
        expect(defs[0]).toContain('__brycomp_html(markup_text)');
    });

    test('a comment is not scanned for expressions', () => {
        expect(rewrite('<!-- {not_an_expression} -->').out).toBe('<!-- {not_an_expression} -->');
    });
});

// A construct left unhandled would cross into the output as JavaScript. The pass
// refuses instead — the rule the project applies everywhere, and the reason five
// leaks were closed at once when the catch-all branches went.
describe('an unknown construct is refused, never passed through', () => {
    const rewrite = (markup) => pythonExpressions(markup, collector([]));

    test.for([
        ['{#nope x}y{/nope}', 'block', 'if, each, key, await, snippet'],
        ['{#if a}x{:nope}y{/if}', 'clause', 'else, then, catch'],
        ['{@nope x}', 'tag', 'html, render, debug']
    ])('an unknown %s', ([markup, kind, known]) => {
        expect(() => rewrite(markup)).toThrow(new RegExp(`is not a ${kind} Svelthon knows`));
        expect(() => rewrite(markup)).toThrow(known);
    });

    test('the message says why it is refused rather than ignored', () => {
        expect(() => rewrite('{@nope x}')).toThrow(/would\s+cross as JavaScript/);
    });

    // A Python comment runs to the end of its line: on one line with the brace,
    // it takes the brace. Said in Python's terms, wherever the brace is.
    test.for([
        ['in the text', '<p>{name  # the name}</p>'],
        ['in a tag', '<input bind:value={name  # the name} />'],
        ['after a tag', '{@render greet(name)  # a word}']
    ])('a comment that takes the closing brace is refused %s', ([, markup]) => {
        expect(() => rewrite(markup)).toThrow(/takes the closing `\}` with it.*on the next line/);
    });

    test('control: a # inside a string takes nothing', () => {
        expect(() => rewrite('<p>{"#1 of " + name}</p>')).not.toThrow();
    });

    // The comment begins at its `#`, past a string written before it, and only
    // a comment takes the brace: a `}` inside a string of a brace left open is
    // no brace a comment took.
    test('a comment straight after a string takes the brace, and a brace in a string is no comment', () => {
        expect(() => rewrite('<p>{"a"#c}</p>')).toThrow(/takes the closing `\}` with it/);
        expect(() => rewrite('<p>{name + "}"</p>')).not.toThrow(/takes the closing `\}` with it/);
    });

    // A brace no brace closes is an error for Svelte too, which read the rest
    // as JavaScript and said `Unterminated regular expression` of `{a</p>`.
    test('a brace nothing closes is refused as one', () => {
        expect(() => rewrite('<p>{a</p>')).toThrow(/this `\{` opens an expression that no `\}` closes/);
        expect(() => rewrite('<p>{name + "}"</p>')).toThrow(/this `\{` opens an expression that no `\}` closes/);
    });

    // A name the template declares is bound in the code it becomes, which binds
    // no word JavaScript reserves: Svelte refused it in its own words, at a
    // column of the code the markup pass wrote.
    test.for([
        ['an item', '<ul>{#each xs as eval}<li>{eval}</li>{/each}</ul>', 'eval'],
        ['an index', '<ul>{#each xs as x, let}<li>{x}</li>{/each}</ul>', 'let'],
        ["a snippet's parameter", '{#snippet row(arguments)}<p>{arguments}</p>{/snippet}', 'arguments']
    ])('%s named by a word JavaScript reserves is refused, with the rename', ([, markup, name]) => {
        expect(() => rewrite(markup)).toThrow(new RegExp(`\`${name}\` is a reserved word in JavaScript.*\`${name}_\``, 's'));
    });

    // Svelte binds an identifier or a member, and Brython refused the setter
    // written for the rest, `(c.upper()) = __brycomp_value`, in code nobody wrote.
    // And a tuple to unpack the value into, which Svelte refuses too: `(a, b) =
    // __brycomp_value` took two typed characters in silence.
    test.for([['a call', 'c.upper()'], ['a literal', '"text"'], ['an operation', 'a + b'], ['a tuple', 'a, b, c'], ['a list', '[a, b]']])(
        'a binding to %s is refused in the words the author wrote',
        ([, target]) => {
            expect(() => rewrite(`<input bind:value={${target}} />`)).toThrow(
                `\`bind:value\` writes back to what it binds, and \`${target}\` takes no write`
            );
        }
    );

    // `bind:group` writes the group's list, and Svelte refuses a pair of
    // functions there (`bind_group_invalid_expression`). It compiled, and the
    // click unpacked the list into the pair, `ValueError`; a call or a literal
    // was refused in the words of `(f()) = __brycomp_value`.
    test.for([
        ['get, put', 'is a pair of functions, which Svelte refuses there'],
        ['f()', 'takes no write'],
        ['[1, 2]', 'takes no write']
    ])('bind:group={%s} is refused', ([target, why]) => {
        expect(() => rewrite(`<input type="checkbox" bind:group={${target}} value="a" />`)).toThrow(
            `\`bind:group\` writes back to what it binds, and \`${target}\` ${why}: bind a name, an attribute or an item.`
        );
    });

    // Svelte 5 takes `{const a = n}` inside a block, its own spelling of
    // `{@const}`, and Svelthon's answer is the template rune `{a = n}`. The
    // keyword fell through to the generic interpolation, so the author read
    // Brython's `invalid syntax` about `__brycomp_text(const a = n)`, on a line nobody
    // wrote. The `@`-prefixed form, Svelte's `{@const}`, names it too.
    // An assignment that is no declaration was compiled as an expression and
    // refused in the words of a text nobody wrote, `(a, b = 1, 2)`. A lambda's
    // default and a keyword argument are no assignment. Blanks inside the
    // braces change nothing: `{ a += 1 }` had the old words.
    test.for(['{a, b = 1, 2}', '{a: int = 1}', '{a = b = 1}', '{a += 1}', '{ a += 1 }', '{ a, b = 1, 2 }'])('%s is refused as an assignment the template does not take', (tag) => {
        expect(() => rewrite(`{#if x}${tag}{/if}`)).toThrow(`\`{${tag.slice(1, -1).trim()}}\` is an assignment the template does not take`);
    });

    test('while a lambda default and a keyword argument are expressions', () => {
        expect(() => rewrite('<p>{(lambda x=1: x)()} {dict(x=1)}</p>')).not.toThrow();
    });

    test('{@const} is refused and names the Svelthon spelling', () => {
        const markup = '{#each rows as n}{@const a = n * 2}{/each}';

        expect(() => rewrite(markup)).toThrow(/is Svelte's `\{@const\}`/);
        expect(() => rewrite(markup)).toThrow('{a = n * 2}');
    });

    test.for([
        ['{#each rows as n}{const a = n}{/each}', '{a = n}'],
        ['{#each rows as n}{let total = n * 2}{/each}', '{total = n * 2}'],
        ['{#each rows as n}{var a = n}{/each}', '{a = n}']
    ])('%s is refused and names the Svelthon spelling', ([markup, spelling]) => {
        expect(() => rewrite(markup)).toThrow(/declares with a JavaScript keyword/);
        expect(() => rewrite(markup)).toThrow(spelling);
        expect(() => rewrite(markup)).toThrow(/would\s+cross as JavaScript/);
    });

    // Svelte's own `{@const}` is said as such, with the spelling that replaces
    // it; `{@let}` and `{@var}` are no tag of Svelte's, and are not told they are.
    test('Svelte’s {@const} is named, and only it', () => {
        expect(() => rewrite('{#each rows as n}{@const a = n}{/each}')).toThrow("is Svelte's `{@const}`");
        expect(() => rewrite('{#each rows as n}{@const a = n}{/each}')).toThrow('Svelthon writes it `{a = n}`');
        // and one that compares declares nothing: it was told `{c = = a}`
        expect(() => rewrite('{#each rows as n}{@const c == n}{/each}')).toThrow('Svelthon writes a declaration `{name = expression}`');
        expect(() => rewrite('{#each rows as n}{const c == n}{/each}')).toThrow('Svelthon writes a declaration `{name = expression}`');

        for (const markup of ['{#each rows as n}{@let a = n}{/each}', '{#each rows as n}{@var a = n}{/each}']) {
            expect(() => rewrite(markup)).toThrow(/is not a tag Svelthon knows/);
        }
    });

    // `:=` writes the component's name as `global` does, which Python refuses
    // for a parameter: a handler's lambda with a parameter of that name is
    // refused, where it wrote the component's past it.
    test('a := on a parameter of its lambda is refused, as global is', () => {
        expect(() => rewrite('<button onclick={lambda opened: (opened := 5)}>b</button>')).toThrow(
            /`opened := …` writes the component's `opened`, as `global opened` would.*a parameter of the lambda around it/s
        );
        expect(() => rewrite('<button onclick={lambda event: (opened := 5)}>b</button>')).not.toThrow();
        // A default is read around the lambda, where the name is no parameter:
        // it was refused as one of the lambda it is the default of.
        expect(() => rewrite('<button onclick={lambda: (lambda opened=(opened := 5): opened)()}>b</button>')).not.toThrow();
        expect(() => rewrite('<button onclick={lambda: (lambda *, opened=(opened := 5): opened)()}>b</button>')).not.toThrow();
        expect(() => rewrite('<button onclick={lambda opened: (lambda shown=(opened := 5): shown)()}>b</button>')).toThrow(/a parameter of the lambda around it/);
    });

    // What Python refuses of the walrus as written, it says: rewritten first,
    // a walrus on a comprehension's own variable wrote the component's name.
    test('a := Python refuses in a handler is refused in its words', () => {
        expect(() => rewrite('<button onclick={lambda: [(count := count + 1) for count in (5, 6)]}>b</button>')).toThrow(
            /assignment expression cannot rebind comprehension iteration variable 'count'/
        );
        expect(() => rewrite('<button onclick={lambda: [x for x in (count := (1, 2))]}>b</button>')).toThrow(/comprehension iterable expression/);
        expect(() => rewrite('<button onclick={lambda: [(count := count + choice) for choice in (5, 6)]}>b</button>')).not.toThrow();
        // Beside a write to an attribute or a key, which is no Python: asked
        // of the author's text, Python said nothing of the rest.
        for (const write of ['(panel.status := "Ready")', '(panel["status"] := "Ready")']) {
            expect(() => rewrite(`<button onclick={lambda: ([(count := count + 1) for count in (5, 6)], ${write})}>b</button>`)).toThrow(
                /assignment expression cannot rebind comprehension iteration variable 'count'/
            );
            expect(() => rewrite(`<button onclick={lambda: ([(count := count + choice) for choice in (5, 6)], ${write})}>b</button>`)).not.toThrow();
        }
        // And in the receiver or the key of such a write, read where the author
        // wrote it and not in the lambda the compile hands the value to; a
        // lambda the author wrote keeps its own scope.
        expect(() => rewrite('<button onclick={lambda: [(marks[(count := 0)] := count + 1) for count in (5, 6)]}>b</button>')).toThrow(
            /cannot rebind comprehension iteration variable 'count'/
        );
        expect(() => rewrite('<button onclick={lambda: [((selected := panel).status := str(selected)) for selected in ("Guide", "Ready")]}>b</button>')).toThrow(
            /cannot rebind comprehension iteration variable 'selected'/
        );
        expect(() => rewrite('<button onclick={lambda: [(marks[(index := 0)] := count + 1) for count in (5, 6)]}>b</button>')).not.toThrow();
        expect(() => rewrite('<button onclick={lambda: [(lambda: (count := 1))() for count in (5, 6)]}>b</button>')).not.toThrow();
    });

    // Svelte's legacy event directive, which Svelte 5 deprecates, is refused
    // with the event attribute that replaces it, on an element and on a
    // component, with a value or forwarded bare, modifiers said as the handler's.
    test.for([
        ['<button on:click={go}>go</button>', 'onclick={…}', false],
        ['<input type="checkbox" on:change|capture={seen} bind:group={rows} />', 'onchangecapture={…}', false],
        ['<form on:submit|preventDefault={send}></form>', 'onsubmit={…}', true],
        ['<Child on:picked={take} />', 'onpicked={…}', false],
        ['<button on:click>forwarded</button>', 'onclick={…}', false]
    ])('%s is refused with the event attribute', ([markup, attribute, modified]) => {
        expect(() => rewrite(markup)).toThrow(/is Svelte's legacy event directive, which Svelte 5 deprecates/);
        expect(() => rewrite(markup)).toThrow(`the event attribute, \`${attribute}\``);
        if (modified) expect(() => rewrite(markup)).toThrow('event.preventDefault()');
    });

    // And one that takes a value apart, which Svelthon declares one name at a
    // time: `{@const {a} = x}` was told a tag Svelthon does not know, and
    // `{const {a} = x}` that its Python did not parse. A variable `const`
    // subscripted is an expression still.
    test.for([
        ['{#each rows as n}{@const {a} = n}{/each}', "Svelte's `{@const}`"],
        ['{#each rows as n}{@const [a, b] = n}{/each}', "Svelte's `{@const}`"],
        ['{#each rows as n}{const {a} = n}{/each}', 'a JavaScript keyword'],
        ['{#each rows as n}{let [a] = n}{/each}', 'a JavaScript keyword']
    ])('%s is refused as a declaration that takes a value apart', ([markup, said]) => {
        expect(() => rewrite(markup)).toThrow(`takes a value apart with ${said}`);
        expect(() => rewrite(markup)).toThrow('one for each name the pattern takes out');
    });

    test('while a variable named const, subscripted, is an expression', () => {
        expect(() => rewrite('<p>{const [0]}</p>')).not.toThrow();
    });

    // A block, or an `{:else if}`, with nothing to open on: `{#if }` was told it
    // was no block, and `{:else if }` reached Svelte as `Unexpected token`, at no
    // line of the author's.
    test.for([
        ['{#if }x{/if}', '{#if}', '`{#if condition}`'],
        ['{#each }x{/each}', '{#each}', '`{#each rows as row}`'],
        ['{#key }x{/key}', '{#key}', '`{#key value}`'],
        ['{#await }x{/await}', '{#await}', '`{#await promise then value}`'],
        ['{#if x}a{:else if }b{/if}', '{:else if}', '`{:else if condition}`']
    ])('%s says what it opens on', ([markup, written, opens]) => {
        expect(() => rewrite(markup)).toThrow(`\`${written}\` holds nothing`);
        expect(() => rewrite(markup)).toThrow(opens);
    });

    // And a spread of nothing, which compiled, where Svelte refuses `{...}`.
    test('{**} is refused as a spread of nothing', () => {
        expect(() => rewrite('<i {**}>x</i>')).toThrow('`{**}` spreads nothing');
    });

    // A spread is an attribute of its own. Written as the *value* of a named one
    // it was refused in neither spelling: `title={**x}` reached Brython as an
    // expression and `title="{**x}"` reached it as `__brycomp_text(**x)`, so the author
    // read a syntax error about a comma. Svelte refuses the bare form itself,
    // with `Unexpected token`, which names nothing they typed.
    test.for([
        ['<div title={**x}></div>'],
        ['<div title="{**x}"></div>'],
        ['<div title={...x}></div>'],
        ['<p>{**x}</p>']
    ])('%s is refused wherever a spread has nothing to fill', ([markup]) => {
        expect(() => rewrite(markup)).toThrow(/a spread fills a tag's attributes/);
        expect(() => rewrite(markup)).toThrow(/<div \{\*\*x\}>/);
    });

    // The attribute is named, because that is the word the author has to remove.
    test('and the refusal names the attribute it was written on', () => {
        expect(() => rewrite('<div title={**x}></div>')).toThrow(/the value of `title`/);
        expect(() => rewrite('<p>{**x}</p>')).toThrow(/nothing for it to spread into/);
    });

    // `...` is Python's Ellipsis, and only `...` run straight into a name is a
    // spread. The three below are expressions an author is entitled to write.
    test.for([
        ['<div title={...}></div>'],
        ['<div title={... if a else b}></div>'],
        ['<div {**x}></div>']
    ])('%s still compiles', ([markup]) => {
        expect(() => rewrite(markup)).not.toThrow();
    });

    // And the rune itself keeps working, which is what the refusal points at.
    test('the Svelthon spelling it names is the one that compiles', () => {
        expect(() => rewrite('{#each rows as n}{a = n}{a}{/each}')).not.toThrow();
        expect(() => rewrite('{#each rows as n}{a => n * 2}{a}{/each}')).not.toThrow();
    });

    // `{@…}` is read in two positions with no overlap between them, and one
    // shared list used to make every one of these refusals name the very word
    // the author had just written.
    test.for([
        ['<p>{@attach fn}</p>', 'attach', 'html, render, debug'],
        ['<div {@html x}></div>', 'html', 'attach'],
        ['<div {@render row()}></div>', 'render', 'attach']
    ])('%s is refused without claiming to know it', ([markup, word, known]) => {
        expect(() => rewrite(markup)).toThrow(/is not a tag Svelthon knows/);
        expect(() => rewrite(markup)).toThrow(`the tags are ${known}`);
        expect(() => rewrite(markup)).not.toThrow(new RegExp(`the tags are[^.]*\\b${word}\\b`));
    });

    // The other side of the same rule: each is accepted where Svelte puts it.
    test.for([['<div {@attach fn}></div>'], ['<p>{@html x}</p>']])(
        '%s compiles',
        ([markup]) => {
            expect(() => rewrite(markup)).not.toThrow();
        }
    );
});

// Unbalanced markup is Svelte's to refuse, and this pass runs **before** Svelte
// sees it. So a closing tag with nothing open reaches the scope stack, and
// popping past the bottom loses the base scope — where a snippet's name lives.
//
// The name then stops being passed into the expressions that close over it:
// `{row}` compiles to `__expr(…)` with no argument, and the page reads a module
// global that does not exist instead of the snippet. Measured either side of
// the guard, because the two answers differ by one argument and nothing else.
// **`as` is a separator at the top level, not the first two letters that spell
// it.** The split was a non-greedy regex, so `{#each ["a as b"] as item}` cut
// inside the string: the iterable came out as `["a`, and the compiler answered
// `'[' was never closed` about a bracket the author had closed. A word of
// ordinary English in a list made a valid component impossible to compile, and
// the message accused the wrong character.
//
// `atTopLevel` is the mechanism the `await` block already uses for its own
// `then` and `catch`. Using it here is one rule rather than two lexical ones
// that disagree.
describe('an each block finds its separator', () => {
    const rewrite = (markup) => pythonExpressions(markup, collector([]));

    // The iterable's own text, read out of what the pass collected. Asserting
    // that nothing *threw* would prove nothing: the markup pass records the
    // expression and Brython compiles it later, so a half-cut iterable leaves
    // this pass quietly and dies at build time.
    const iterable = (markup) => {
        const defs = [];

        pythonExpressions(markup, collector(defs));

        return defs.join('\n');
    };

    test.for([
        ['a string holding it', '{#each ["a as b"] as item}<p>{item}</p>{/each}', '["a as b"]'],
        [
            'a call argument holding it',
            '{#each list("a as b") as item}<p>{item}</p>{/each}',
            'list("a as b")'
        ],
        ['single quotes', "{#each ['x as y'] as item}<p>{item}</p>{/each}", "['x as y']"],
        [
            'a dict value holding it',
            '{#each {"k": "a as b"} as item}<p>{item}</p>{/each}',
            '{"k": "a as b"}'
        ],
        // The separator itself, which must still be found in each of the shapes
        // an author writes it in.
        ['a plain name', '{#each rows as row}<p>{row}</p>{/each}', 'rows'],
        ['an index', '{#each rows as row, at}<p>{row}{at}</p>{/each}', 'rows'],
        ['a key', '{#each rows as row (row)}<p>{row}</p>{/each}', 'rows'],
        ['a destructuring', '{#each pairs as (k, v)}<p>{k}{v}</p>{/each}', 'pairs']
    ])('%s keeps the iterable whole', ([, markup, whole]) => {
        expect(iterable(markup)).toContain(`return __brycomp_seq(${whole})`);
    });
});

describe('a closing tag with nothing open', () => {
    const rewrite = (markup) => pythonExpressions(markup, collector([]));

    const STRAY = '{#snippet row(one)}<b>{one}</b>{/snippet}{/if}<p>{row}</p>';

    test('does not take the snippet names down with it', () => {
        expect(rewrite(STRAY)).toContain('__brycomp_follow(row)');
    });

    // Nor does a clause with no block open, which would start a branch of the
    // base scope, holding nothing.
    test.for([['{:else}'], ['{:then v}']])('nor does %s', ([clause]) => {
        expect(rewrite(STRAY.replace('{/if}', clause))).toContain('__brycomp_follow(row)');
    });

    // The control: without the stray tag the same markup says the same thing,
    // so the assertion above is about the pop and not about snippets.
    test('and the same markup without it reads the same', () => {
        expect(rewrite(STRAY.replace('{/if}', ''))).toContain('__brycomp_follow(row)');
    });
});

// **Which of the block's names an expression actually reads.**
//
// Each one is handed over as `__brycomp_follow(name)`, which is what subscribes the
// block to it, and they were found by running a name pattern over the raw text.
// Two kinds of word in an expression are not a reference — a word inside a
// **string** or a comment, and the **attribute** after a dot — and both were
// being followed. A subscription nobody asked for costs a render; inside a
// destructuring it costs the mount, because the argument is prepared before
// the name it reads exists.
//
// An f-string is the exception that has to keep working: it is code, and
// skipping the literal whole would lose the very read the block depends on.
describe('the names handed to follow', () => {
    const rewrite = (expression, name = 'count') =>
        pythonExpressions(`{#each rows as ${name}}<p>{${expression}}</p>{/each}`, collector([]));

    test.for([
        ['a name the expression reads', 'count + 1', true],
        ['a name inside a string', 'greet("count")', false],
        ['one inside a comment', 'greet(1)  # count\n', false],
        ['an attribute after a dot', 'it.count', false],
        ['the object in front of one', 'count.bit_length()', true],
        ['a field of an f-string', 'f"{count} left"', true],
        ['a name only in its text', 'f"count left"', false],
        ['one inside a field s own format', 'f"{1:>{count}}"', true],
        ['and one behind an escaped brace', 'f"{{count}} left"', false],
        // A format specification is its own grammar: `#` is an option there and
        // `'` a fill character, not a comment and a string.
        ['a field whose format holds a #', 'f"{count:#x}"', true],
        ['and one whose fill is a quote', 'f"{count:\'>4}"', true],
        // A t-string has the fields of an f-string.
        ['a field of a t-string', 't"{count} left"', true]
    ])('%s', ([, expression, followed]) => {
        const out = rewrite(expression);

        expect(out.includes('__brycomp_follow(count)')).toBe(followed);
    });

    // The witness the rows above need: the name is in scope throughout, so a
    // row answering `false` is saying *this expression does not read it*, not
    // *nothing declares it*.
    test('while the name is a binding of the block in every one of them', () => {
        expect(rewrite('count')).toContain('__brycomp_follow(count)');
    });

    // The conversion of a field is not a name either, even when the block
    // declares one spelled like it.
    test('a conversion is not a reference', () => {
        expect(rewrite('f"{x!r}"', 'r')).not.toContain('__brycomp_follow(r)');
        expect(rewrite('f"{r!r}"', 'r')).toContain('__brycomp_follow(r)');
    });
});
