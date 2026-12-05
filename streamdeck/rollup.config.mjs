// Bundles src/plugin.ts (+ ../core/*.mjs and @elgato/streamdeck with its CommonJS dependency `ws`)
// into local.ai-status-deck.sdPlugin/bin/plugin.js, an ES module for Stream Deck's Node 24 runtime.
// Two gates keep unverified PI scripts out: the npm scripts start with tools/vendor-sdpi.mjs --check
// (pre-scripts would be skipped under ignore-scripts=true), and vendorGate() fails buildStart.
import commonjs from '@rollup/plugin-commonjs'
import nodeResolve from '@rollup/plugin-node-resolve'
import typescript from '@rollup/plugin-typescript'
import { vendorGate } from './vendor-gate.mjs'

const sdPlugin = 'local.ai-status-deck.sdPlugin'

export default {
  input: 'src/plugin.ts',
  output: { file: `${sdPlugin}/bin/plugin.js`, format: 'es', sourcemap: false },
  external: [/^node:/],
  plugins: [
    vendorGate(),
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
}
