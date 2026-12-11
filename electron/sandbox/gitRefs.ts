const UNSAFE_REF_CHARACTERS = new Set(['~', '^', ':', '?', '*', '[', ']', '\\'])

function hasUnsafeRefCharacters(value: string): boolean {
  return [...value].some((character) =>
    /\s/u.test(character) ||
    UNSAFE_REF_CHARACTERS.has(character) ||
    character.charCodeAt(0) < 0x20 ||
    character.charCodeAt(0) === 0x7f,
  )
}

export function isSafeGitRefName(value: string): boolean {
  return Boolean(
    value &&
    value !== 'HEAD' &&
    !value.startsWith('-') &&
    !value.startsWith('.') &&
    !value.endsWith('.') &&
    !value.startsWith('/') &&
    !value.endsWith('/') &&
    !value.includes('..') &&
    !value.includes('@{') &&
    !value.endsWith('.lock') &&
    !hasUnsafeRefCharacters(value) &&
    !value.split('/').some((part) =>
      !part || part.startsWith('.') || part.endsWith('.lock'),
    ),
  )
}
