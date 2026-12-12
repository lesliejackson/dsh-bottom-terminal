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
      ['togglePaneZoom', 'Ctrl+M / Alt+M'],
    ])
    for (const [key, alias] of paneCommands) {
      const command = commands.get('bottom-terminal.' + key)
      assert.deepEqual(command.defaults, {}, key)
      assert.ok(command.aliases.includes('分屏'), key)
      for (const keys of alias.split(' / ')) assert.ok(command.aliases.includes(keys), key)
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

function withShortcuts(check) {
  const listeners = new Map()
  const previous = { window: globalThis.window, document: globalThis.document, Element: globalThis.Element }
  class FakeElement {
    constructor(selectors = []) { this.selectors = new Set(selectors) }
    closest(selector) { return this.selectors.has(selector) ? this : null }
  }
  const terminal = new FakeElement(['.dsh-bottom-terminal', '.xterm'])
  globalThis.window = {
    addEventListener: (type, listener) => listeners.set(type, listener),
    removeEventListener: (type, listener) => listeners.delete(type),
  }
  globalThis.document = { querySelector: () => null, activeElement: terminal }
  globalThis.Element = FakeElement

  const actions = { current: {} }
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

    check({ actions, service, handler, keydown, FakeElement, commands, listeners, terminal })
    dispose()
    dispose = undefined
    assert.equal(listeners.size, 0)
  } finally {
    if (dispose) dispose()
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[name]
      else globalThis[name] = value
    }
  }
}

test('Ctrl+PageUp/PageDown switch tabs inside a terminal and never reach the shell', () => {
  withShortcuts(({ actions, handler, keydown, FakeElement }) => {
    const calls = []
    actions.current = { previousTab: () => calls.push(-1), nextTab: () => calls.push(1) }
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
  })
})

test('Alt+M and Ctrl+M share pane zoom until the user rebinds or clears it', () => {
  withShortcuts(({ actions, service, handler, keydown, FakeElement }) => {
    const row = { id: 'bottom-terminal.togglePaneZoom', issue: null, conflicts: [], modified: false }
    service.catalog.getSnapshot = () => [row]
    let calls = 0
    function press(modifiers) {
      const event = keydown({ code: 'KeyM', key: 'm', keyCode: 77, ctrlKey: false, ...modifiers })
      handler(event)
      return event.defaultPrevented
    }

    assert.equal(press({ altKey: true }), false) // No split
    actions.current.togglePaneZoom = () => calls++
    assert.equal(press({ altKey: true }), true)
    assert.equal(press({ ctrlKey: true }), true)
    assert.equal(press({ altKey: true, repeat: true }), true)
    assert.equal(press({ altKey: true, target: new FakeElement() }), false)
    assert.equal(press({ altKey: true, ctrlKey: true }), false)
    assert.equal(calls, 2)

    service.describeBinding = binding => ({ conflicts: binding.modifiers.includes('alt') ? ['other'] : [] })
    assert.equal(press({ altKey: true }), false)
    assert.equal(press({ ctrlKey: true }), true)
    service.describeBinding = () => ({ conflicts: [] })
    row.modified = true
    row.binding = { code: 'KeyM', modifiers: ['shift', 'alt'] }
    assert.equal(press({ altKey: true }), false)
    assert.equal(press({ ctrlKey: true }), false)
    assert.equal(press({ altKey: true, shiftKey: true }), true)
    row.binding = null
    assert.equal(press({ altKey: true }), false)
    assert.equal(calls, 4)
  })
})

