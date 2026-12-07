// Bundles src/plugin.ts (+ ../core/*.mjs and @elgato/streamdeck with its CommonJS dependency `ws`)
// into local.ai-status-deck.sdPlugin/bin/plugin.js, an ES module for Stream Deck's Node 24 runtime,
// and the bundled Claude statusLine (../integrations/claude-statusline/ai-status-deck-statusline.mjs
// + the reviewed mirror + core/atomic-file.mjs) into bin/claude-statusline.mjs.
// Two gates keep unverified PI scripts out: the npm scripts start with tools/vendor-sdpi.mjs --check
// (pre-scripts would be skipped under ignore-scripts=true), and vendorGate() fails buildStart.
import commonjs from '@rollup/plugin-commonjs'
import nodeResolve from '@rollup/plugin-node-resolve'
import typescript from '@rollup/plugin-typescript'
import { vendorGate } from './vendor-gate.mjs'
import { compileCacheCleaner } from './clean-cache.mjs'

// A linked development build may hold a machine-local bin/node-compile-cache from the Stream Deck runtime;
// the plugin build removes it so `streamdeck pack` cannot ship it (tools/inspect-pack.mjs also refuses it).
const sdPlugin = 'local.ai-status-deck.sdPlugin'

export default [
  {
    input: 'src/plugin.ts',
    output: { file: `${sdPlugin}/bin/plugin.js`, format: 'es', sourcemap: false },
    external: [/^node:/],
    plugins: [
      vendorGate(),
      compileCacheCleaner(`${sdPlugin}/bin`),
      // Keep allowJs emit within the Rollup output directory on every Windows temp layout.
      typescript({ tsconfig: './tsconfig.json', compilerOptions: { outDir: `${sdPlugin}/bin` } }),
      nodeResolve({ browser: false, exportConditions: ['node'], preferBuiltins: true }),
      // ws ships CommonJS behind an ESM wrapper; its optional native add-ons are required inside
      // try/catch and stay optional (ignoreTryCatch default).
      commonjs(),
      {
        name: 'emit-module-package-file',
        generateBundle() {
          // bin/plugin.js is ESM; Stream Deck does not read the repo's package.json
          this.emitFile({ fileName: 'package.json', source: '{ "type": "module" }\n', type: 'asset' })
        }
      }
    ]
  },
  {
    // Claude Code runs this with `node`; it imports only node:fs and node:path (no SDK, no network).
    input: '../integrations/claude-statusline/ai-status-deck-statusline.mjs',
    output: { file: `${sdPlugin}/bin/claude-statusline.mjs`, format: 'es', sourcemap: false },
    external: [/^node:/],
    plugins: [vendorGate(), nodeResolve({ browser: false, exportConditions: ['node'], preferBuiltins: true })]
  }
]
