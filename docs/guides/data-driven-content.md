# Draw data-driven colors, fonts and images

Some projections draw things whose look is the data itself: a design system's
color tokens, a font the repository ships, a logo, a heat map. The theme can't
draw those, so they need three things together. This guide builds on
[develop a renderer](develop-a-renderer.md).

## Carry the bytes in the extraction

A renderer has no network and no files: its frame's
[Content Security Policy](host.md#serving-renderer-bundles) allows images only
from `data:` and `blob:` URLs, fonts only from `data:` URLs, and blocks every
request (`connect-src 'none'`). The extractor reads the files from the revision
and puts what the renderer draws in each entity's `data`: a color as its value,
an image as a `data:` URL, a font as its bytes in base64. Name a font's family
after a hash of its bytes, so a comparison can draw the old and new font side by
side.

Keep embedded files small. An extractor's output is capped at 64 MiB by default
(see [Extractors](../contracts/extractors.md)). A pull request's Artifacts page
is limited to 16 MiB as a whole: both sides' extractions plus the renderer. When
the custom renderer is what makes a page too large, the page leaves it out and
draws with the schema's built-in renderer instead, with a notice saying why. The
extractions always go in whole, though, so a page whose extractions alone are
too large isn't published at all: the GitHub Action warns that it's more than
GitHub takes, and large fonts or images cost the pull request its Artifacts
page.

```js
const bytes = readFileSync(join(request.root, "brand/font.woff2"));
const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
entities["font:brand"] = {
  kind: "font",
  label: "brand",
  data: { family: `brand-${hash}`, base64: bytes.toString("base64") },
  evidence: [{ kind: "file", source: "brand/font.woff2" }],
};
```

## Mark the subtree off the design system

Wrap only the part drawn from the data in
`data-projections-off-system="<reason>"`, and keep everything around it (cards,
labels, spacing) on the kit's components. The checks of the design system's look
skip the subtree and list your reason; the behavior checks still apply inside
it, so give images alt text and keep the subtree's size stable.
[Subtrees off the design system](../../packages/renderers/testing/off-system.md)
lists which check is which.

## Draw each kind the way the frame allows

The data comes from the repository under review, so check each value is the kind
you expect before you draw it, and draw a placeholder when it isn't.

- **Colors** — paint the value directly, inside the marked subtree, once it
  reads as a color:

  ```tsx
  const COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
  const fill = COLOR.test(hex) ? hex : "transparent";

  <div data-projections-off-system="color samples from the repository's tokens">
    <svg width="64" height="32" role="img" aria-label={`${name}: ${hex}`}>
      <rect width="64" height="32" rx="4" fill={fill} />
    </svg>
  </div>;
  ```

- **Fonts** — register them with the `FontFace` API from their bytes, as the
  Inspector does (see the [host UI guide](host-ui.md)). A frame can't load a
  linked stylesheet (`style-src 'unsafe-inline'`), and Chrome on a machine with
  no fonts installed can fail a data-URL `@font-face` in CSS, even an inline
  one, but loads a face made from its bytes. Cap the size before decoding, treat
  base64 that doesn't decode as a font that didn't load, start each new font as
  not loaded, and reserve the specimen's box so loading the font doesn't move
  anything:

  ```tsx
  const MAX_FONT_BASE64 = 2 * 1024 * 1024;

  function useFontFace(family: string, base64: string) {
    const [loaded, setLoaded] = useState<{ family: string; base64: string }>();
    useEffect(() => {
      setLoaded(undefined);
      if (base64.length > MAX_FONT_BASE64) return;
      let bytes: Uint8Array<ArrayBuffer>;
      try {
        bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      } catch {
        return;
      }
      const face = new FontFace(family, bytes);
      document.fonts.add(face);
      let live = true;
      face.load().then(
        () => live && setLoaded({ family, base64 }),
        () => live && setLoaded(undefined),
      );
      return () => {
        live = false;
        document.fonts.delete(face);
      };
    }, [family, base64]);
    // Only the font these inputs name: the render before the effect still holds the last one.
    return loaded?.family === family && loaded.base64 === base64;
  }
  ```

- **Images** — use an `<img>` with the `data:` URL, once it is one. Prefer it to
  inlining SVG markup from the repository, since an `<img>` never runs the SVG's
  scripts. The policy blocks other schemes anyway. The check reads only the
  URL's scheme, though: a `data:image/` URL whose bytes aren't an image still
  draws a broken image, so fall back to the placeholder when it fails to load:

  ```tsx
  const [failed, setFailed] = useState<string>();
  const image = src.startsWith("data:image/") && failed !== src ? src : undefined;

  <div data-projections-off-system="logo from the repository" style={{ width: 96, height: 32 }}>
    {image ? (
      <img
        src={image}
        alt={label}
        width={96}
        height={32}
        style={{ objectFit: "contain" }}
        onError={() => setFailed(image)}
      />
    ) : (
      <span>{label}</span>
    )}
  </div>;
  ```