function withPicker(t, check) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  withShortcuts(context => {
    const { actions, handler, keydown, listeners, service, terminal } = context
    const selected = []
    const hints = []
    const picker = {
      tabId: 4, panes: new Map([[4, {}], [12, {}], [7, {}]]),
      selectPane: id => selected.push(id), setNumberPrefix: value => hints.push(value),
    }
    actions.current.panePicker = picker
    const rows = [
      { id: 'bottom-terminal.splitRight', modified: false, issue: null, conflicts: [] },
      { id: 'bottom-terminal.closeActiveTab', binding: { code: 'Digit9', modifiers: ['control', 'shift'] } },
    ]
    service.catalog.getSnapshot = () => rows
    function press(code, overrides) {
      const event = keydown({ code, key: code === 'ShiftLeft' ? 'Shift' : code, shiftKey: true, ...overrides })
      handler(event)
      return event
    }
    function hold(overrides) {
      press('ShiftLeft', overrides)
      t.mock.timers.tick(350)
    }
    function release() { listeners.get('keyup')({ ctrlKey: true, shiftKey: false, target: terminal }) }
    check({ ...context, selected, hints, picker, press, hold, release })
  })
}

test('a quick split stays a split, held digits select in layout order without reaching xterm', t => {
  withPicker(t, ({ actions, press, release, hints, selected }) => {
    let splits = 0
    actions.current.splitRight = () => splits++
    press('ShiftLeft')
    t.mock.timers.tick(349)
    press('Digit1')
    t.mock.timers.tick(500)
    assert.equal(splits, 1)
    assert.deepEqual(hints, [])
    release()

    press('ControlRight', { key: 'Control' })
    t.mock.timers.tick(350)
    assert.deepEqual(hints, [''])
    assert.equal(press('Digit1').defaultPrevented, true)
    assert.equal(press('Numpad2').propagationStopped, true)
    press('Digit2', { repeat: true })
    assert.equal(press('Digit8').defaultPrevented, true)
    assert.deepEqual(selected, [4, 12])
    assert.equal(splits, 1)
    release()
    assert.equal(hints.at(-1), null)
  })
})

test('native Ctrl+Shift+9 cannot close the tab while numbers are visible', t => {
  withPicker(t, ({ actions, commands, terminal, picker, selected, hold, release }) => {
    let closed = 0
    actions.current.closeActiveTab = () => closed++
    const close = commands.get('bottom-terminal.closeActiveTab')
    const nativeNine = () => close.resolve({ target: terminal, modal: null }).run()
    hold()
    nativeNine()
    assert.deepEqual(selected, [])
    release()
    for (let i = 4; i <= 9; i++) picker.panes.set(i + 20, {})
    hold()
    nativeNine()
    assert.deepEqual(selected, [29])
    assert.equal(closed, 0)
    release()
    nativeNine()
    assert.equal(closed, 1)
  })
})

test('multi-digit selection waits for a full number or modifier release', t => {
  withPicker(t, ({ hold, press, release, picker, hints, selected }) => {
    for (let i = 4; i <= 12; i++) picker.panes.set(i + 20, {})
    hold()
    press('Digit1')
    assert.equal(hints.at(-1), '1')
    assert.deepEqual(selected, [])
    press('Digit0')
    assert.deepEqual(selected, [30])
    press('Digit1')
    release()
    assert.deepEqual(selected, [30, 4])
  })
})

test('the hold is scoped to split terminals and cancels cleanly', t => {
  withPicker(t, ({ actions, press, hold, release, hints, listeners, FakeElement }) => {
    hold({ target: new FakeElement() })
    hold({ isComposing: true })
    press('ShiftLeft')
    release()
    t.mock.timers.tick(500)
    assert.deepEqual(hints, [])
    hold()
    listeners.get('blur')()
    assert.equal(hints.at(-1), null)
    hold()
    assert.equal(press('Escape').defaultPrevented, true)
    assert.equal(hints.at(-1), null)
    hold()
    listeners.get('focusin')({ target: new FakeElement() })
    assert.equal(hints.at(-1), null)
    hold()
    listeners.get('pointerdown')()
    assert.equal(hints.at(-1), null)
    delete actions.current.panePicker
    hold()
    assert.equal(hints.at(-1), null)
  })
})
