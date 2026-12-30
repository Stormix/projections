// The files the built-ins projection reads, repository-relative.
export const paths = {
  /** The extractor catalog: its `registry!` lists the built-in extractors in published order. */
  catalog: 'packages/extractors/catalog/src/lib.rs',
  /** The catalog's manifest, which names each extractor crate's directory. */
  catalogManifest: 'packages/extractors/catalog/Cargo.toml',
  /** The renderer packages, each built by its vite.config.ts. */
  renderers: 'packages/renderers',
  /** The built-ins' ratchet, which says which built-ins declare their public parts yet, when the revision has one. */
  builtInsRatchet: '.built-ins.yaml',
  /** Each built-in extractor's declaration of its public parts, `<id>.yaml`, which names its library's directories. */
  builtInDeclarations: '.built-ins/extractors',
}
