import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

// A small page for components and hooks to run on: state by place in the tree,
// effects in order, and elements that know their parents and bubble events.
const runtime = (globalThis.componentPage = { instance: null, cursor: 0, ids: 0 })
const same = (deps, previous) => deps && previous && deps.every((dep, index) => Object.is(dep, previous[index]))
const slot = (make) => {
  const { slots } = runtime.instance
  const index = runtime.cursor++
  return (slots[index] ??= make())
}
const effect = (kind) => (run, deps) => {
  const entry = slot(() => ({}))
  const { instance } = runtime
  if (same(deps, entry.deps)) return
  entry.deps = deps
  instance.effects.push({ kind, entry, run })
}
runtime.hooks = {
  useState(initial) {
    const entry = slot(() => ({ value: typeof initial === 'function' ? initial() : initial }))
    const { page } = runtime.instance
    entry.set ??= (value) => {
      const next = typeof value === 'function' ? value(entry.value) : value
      if (Object.is(next, entry.value)) return
      entry.value = next
      page.dirty = true
    }
    return [entry.value, entry.set]
  },
  useRef: (initial) => slot(() => ({ current: initial })),
  useMemo(make, deps) {
    const entry = slot(() => ({}))
    if (!same(deps, entry.deps)) Object.assign(entry, { deps, value: make() })
    return entry.value
  },
  useId: () => slot(() => ({ id: `id-${++runtime.ids}` })).id,
  useEffect: effect('passive'),
  useLayoutEffect: effect('layout'),
}

const STUBS = {
  react: `export const { useState, useRef, useMemo, useId, useEffect, useLayoutEffect } = r.hooks
    export const useCallback = (callback, deps) => useMemo(() => callback, deps)
    export const Fragment = ({ children }) => children`,
  // A portal's events still bubble to what rendered it, but that does not contain it.
  'react-dom': `export const createPortal = (children) => ({ type: 'portal', props: { children } })`,
  'react/jsx-runtime': `export const jsx = (type, props, key) => ({ type, props, key })
    export const jsxs = jsx
    export const Fragment = ({ children }) => children`,
}
export const jsx = (type, { key, ...props }, ...children) => ({ type, key, props: { ...props, children } })

export function loadApp(stubs = {}) {
  const all = { ...STUBS, ...stubs }
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (!context.parentURL?.includes('/app/frontend/')) return nextResolve(specifier, context)
      if (specifier in all) {
        return { url: `data:text/javascript,${encodeURIComponent(`const r = globalThis.componentPage\n${all[specifier]}`)}`, shortCircuit: true }
      }
      if (specifier.startsWith('.')) {
        const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)
        const file = [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((candidate) => existsSync(candidate))
        if (file) return { url: pathToFileURL(file).href, shortCircuit: true }
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (!url.endsWith('.tsx')) return nextLoad(url, context)
      const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
      })
      return { format: 'module', source: outputText, shortCircuit: true }
    },
  })
  return (file) => import(`../../app/frontend/${file}`)
}

export class FakeElement {
  constructor() {
    // Left out of what a failed assertion prints: they lead to the whole page.
    for (const name of ['page', 'parent', 'content']) Object.defineProperty(this, name, { writable: true, enumerable: false })
    this.content = []
  }

  get children() { return this.content.filter((part) => part instanceof FakeElement) }
  get classes() { return (this.props.className ?? '').split(' ').filter(Boolean) }
  get tagName() { return this.type.toUpperCase() }
  get previousElementSibling() { return this.sibling(-1) }
  get nextElementSibling() { return this.sibling(1) }
  sibling(step) { return this.parent.children[this.parent.children.indexOf(this) + step] ?? null }
  matches(list) {
    return list.split(/,\s*/).some((one) => {
      const [, attribute, value] = one.match(/^\[([\w-]+)="([^"]*)"\]$/) ?? []
      if (attribute) return String(this.props[attribute]) === value
      assert.match(one, /^\.?[\w-]+$/, 'a selector this page does not know')
      return one.startsWith('.') ? this.classes.includes(one.slice(1)) : this.type === one
    })
  }
  closest(list) { return this.matches(list) ? this : this.parent?.closest(list) ?? null }
  querySelector(list) { return this.within(list)[0] ?? null }
  querySelectorAll(list) { return this.within(list) }
  contains(other) { return other === this || Boolean(other?.parent && other.type !== 'portal' && this.contains(other.parent)) }
  within(list) { return this.children.flatMap((child) => [...(child.matches(list) ? [child] : []), ...child.within(list)]) }
  get text() { return this.content.map((part) => (part instanceof FakeElement ? part.text : part)).join('') }
  focus(options) { Object.assign(this.page, { focused: this, focusOptions: options }) }
  blur() { this.page.focused = null; this.props.onBlur?.({ target: this, currentTarget: this }) }
  scrollIntoView(options) { this.page.scrolls.push([this, options]) }
  setPointerCapture(id) { this.captured = id }
  get offsetWidth() { return this.page.sizeOf(this).width }
  get offsetHeight() { return this.page.sizeOf(this).height }
  getBoundingClientRect() {
    const box = { top: 0, left: 0, ...this.page.sizeOf(this) }
    return { right: box.left + box.width, bottom: box.top + box.height, ...box }
  }
}

const attach = (ref, element) => { if (typeof ref === 'function') ref(element); else ref.current = element }

