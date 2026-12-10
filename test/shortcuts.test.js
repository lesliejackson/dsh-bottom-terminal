import assert from 'node:assert/strict'
import test from 'node:test'
import { pageSwitchDirection, registerShortcuts } from '../src/shortcuts.js'

test('dock shortcuts are discoverable and keep their defaults out of the host registry', () => {
  const commands = new Map()
  const oldWindow = globalThis.window
  globalThis.window = new EventTarget()

  try {
    const dispose = registerShortcuts({
      runtime: 'desktop',
      platform: 'windows',
      register(command) {
        commands.set(command.id, command)
        return () => commands.delete(command.id)
      },
    }, (key, params) => params ? key + ':' + params.name + ':' + params.keys : key, {})

    const paneCommands = new Map([
      ['splitRight', 'Ctrl+Shift+1'],
      ['splitDown', 'Ctrl+Shift+2'],
      ['focusPaneLeft', 'Ctrl+Shift+←'],
      ['focusPaneRight', 'Ctrl+Shift+→'],
      ['focusPaneUp', 'Ctrl+Shift+↑'],
      ['focusPaneDown', 'Ctrl+Shift+↓'],
      ['togglePaneZoom', 'Ctrl+M'],
    ])
    for (const [key, alias] of paneCommands) {
      const command = commands.get('bottom-terminal.' + key)
      assert.deepEqual(command.defaults, {}, key)
      assert.ok(command.aliases.includes('分屏'), key)
      assert.ok(command.aliases.includes(alias), key)
      assert.equal(command.label(), 'paneCommand:' + key + ':' + alias)
    }
    assert.equal(commands.get('bottom-terminal.newTab').label(), 'newTab')
    assert.deepEqual(commands.get('bottom-terminal.newTab').defaults['desktop:windows'], {
      code: 'Backslash', modifiers: ['primary', 'shift'],
    })
    dispose()
    assert.equal(commands.size, 0)
  } finally {
    if (oldWindow === undefined) delete globalThis.window
    else globalThis.window = oldWindow
  }
})

test('the page tab chord matches only bare Ctrl+PageUp and Ctrl+PageDown', () => {
  assert.equal(pageSwitchDirection({ ctrlKey: true, code: 'PageUp' }), -1)
  assert.equal(pageSwitchDirection({ ctrlKey: true, code: 'PageDown' }), 1)
  assert.equal(pageSwitchDirection({ ctrlKey: false, code: 'PageUp' }), 0)
  assert.equal(pageSwitchDirection({ ctrlKey: true, shiftKey: true, code: 'PageUp' }), 0)
  assert.equal(pageSwitchDirection({ ctrlKey: true, altKey: true, code: 'PageDown' }), 0)
  assert.equal(pageSwitchDirection({ ctrlKey: true, metaKey: true, code: 'PageDown' }), 0)
  assert.equal(pageSwitchDirection({ ctrlKey: true, code: 'Home' }), 0)
})

test('Ctrl+PageUp/PageDown switch tabs inside a terminal and never reach the shell', () => {
  const listeners = new Map()
  const previous = { window: globalThis.window, document: globalThis.document, Element: globalThis.Element }
  const calls = []
  class FakeElement {
    constructor(selectors = []) { this.selectors = new Set(selectors) }
    closest(selector) { return this.selectors.has(selector) ? this : null }
  }
  const terminal = new FakeElement(['.dsh-bottom-terminal', '.xterm'])
  globalThis.window = {
    addEventListener: (type, listener) => listeners.set(type, listener),
    removeEventListener: (type, listener) => listeners.delete(type),
  }
  globalThis.document = { querySelector: () => null }
  globalThis.Element = FakeElement

  const actions = { current: { previousTab: () => calls.push(-1), nextTab: () => calls.push(1) } }
  const commands = new Map()
  const service = {
    runtime: 'desktop', platform: 'windows',
    register(command) {
      commands.set(command.id, command)
      return () => commands.delete(command.id)
    },
    config: { getSnapshot: () => ({ status: 'ready' }) },
    catalog: { getSnapshot: () => [] },
    describeBinding: () => ({ conflicts: [] }),
  }

  function keydown(overrides = {}) {
    return {
      code: 'PageUp', key: 'PageUp', keyCode: 33,
      ctrlKey: true, shiftKey: false, altKey: false, metaKey: false,
      repeat: false, defaultPrevented: false, isComposing: false,
      target: terminal,
      getModifierState: () => false,
      preventDefault() { this.defaultPrevented = true },
      stopPropagation() { this.propagationStopped = true },
      ...overrides,
    }
  }

  let dispose
  try {
    dispose = registerShortcuts(service, key => key, actions)
    const handler = listeners.get('keydown')
    assert.equal(typeof handler, 'function')

    const up = keydown()
    handler(up)
    assert.equal(up.defaultPrevented, true)
    assert.equal(up.propagationStopped, true)
    assert.deepEqual(calls, [-1])

    const down = keydown({ code: 'PageDown', key: 'PageDown', keyCode: 34 })
    handler(down)
    assert.deepEqual(calls, [-1, 1])

    // Outside the focused terminal the chord stays untouched.
    const outside = keydown({ target: new FakeElement() })
    handler(outside)
    assert.equal(outside.defaultPrevented, false)
    assert.deepEqual(calls, [-1, 1])

    // A lone tab still consumes the chord, so the escape never reaches the shell.
    actions.current = {}
    const single = keydown()
    handler(single)
    assert.equal(single.defaultPrevented, true)
    assert.deepEqual(calls, [-1, 1])

    // Other modifiers keep their meaning for the shell.
    actions.current = { previousTab: () => calls.push('previous') }
    const shifted = keydown({ shiftKey: true })
    handler(shifted)
    assert.equal(shifted.defaultPrevented, false)
    assert.deepEqual(calls, [-1, 1])

    dispose()
    dispose = undefined
    assert.equal(listeners.has('keydown'), false)
  } finally {
    if (dispose) dispose()
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[name]
      else globalThis[name] = value
    }
  }
})
