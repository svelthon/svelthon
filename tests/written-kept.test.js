// @vitest-environment node
//
// What the preprocessor keeps of each component for the plugin, the body it
// serves and what was written, its compile placing Svelte's warnings there
// (`holdCompile`), is kept only while a plugin reads it: the preprocessor run
// alone, by `svelte-check --watch`, kept each version of each file it was
// handed, for ever, and so did one run in the process after a build that had
// read.
import { test, expect } from 'vitest';
import { preprocess } from 'svelte/compiler';
import { python, svelthon } from '../src/lib/svelthon.js';

const READ = globalThis[Symbol.for('svelthon.reading')];
const WRITTEN = globalThis[Symbol.for('svelthon.writtenAs')];
const BODIES = globalThis[Symbol.for('svelthon.generated')];

const version = (filename, n) => preprocess(`<script lang="py">\nn = ${n}\n</script>\n\n<p>{n}</p>\n`, python(), { filename });

// Each test from no reader, whatever the tests before it in this process
// configured.
const fromNoReader = async (run) => {
    const before = READ.readers;

    READ.readers = 0;
    try {
        await run();
    } finally {
        READ.readers = before;
    }
};

const bodiesOf = (filename) => [...BODIES.values()].filter((one) => one.component === filename).length;

// Nor any body it compiled, which the plugin serves, its map with it, nor the
// number it took: each version of each file was kept, under a number of its own.
test('the preprocessor alone keeps nothing of the files it is handed, not even their names', () =>
    fromNoReader(async () => {
        const filename = `${process.cwd()}/src/Alone.svelte`;
        const numbers = [];

        for (const n of [1, 2, 3]) numbers.push(/\?body=(\d+)/.exec((await version(filename, n)).code)[1]);
        expect([WRITTEN.has(filename), bodiesOf(filename), numbers]).toEqual([false, 0, ['0', '0', '0']]);
    }));

// A plugin reads from the start of each environment it builds or serves to its
// end: two, one after the other, as a build of SvelteKit's client and server;
// its configuration resolved alone starts none. And a `.py` it compiled goes
// with the rest: one per project and per file, builds one after another in one
// process kept each.
test('keeps for a plugin while its environments build, and nothing once they ended', () =>
    fromNoReader(async () => {
        const filename = `${process.cwd()}/src/Built.svelte`;
        const module = `${process.cwd()}/tests/fixtures/shapes.py`;
        const plugin = svelthon();
        const kept = () => [WRITTEN.get(filename)?.length ?? 0, bodiesOf(filename), [...BODIES.values()].filter((one) => one.file === module).length];
        const seen = [];

        plugin.configResolved({ root: process.cwd(), resolve: {}, plugins: [{ name: 'vite-plugin-svelte:config', api: {} }] });
        await version(filename, 1);
        seen.push(kept());

        for (const environment of ['client', 'ssr']) {
            plugin.buildStart();
            await version(filename, environment.length);
            plugin.load.call({ addWatchFile() {} }, module);
            seen.push(kept());
            plugin.buildEnd();
            seen.push(kept());
        }

        await version(filename, 9);
        seen.push(kept(), READ.readers);
        expect(seen).toEqual([[0, 0, 0], [1, 1, 1], [0, 0, 0], [1, 1, 1], [0, 0, 0], [0, 0, 0], 0]);
    }));
