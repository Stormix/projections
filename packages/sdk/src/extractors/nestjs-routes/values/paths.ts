// Project-relative paths: a path's directory, and a relative path joined to one.

/** The directory of a project-relative path: `""` for the project's own files. */
export function parent(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash < 0 ? '' : path.slice(0, slash)
}

/** `relative` joined to `directory`, `.` and `..` resolved; `undefined` when it leaves the project. */
export function join(directory: string, relative: string): string | undefined {
  if (relative.startsWith('/')) return undefined
  const parts = directory.split('/').filter(Boolean)
  for (const part of relative.split(/[/\\]/u)) {
    if (part === '' || part === '.') continue
    else if (part === '..') {
      if (parts.pop() === undefined) return undefined
    } else parts.push(part)
  }
  return parts.join('/')
}
