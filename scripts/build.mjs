import { build, transform } from 'esbuild'
import { mkdir, readFile } from 'node:fs/promises'
await mkdir('lib', { recursive: true })
const core = await build({
  stdin: {
    contents: 'export { RadarEngine } from "./src/engine.ts"; export { FileConfigStore } from "./src/storage.ts"; export { registerMarketRadarTool } from "./src/agent-tool.ts";',
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'node', target: 'node24',
  packages: 'external', minify: true, keepNames: true, legalComments: 'none',
})
const coreCode = core.outputFiles[0].text
await build({
  entryPoints: ['src/index.ts'], outfile: 'lib/index.js', bundle: true,
  format: 'esm', platform: 'node', target: 'node24', packages: 'external',
  minifyWhitespace: true, minifySyntax: true, minifyIdentifiers: false, keepNames: true, legalComments: 'none',
  plugins: [{
    name: 'minified-core',
    setup(b) {
      b.onResolve({ filter: /^\.\/(engine|storage|agent-tool)\.ts$/ }, () => ({ path: 'virtual:host-core', namespace: 'host-core' }))
      b.onLoad({ filter: /.*/, namespace: 'host-core' }, () => ({ contents: coreCode, loader: 'js', resolveDir: process.cwd() }))
    },
  }],
})
await build({
  entryPoints: ['src/client.tsx'], outfile: 'lib/client.js', bundle: true,
  format: 'cjs', platform: 'browser', target: 'chrome120',
  external: ['react', 'react/jsx-runtime'], minify: true, keepNames: true, legalComments: 'none',
  plugins: [{ name: 'css-text', setup(b) { b.onLoad({ filter: /\.css$/ }, async a => ({ contents: (await transform(await readFile(a.path, 'utf8'), { loader: 'css', minify: true })).code.trim(), loader: 'text' })) } }],
  banner: { js: 'window.__ModuleLoader__.load({id:"dsh-market-radar",factory:(require)=>{var module={exports:{}};var exports=module.exports;' },
  footer: { js: 'return module.exports;}});' },
})
console.log('Built Host ESM and DSH browser factory.')
