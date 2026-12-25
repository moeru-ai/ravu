import { sify } from 'chinese-conv'

const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu
const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' })

export const tokenize = (text: string): string[] => {
  const folded = sify(text.normalize('NFKC')).toLowerCase()
  const tokens = new Set<string>()
  for (const segment of segmenter.segment(folded)) {
    if (segment.isWordLike && !CJK_CHAR.test(segment.segment))
      tokens.add(segment.segment)
  }
  for (const [run] of folded.matchAll(CJK_RUN)) {
    const chars = [...run]
    for (const char of chars)
      tokens.add(char)
    for (let index = 0; index < chars.length - 1; index++)
      tokens.add(`${chars[index]}${chars[index + 1]}`)
  }
  return [...tokens]
}
