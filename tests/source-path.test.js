// @vitest-environment node
//
// The source path travels into the generated JavaScript as a string literal: the
// namespace Brython opens, the frame it pushes, `__file__`, `__name__`, and the
// `withNamespace` wrapper this project writes around them. Pasted between
// quotes, a path holding one of those quotes closed the literal and the module
// stopped parsing — `src/O'Brien.svelte` is a legal filename, and the Python
// inside it was perfectly valid.
//
// Both sides had it: two literals here and the module's own in Brython's
// codegen, and every def, lambda, class and comprehension writes the name again
// in its own. The body compiled below has one of each. The vendored build
// carries the upstream commits.
import { test, expect, describe } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { compile, pythonModuleName } from '../src/lib/compile.js';
import { svelthon } from '../src/lib/svelthon.js';

describe('a quote in the source path', () => {
    // Imports and `export` are stripped so the body can be handed to
    // `new Function`, which parses a module body but not its imports. The
    // control path goes through exactly the same treatment.
    const parses = (source) => {
        const out = compile('def f():\n    return [x for x in (lambda: "ab")()]\n\nclass K:\n    y: int = 1\n', 'Probe', source);

        for (const half of ['script', 'module']) {
            const body = out[half].replace(/^import .*$/gm, '').replace(/^export /gm, '');

            new Function(body);
        }

        return true;
    };

    test('an ordinary path compiles to JavaScript that parses', () => {
        expect(parses('src/Normal.svelte')).toBe(true);
    });

    test('an apostrophe in the file name', () => {
        expect(parses("src/O'Brien.svelte")).toBe(true);
    });

    test('an apostrophe in a parent directory', () => {
        expect(parses("src/Jean's app/Page.svelte")).toBe(true);
    });

    test('a double quote, which is a legal character too', () => {
        expect(parses('src/say "hi".svelte')).toBe(true);
    });

    test('and a backslash, which escapes whatever follows it', () => {
        expect(parses('src/back\\slash.svelte')).toBe(true);
    });
});

// The path as the project names it is written with Windows' own separators
// there (`path.relative`): a module is named by its file, `import counter`
// finding its file written with backslashes as with slashes, as the route and
// server rules beside it read either separator.
describe("a path with Windows' separators", () => {
    const named = (source) => compile('def inc(x):\n    return x + 1\n', 'Probe', source, { plain: true }).module.match(/withNamespace\("([^"]*)"/)?.[1];

    test('names the module by its file, as with slashes', () => {
        expect([named('src\\lib\\counter.py'), named('src/lib/counter.py')]).toEqual(['counter', 'counter']);
    });

    test('a store and a server module too', () => {
        expect([pythonModuleName('src\\lib\\counter.svelte.py'), pythonModuleName('src\\lib\\server\\db.py')]).toEqual(['counter', 'db']);
    });

    // And a remote module by its file's name, which was served as an ordinary
    // module under Windows' separators, its body run at its import.
    test('a remote module told by its name', () => {
        const dir = realpathSync(mkdtempSync(join(tmpdir(), 'svelthon-remote-')));
        const [remote, other] = ['app\\remote.py', 'app\\other.py'].map((name) => join(dir, name));

        for (const file of [remote, other]) writeFileSync(file, 'def greet():\n    return 1\n');

        try {
            const plugin = svelthon();
            const eager = (file) => plugin.load.call({ environment: { name: 'ssr' }, addWatchFile() {} }, file).includes('?python');

            expect([eager(remote), eager(other)]).toEqual([false, true]);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