/** Mounts `type` and keeps it: `props` are changed with `update`. */
export function mount(type, props, { sizeOf = () => ({ width: 0, height: 0 }) } = {}) {
  let instances = new Map()
  let elements = new Map()
  let refs = new Map()
  const page = { focused: null, focusOptions: undefined, scrolls: [], dirty: false, sizeOf }
  const root = Object.assign(new FakeElement(), { type: 'body', props: {}, page })

  function render() {
    const before = { instances, elements, refs }
    ;[instances, elements, refs] = [new Map(), new Map(), new Map()]
    const effects = []
    const expand = (node, place, parent) => {
      if (node == null || typeof node === 'boolean') return []
      if (Array.isArray(node)) return node.flatMap((child, index) => expand(child, `${place}/${child?.key ?? index}`, parent))
      if (typeof node !== 'object') return [String(node)]
      const id = `${place}<${node.type.name ?? node.type}>`
      if (typeof node.type === 'function') {
        const instance = before.instances.get(id) ?? { slots: [], page }
        instances.set(id, instance)
        instance.effects = []
        Object.assign(runtime, { instance, cursor: 0 })
        const content = expand(node.type(node.props), id, parent)
        effects.push(...instance.effects)
        return content
      }
      const element = before.elements.get(id) ?? Object.assign(new FakeElement(), { page })
      elements.set(id, element)
      Object.assign(element, { type: node.type, props: node.props, parent })
      element.content = expand(node.props.children, id, element)
      if (node.props.ref) refs.set(id, { ref: node.props.ref, element })
      return [element]
    }
    root.content = expand({ type, props: page.props }, '', root)

    for (const [id, old] of before.refs) if (refs.get(id)?.ref !== old.ref) attach(old.ref, null)
    for (const [id, { ref, element }] of refs) if (before.refs.get(id)?.ref !== ref) attach(ref, element)
    for (const [id, gone] of before.instances) if (!instances.has(id)) leave(gone)
    for (const kind of ['layout', 'passive']) {
      const due = effects.filter((entry) => entry.kind === kind)
      for (const { entry } of due) entry.cleanup?.()
      for (const { entry, run } of due) entry.cleanup = run()
    }
  }
  const leave = (instance) => instance.slots.forEach((entry) => {
    entry.cleanup?.()
    entry.cleanup = undefined
  })
  const flush = () => {
    for (let pass = 0; page.dirty; pass += 1) {
      assert.ok(pass < 25, 'the page never stops rendering')
      page.dirty = false
      render()
    }
  }

  return Object.assign(page, {
    update(changes = {}) {
      page.props = { ...page.props, ...changes }
      page.dirty = true
      flush()
      return page
    },
    all(selector) { flush(); return root.within(selector) },
    find(selector) { return page.all(selector)[0] },
    text() { flush(); return root.text },
    /** Sends an event to an element and, as it bubbles, to those around it. */
    send(element, handler, event = {}) {
      flush()
      const sent = {
        button: 0, target: element, defaultPrevented: false, stopped: false,
        preventDefault() { this.defaultPrevented = true }, stopPropagation() { this.stopped = true }, ...event,
      }
      for (let at = element; at && !sent.stopped; at = at.parent) {
        sent.currentTarget = at
        at.props[handler]?.(sent)
      }
      flush()
      return sent
    },
    press(element) {
      assert.ok(element, 'nothing to press')
      if (element.props.disabled) return
      const sent = page.send(element, 'onClick')
      const submits = element.type === 'button' && (element.props.type ?? 'submit') === 'submit'
      const form = submits && element.closest('form')
      if (form && !sent.defaultPrevented) page.send(form, 'onSubmit')
    },
    hover(element) { flush(); element.props.onMouseEnter?.({}); flush() },
    unhover(element) { flush(); element.props.onMouseLeave?.({}); flush() },
    unmount() {
      for (const { ref } of refs.values()) attach(ref, null)
      instances.forEach(leave)
    },
  }).update(props)
}

/** Window, frames and resize observers that only move when a test moves them. */
export function fakeBrowser() {
  let listeners = []
  const observers = new Set()
  const target = () => {
    const own = {}
    const capturing = (options) => options === true || Boolean(options?.capture)
    own.addEventListener = (type, listener, options) => listeners.push({ own, type, listener, capture: capturing(options) })
    own.removeEventListener = (type, listener, options) => {
      listeners = listeners.filter((entry) => entry.own !== own || entry.type !== type
        || entry.listener !== listener || entry.capture !== capturing(options))
    }
    return own
  }
  const frames = new Map()
  let frame = 0
  Object.assign(globalThis, {
    Element: FakeElement,
    HTMLElement: FakeElement,
    window: { innerWidth: 1000, innerHeight: 800, getSelection: () => null, ...target() },
    document: { documentElement: { dataset: {} }, ...target() },
    requestAnimationFrame: (callback) => { frames.set(++frame, callback); return frame },
    cancelAnimationFrame: (id) => frames.delete(id),
    getComputedStyle: (element) => ({ display: element.props.hidden ? 'none' : 'block' }),
    ResizeObserver: class {
      observed = new Set()
      constructor(callback) { this.callback = callback; observers.add(this) }
      observe(element) { this.observed.add(element) }
      disconnect() { observers.delete(this) }
    },
  })
  return {
    frames, observers,
    /** An event on something inside the page; a load does not bubble to it. */
    emit: (type, event = {}) => listeners.filter((entry) => entry.type === type && (type !== 'load' || entry.capture))
      .forEach(({ listener }) => listener(event)),
    listening: () => listeners.length,
    runFrames() { const due = [...frames.values()]; frames.clear(); due.forEach((callback) => callback()) },
    reportSizes() {
      for (const { observed, callback } of observers) {
        callback([...observed].map((element) => ({ target: element, contentRect: { width: element.offsetWidth, height: element.offsetHeight } })))
      }
    },
  }
}
