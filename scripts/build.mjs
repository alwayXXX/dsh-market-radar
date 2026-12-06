import { build } from 'esbuild'
import { mkdir, readFile } from 'node:fs/promises'
await mkdir('lib', { recursive: true })
await build({ entryPoints: ['src/index.ts'], outfile: 'lib/index.js', bundle: true, format: 'esm', platform: 'node', target: 'node24', packages: 'external', minify: true, keepNames: true, legalComments: 'none' })
await build({
  entryPoints: ['src/client.tsx'], outfile: 'lib/client.js', bundle: true,
  format: 'cjs', platform: 'browser', target: 'chrome120',
  external: ['react', 'react/jsx-runtime'], minify: true, keepNames: true, legalComments: 'none',
  plugins: [{ name: 'css-text', setup(b) { b.onLoad({ filter: /\.css$/ }, async a => ({ contents: (await readFile(a.path, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s*([{}:;,])\s*/g, '$1').replace(/;}/g, '}').trim(), loader: 'text' })) } }],
  banner: { js: 'window.__ModuleLoader__.load({id:"dsh-market-radar",factory:(require)=>{var module={exports:{}};var exports=module.exports;' },
  footer: { js: 'return module.exports;}});' },
})
console.log('Built Host ESM and DSH browser factory.')
