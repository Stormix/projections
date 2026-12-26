// The test methods `unittest` discovers in Python source read as text, for the built-ins check's Python adapter
// (languages/python.mjs).

/**
 * The test methods `unittest` discovers among `functions` (from `pythonFunctions(code)`): each `test…` method of a class
 * of `code` deriving from a `TestCase`, directly or through another such class of the file.
 */
export function pythonTestMethods(code, functions) {
  const classes = [...code.matchAll(/^([ \t]*)class[ \t]+(\w+)[ \t]*(?:\(([^)]*)\)[ \t]*)?:/gmu)].map(match => {
    const indent = match[1].length
    const after = match.index + match[0].length
    // Its body: the lines after it indented deeper, up to the first that isn't.
    const next = /\n([ \t]*)\S/u.exec(code.slice(after))
    const closing = new RegExp(`\\n[ \\t]{0,${indent}}\\S`, 'u').exec(code.slice(after))
    const end = closing ? after + closing.index : code.length
    return {name: match[2], bases: match[3] ?? '', index: match.index, end, body: next?.[1].length ?? -1}
  })
  const cases = new Set(classes.filter(({bases}) => /\bTestCase\b/u.test(bases)).map(({name}) => name))
  for (let grew = true; grew;) {
    grew = false
    for (const {name, bases} of classes) {
      if (cases.has(name) || !bases.split(',').some(base => cases.has(base.trim().split('.').at(-1)))) continue
      cases.add(name)
      grew = true
    }
  }
  const method = ({index, indent}) =>
    classes.some(({name, index: start, end, body}) => cases.has(name) && start < index && index < end && body === indent)
  return functions.filter(candidate => /^test/u.test(candidate.name) && method(candidate))
}
