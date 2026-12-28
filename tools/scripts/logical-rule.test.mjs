import {test} from 'node:test'
import {RuleTester} from 'eslint'
import tseslint from 'typescript-eslint'
import {logicalPlugin} from './logical-rule.mjs'

RuleTester.describe = (_name, run) => run()
RuleTester.it = (name, run) => test(name, run)
RuleTester.itOnly = RuleTester.it
const tester = new RuleTester({languageOptions: {parser: tseslint.parser, parserOptions: {ecmaFeatures: {jsx: true}}}})
const rule = logicalPlugin.rules['inline-styles']

tester.run('logical/inline-styles', rule, {
  valid: [
    // Flow-relative properties, keywords and units.
    'const a = <div style={{marginInlineStart: 8, insetBlockStart: 0, textAlign: "start", paddingBlock: "4px", height: "100dvb"}} />',
    "const a = <div style={{paddingInline: '0 8px', margin: 0, padding: '4px', inset: 0}} />",
    // Sizes, and overflow on one axis, may stay physical.
    'const a = <div style={{width: 16, height: 16, minWidth: 0, overflowX: "auto"}} />',
    // A shorthand's single value, even a function with spaces in it.
    "const a = <div style={{padding: 'calc(1px + 2px)', margin: 'var(--gap, 4px)'}} />",
    // Objects that aren't styles: a box, a point, an options bag.
    'const box = {top: 0, left: 0, right: 10, bottom: 10}',
    'setAnchor({top: box.bottom + 4, left: box.left})',
    "const a = <Menu placement={{left: 8}} align={{textAlign: 'left'}} />",
    // A custom property is the author's own name.
    "element.style.setProperty('--left', '8px')",
    'element.style.insetInlineStart = "0"',
  ],
  invalid: [
    {
      code: 'const a = <div style={{marginLeft: 8}} />',
      errors: [{messageId: 'property', data: {name: 'marginLeft', logical: 'marginInlineStart'}}],
    },
    {
      code: 'const a = <div style={{top: 0, left: 0, borderTopColor: "red", borderBottomRightRadius: 2}} />',
      errors: [
        {messageId: 'property', data: {name: 'top', logical: 'insetBlockStart'}},
        {messageId: 'property', data: {name: 'left', logical: 'insetInlineStart'}},
        {messageId: 'property', data: {name: 'borderTopColor', logical: 'borderBlockStartColor'}},
        {messageId: 'property', data: {name: 'borderBottomRightRadius', logical: 'borderEndEndRadius'}},
      ],
    },
    {
      code: "const a = <div style={{textAlign: 'left'}} />",
      errors: [{messageId: 'value', data: {name: 'textAlign', value: 'left', logical: 'start'}}],
    },
    {code: "const a = <div style={{resize: 'vertical'}} />", errors: [{messageId: 'value'}]},
    {code: "const a = <div style={{padding: '4px 8px'}} />", errors: [{messageId: 'shorthand'}]},
    {code: `const a = <div style={{margin: \`0 \${gap}px\`}} />`, errors: [{messageId: 'shorthand'}]},
    {code: "const a = <div style={{maxHeight: '80vh'}} />", errors: [{messageId: 'unit', data: {unit: 'vh', logical: 'vb'}}]},
    {code: `const a = <div style={{height: \`\${size}vh\`}} />`, errors: [{messageId: 'unit', data: {unit: 'vh', logical: 'vb'}}]},
    // Through a condition, a spread, a logical and, `as` and `satisfies`.
    {code: 'const a = <div style={shrink ? {paddingTop: 4} : undefined} />', errors: [{messageId: 'property'}]},
    {
      code: "const a = <div style={{...(corner === 'left' ? {left: 8} : {right: 8})}} />",
      errors: [{messageId: 'property'}, {messageId: 'property'}],
    },
    {code: 'const a = <div style={{...(footed && {paddingBottom: 12})}} />', errors: [{messageId: 'property'}]},
    {code: 'const s = {borderTop: "none"} as React.CSSProperties', errors: [{messageId: 'property'}]},
    {code: 'const s = {borderTop: "none"} satisfies CSSProperties', errors: [{messageId: 'property'}]},
    {code: 'const s: CSSProperties = {paddingTop: 12}', errors: [{messageId: 'property'}]},
    // The DOM's own styles.
    {code: "Object.assign(bit.style, {position: 'absolute', top: '0'})", errors: [{messageId: 'property'}]},
    {code: "bit.animate([{left: '-30%'}, {left: '100%'}], {duration: 1500})", errors: [{messageId: 'property'}, {messageId: 'property'}]},
    {code: "element.style.marginLeft = '4px'", errors: [{messageId: 'property', data: {name: 'marginLeft', logical: 'marginInlineStart'}}]},
    {
      code: "element.style.setProperty('padding-left', '4px')",
      errors: [{messageId: 'property', data: {name: 'paddingLeft', logical: 'paddingInlineStart'}}],
    },
  ],
})

// With type information, an object TypeScript reads as a style is one, wherever it's written.
const typed = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: {projectService: {allowDefaultProject: ['*.ts']}, tsconfigRootDir: import.meta.dirname},
  },
})
const declarations =
  "interface CSSProperties {left?: number; top?: number; insetInlineStart?: number}; type Style = CSSProperties & {'--gap'?: string};"
typed.run('logical/inline-styles with types', rule, {
  valid: [
    {code: `${declarations} interface Box {left: number; top: number}; export const box: Box = {left: 1, top: 2}`, filename: 'styles.ts'},
    {code: `${declarations} export const place = (): CSSProperties => ({insetInlineStart: 1})`, filename: 'styles.ts'},
  ],
  invalid: [
    {
      code: `${declarations} export const place = (): CSSProperties => ({left: 1})`,
      filename: 'styles.ts',
      errors: [{messageId: 'property'}],
    },
    {code: `${declarations} export const stage: Style = {top: 1}`, filename: 'styles.ts', errors: [{messageId: 'property'}]},
    {
      code: `${declarations} declare function paint(style: CSSProperties | undefined): void; paint({left: 1})`,
      filename: 'styles.ts',
      errors: [{messageId: 'property'}],
    },
  ],
})
