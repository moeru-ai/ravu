import { Converter } from 'opencc-js/t2cn'

const traditional = Converter({ from: 't', to: 'cn' })
const japanese = Converter({ from: 'jp', to: 'cn' })

const simplifiedStandard = (): Set<string> => {
  const decoder = new TextDecoder('gb18030')
  const characters = new Set<string>()
  for (let row = 0xB0; row <= 0xF7; row++) {
    for (let cell = 0xA1; cell <= 0xFE; cell++)
      characters.add(decoder.decode(new Uint8Array([row, cell])))
  }
  return characters
}

const simplified = simplifiedStandard()
const folded = new Map<string, string>()
const han = /\p{scx=Han}/u

const foldChar = (char: string): string => {
  const cached = folded.get(char)
  if (cached !== undefined)
    return cached
  let out = traditional(char)
  if (out === char && !simplified.has(char)) {
    const japaneseForm = japanese(char)
    out = simplified.has(japaneseForm)
      ? japaneseForm
      : char
  }
  folded.set(char, out)
  return out
}

const foldHan = (text: string): string => han.test(text)
  ? Array.from(text, char => han.test(char)
      ? foldChar(char)
      : char).join('')
  : text

const segmenter = new Intl.Segmenter('und', { granularity: 'word' })
const cjk = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]/u
const searchable = /[\p{L}\p{N}\p{M}]/u
const isCjk = (char: string): boolean => cjk.test(char) && searchable.test(char)

const searchTokens = (text: string): string[] => {
  const normal = foldHan(text.normalize('NFKC').toLowerCase())
  const tokens: string[] = []
  for (const segment of segmenter.segment(normal)) {
    if (segment.isWordLike)
      tokens.push(segment.segment)
  }
  let run: string[] = []
  const flush = (): void => {
    for (let index = 0; index + 1 < run.length; index++)
      tokens.push(`${run[index]}${run[index + 1]}`)
    if (run.length > 1)
      tokens.push(...run)
    run = []
  }
  for (const char of normal) {
    if (isCjk(char))
      run.push(char)
    else
      flush()
  }
  flush()
  return tokens
}

export const searchText = (text: string): string => searchTokens(text).join(' ')

export const matchExpression = (text: string): string | undefined => {
  const distinct = [
    ...new Set(searchTokens(text)),
  ]
  return distinct.length === 0
    ? undefined
    : distinct.map(token => `"${token.replaceAll('"', '""')}"`).join(' OR ')
}
