import { createParser, type Parser } from '@milkdown/plugin-highlight/shiki'
import { connectedImport, isOffline } from './connection'

let readyParser: Parser | null = null

/** Singleton shiki-backed parser for code block highlighting. */
const shikiParser = connectedImport<Parser>(async () => {
  // Everything is requested together, so nothing waits for shiki's core to
  // arrive first, and one failed request fails the whole load.
  const [{ createHighlighterCore }, { createOnigurumaEngine }, wasm, theme, langs] = await Promise.all([
    import('shiki/core'),
    import('shiki/engine/oniguruma'),
    import('shiki/wasm'),
    import('shiki/themes/github-light.mjs'),
    Promise.all([
      import('shiki/langs/javascript.mjs'),
      import('shiki/langs/typescript.mjs'),
      import('shiki/langs/tsx.mjs'),
      import('shiki/langs/jsx.mjs'),
      import('shiki/langs/ruby.mjs'),
      import('shiki/langs/python.mjs'),
      import('shiki/langs/json.mjs'),
      import('shiki/langs/bash.mjs'),
      import('shiki/langs/html.mjs'),
      import('shiki/langs/css.mjs'),
      import('shiki/langs/markdown.mjs'),
      import('shiki/langs/sql.mjs'),
      import('shiki/langs/yaml.mjs'),
      import('shiki/langs/go.mjs'),
      import('shiki/langs/rust.mjs'),
    ]),
  ])
  const highlighter = await createHighlighterCore({
    engine: createOnigurumaEngine(wasm),
    themes: [theme.default],
    langs: langs.map((lang) => lang.default),
  })
  const base = createParser(highlighter, { theme: 'github-light' })
  // Unknown languages must degrade to plain text, not crash the editor.
  readyParser = (options) => {
    try {
      return base(options)
    } catch {
      return []
    }
  }
  return readyParser
})

/**
 * The pending-parser promise handed to one editor's prosemirror-highlight
 * while shiki loads. The plugin subscribes to it once per code block on every
 * view update and dispatches a full refresh transaction from every
 * subscription when it settles, so a document with N code blocks rebuilt every
 * code decoration N times, and an offline edit queued one more refresh per
 * view update. While a subscription waits, later ones never settle: the plugin
 * only uses them to learn that loading finished, so one wake-up is all it
 * needs. Extends Promise because the plugin identifies pending results with
 * `instanceof Promise`.
 */
class CoalescedLoad extends Promise<void> {
  static get [Symbol.species]() {
    return Promise
  }

  private claimed = false

  constructor(private readonly loaded: Promise<void>) {
    super(() => undefined)
  }

  override then<TResult1 = void, TResult2 = never>(
    onfulfilled?: ((value: void) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    // A promise of its own: a shared one would keep every declined callback.
    if (this.claimed) return new Promise(() => undefined)
    this.claimed = true
    const release = () => {
      this.claimed = false
    }
    this.loaded.then(release, release)
    return this.loaded.then(onfulfilled, onrejected)
  }
}

let loading: Promise<void> | null = null

// One load per page, started only while connected. Browsers remember a failed
// import, so a load that fails leaves code plain until the page is reloaded.
const startLoading = (): Promise<void> => {
  if (!loading) {
    loading = shikiParser.whenOnline().then(() => undefined)
    loading.catch(() => undefined)
  }
  return loading
}

/** Start loading shiki before the first code block asks for it. Skipped
 * offline: a code block asks again and waits for the connection itself. */
export const warmHighlighter = (): void => {
  if (!isOffline()) startLoading()
}

/**
 * Non-blocking parser so the editor never waits on shiki to paint, and a
 * document without code never loads it. While the highlighter loads, it
 * returns the in-flight promise — prosemirror-highlight's documented lazy
 * protocol — and the plugin re-renders decorations when it resolves. Once
 * ready, it highlights synchronously. If shiki fails to load, code blocks stay
 * plain text. Each editor needs a parser of its own: a shared one would wake
 * only the first editor.
 */
export function lazyShikiParser(): Parser {
  let pending: CoalescedLoad | null = null
  return (options) => {
    if (readyParser) return readyParser(options)
    pending ??= new CoalescedLoad(startLoading())
    return pending
  }
}
