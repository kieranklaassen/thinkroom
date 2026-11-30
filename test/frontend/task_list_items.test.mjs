import assert from 'node:assert/strict'
import test from 'node:test'
import { enableSuggestChanges, isSuggestChangesEnabled, suggestChanges } from '@handlewithcare/prosemirror-suggest-changes'
import { prosePluginsCtx } from '@milkdown/kit/core'
import { buildEditor, installDom } from './editor_content_fixture.mjs'

const { suggestDispatch } = await import('../../app/frontend/editor/suggest_changes/intercept.ts')
const { interactiveTaskListItems, taskPersistenceCtx } = await import('../../app/frontend/editor/task_list_items.ts')
const { ctx, parse, serialize, createState, nodeView } = await buildEditor()
const document = installDom()

const SOURCE = '- [ ] one\n- [x] two\n  - [ ] inner\n- plain\n'
const lines = (doc) => serialize(doc).split('\n').map((line) => line.trim()).filter(Boolean)

/** A page showing the source's list items; `item` finds one by its own text. */
function open({ enabled = true, suggesting = false } = {}) {
  const page = { enabled, persisted: 0 }
  ctx.set(taskPersistenceCtx.key, { persist: () => { page.persisted += 1 }, enabled: () => page.enabled })
  const plugins = [...ctx.get(prosePluginsCtx), suggestChanges()]
  const view = {
    dom: document.createElement('div'),
    state: createState(parse(SOURCE), plugins),
    updateState(state) { this.state = state },
  }
  view.dispatch = suggestDispatch.bind(view)
  if (suggesting) {
    enableSuggestChanges(view.state, (tr) => view.updateState(view.state.apply(tr)))
    assert.ok(isSuggestChangesEnabled(view.state))
  }
  const items = new Map()
  view.state.doc.descendants((node, pos) => {
    if (node.type.name !== 'list_item') return
    const item = { pos }
    Object.assign(item, nodeView('list_item')(node, view, () => item.pos))
    item.checkbox = item.dom.querySelector('input')
    item.node = () => view.state.doc.nodeAt(pos)
    item.click = () => {
      item.checkbox.checked = !item.checkbox.checked
      item.checkbox.dispatchEvent(new Event('change'))
    }
    items.set(node.firstChild.textContent, item)
    view.dom.append(item.dom)
  })
  return Object.assign(page, { view, item: (text) => items.get(text) })
}

test('tasks show their state and plain items have no checkbox', () => {
  const page = open()
  assert.deepEqual(
    ['one', 'two', 'inner'].map((text) => [page.item(text).checkbox.checked, page.item(text).checkbox.getAttribute('aria-label')]),
    [[false, 'Mark task complete'], [true, 'Mark task incomplete'], [false, 'Mark task complete']],
  )
  assert.equal(page.item('plain').checkbox, null)
})

test('a task\'s box is a checkbox outside the text that can be edited', () => {
  const { dom, checkbox, contentDOM } = open().item('one')
  assert.equal(checkbox.type, 'checkbox')
  const editable = (node) => {
    for (let at = node; at !== dom; at = at.parentNode) if (at.contentEditable === 'false') return false
    return true
  }
  assert.deepEqual([editable(checkbox), editable(contentDOM)], [false, true])
})

test('checking a task writes it to the Markdown, changes no other item and saves', () => {
  const page = open()
  page.item('one').click()
  assert.deepEqual(lines(page.view.state.doc), ['* [x] one', '* [x] two', '* [ ] inner', '* plain'])
  assert.equal(page.persisted, 1)
})

test('a task can be unchecked', () => {
  const page = open()
  page.item('two').click()
  assert.deepEqual(lines(page.view.state.doc), ['* [ ] one', '* [ ] two', '* [ ] inner', '* plain'])
})

test('a click where tasks may not be changed is undone and saves nothing', () => {
  const page = open({ enabled: false })
  assert.equal(page.item('one').checkbox.disabled, true)
  page.item('one').click()
  assert.equal(page.item('one').checkbox.checked, false)
  assert.deepEqual(lines(page.view.state.doc), lines(parse(SOURCE)))
  assert.equal(page.persisted, 0)
})

test('a click on a task that is no longer in the document is undone and saves nothing', () => {
  const page = open()
  const item = page.item('one')
  item.pos = undefined
  item.click()
  assert.equal(item.checkbox.checked, false)
  assert.deepEqual(lines(page.view.state.doc), lines(parse(SOURCE)))
  assert.equal(page.persisted, 0)
})

test('a box the editor has thrown away changes nothing', () => {
  const page = open()
  page.item('one').destroy()
  page.item('one').click()
  assert.deepEqual(lines(page.view.state.doc), lines(parse(SOURCE)))
  assert.equal(page.persisted, 0)
})

test('checking a task while suggesting changes it directly, with no suggestion to review', () => {
  const page = open({ suggesting: true })
  page.item('one').click()
  assert.equal(lines(page.view.state.doc)[0], '* [x] one')
  page.view.state.doc.descendants((node) => {
    assert.deepEqual(node.marks.map((mark) => mark.type.name), [])
  })
})

test('a task changed elsewhere updates the box already on the page, and the next click starts from it', () => {
  const page = open()
  const item = page.item('one')
  page.view.dispatch(page.view.state.tr.setNodeMarkup(item.pos, undefined, { ...item.node().attrs, checked: true, label: 'changed' }))
  assert.equal(item.update(item.node()), true)
  assert.equal(item.checkbox.checked, true)
  item.click()
  assert.deepEqual([item.node().attrs.checked, item.node().attrs.label], [false, 'changed'])
})

test('an item that becomes a task, or stops being one, is drawn again', () => {
  const page = open()
  const task = page.item('one')
  const plain = page.item('plain')
  assert.equal(task.update(plain.node()), false)
  assert.equal(plain.update(task.node()), false)
  assert.equal(plain.update(plain.node()), true)
})

test('boxes follow the mode the page is switched to', () => {
  const page = open({ enabled: false })
  const plugins = interactiveTaskListItems.flatMap((feature) => feature.plugin?.() ?? [])
  const views = plugins.map((plugin) => plugin.spec.view(page.view))
  assert.equal(page.item('one').checkbox.disabled, true)
  page.enabled = true
  views.forEach((view) => view.update(page.view, page.view.state))
  assert.deepEqual(['one', 'two', 'inner'].map((text) => page.item(text).checkbox.disabled), [false, false, false])
})

test('the editor leaves clicks on the box alone and takes those on the text', () => {
  const { dom, stopEvent, contentDOM, checkbox } = open().item('one')
  assert.equal(stopEvent({ target: checkbox }), true)
  assert.equal(stopEvent({ target: contentDOM }), false)
  assert.equal(dom.contains(contentDOM), true)
})
