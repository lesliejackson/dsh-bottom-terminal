const profiles = ['desktop:windows', 'desktop:macos', 'desktop:linux', 'web:macos', 'web:windows']
const legacyShortcuts = [
  ['toggle', 'Backquote'],
  ['newTab', 'Backslash'],
  ['closeActiveTab', 'Digit9'],
  ['fullscreen', 'Quote'],
  ['previousTab', 'BracketLeft'],
  ['nextTab', 'BracketRight'],
  ['previousPane', 'Comma'],
  ['nextPane', 'Period'],
]
const controlShift = ['control', 'shift']
const paneShortcuts = [
  ['splitRight', 'Digit1', controlShift, 'Ctrl+Shift+1'],
  ['splitDown', 'Digit2', controlShift, 'Ctrl+Shift+2'],
  ['focusPaneLeft', 'ArrowLeft', controlShift, 'Ctrl+Shift+←'],
  ['focusPaneRight', 'ArrowRight', controlShift, 'Ctrl+Shift+→'],
  ['focusPaneUp', 'ArrowUp', controlShift, 'Ctrl+Shift+↑'],
  ['focusPaneDown', 'ArrowDown', controlShift, 'Ctrl+Shift+↓'],
  ['togglePaneZoom', 'KeyM', ['control'], 'Ctrl+M', { modifiers: ['alt'], label: 'Alt+M' }],
]
const paneKeys = new Set(paneShortcuts.map(([key]) => key))
const globalKeys = new Set(['toggle', 'newTab', 'fullscreen'])
const panelSelector = '.dsh-bottom-terminal'
const editableSelector = 'input, textarea, select, [contenteditable="true"], [contenteditable=""]'
const digitCode = /^(?:Digit|Numpad)([0-9])$/
const paneHoldMs = 350

function inTerminal(target) {
  return target instanceof Element && target.closest(panelSelector) && target.closest('.xterm')
}

function hasModal() {
  return document.querySelector('[role="dialog"][aria-modal="true"], [role="menu"], dialog[open]')
}

// Ctrl+PageUp/PageDown are the conventional tab chords of terminal emulators.
// xterm would encode them as CSI 5;5~ / CSI 6;5~; readline-based shells only
// know the unmodified PageUp/PageDown sequences, so they ring the bell and
// leave the shared "5~" tail in the prompt. The dock consumes the chord before
// xterm sees it, also with a single tab open.
export function pageSwitchDirection(event) {
  if (!event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return 0
  if (event.code === 'PageUp') return -1
  if (event.code === 'PageDown') return 1
  return 0
}

function matchesBinding(event, binding) {
  const { code, modifiers, secondCode } = binding
  return secondCode === undefined && event.code === code
    && event.ctrlKey === modifiers.includes('control')
    && event.altKey === modifiers.includes('alt')
    && event.shiftKey === modifiers.includes('shift')
    && event.metaKey === modifiers.includes('meta')
}

export function registerShortcuts(service, t, actions) {
  const linuxWeb = service.runtime === 'web' && service.platform === 'linux'
  const disposers = []
  const paneBindings = new Map()
  const linuxBindings = new Map()
  let holdTimer
  let picker
  let prefix = ''

  function cancelPicker() {
    if (holdTimer === undefined && !picker) return
    clearTimeout(holdTimer)
    holdTimer = undefined
    picker?.setNumberPrefix(null)
    picker = undefined
    prefix = ''
  }

  function selectNumber(number) {
    const current = actions.current?.panePicker
    if (!current || current.tabId !== picker?.tabId) return
    const id = Array.from(current.panes.keys())[number - 1]
    if (id !== undefined) current.selectPane(id)
  }

  function enterDigit(digit) {
    const number = Number(prefix + digit)
    // A valid number can also start a longer one. Release commits the shorter choice.
    prefix = number > 0 && number * 10 <= picker.panes.size ? String(number) : ''
    picker.setNumberPrefix(prefix)
    if (!prefix) selectNumber(number)
  }

  function keyup(event) {
    if (event.ctrlKey && event.shiftKey) return
    if (prefix && inTerminal(event.target) && !hasModal()) selectNumber(Number(prefix))
    cancelPicker()
  }

  function focusin(event) {
    if (!inTerminal(event.target)) cancelPicker()
  }

  function handlePicker(event, target) {
    if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey || !inTerminal(target)) {
      cancelPicker()
      return false
    }
    if (event.key === 'Control' || event.key === 'Shift') {
      const tabId = actions.current?.panePicker?.tabId
      if (tabId !== undefined && !event.repeat && !picker && holdTimer === undefined) {
        holdTimer = setTimeout(() => {
          holdTimer = undefined
          const current = actions.current?.panePicker
          if (current?.tabId !== tabId || !inTerminal(document.activeElement) || hasModal()) return
          picker = current
          picker.setNumberPrefix('')
        }, paneHoldMs)
      }
      return false
    }
    const digit = digitCode.exec(event.code)?.[1]
    if (picker && (digit || event.code === 'Escape')) {
      event.preventDefault()
      event.stopPropagation()
      if (!digit) cancelPicker()
      else if (!event.repeat) enterDigit(digit)
      return true
    }
    cancelPicker()
    return false
  }

  function resolve(key, target) {
    const inPanel = target?.closest(panelSelector)
    const terminal = target?.closest('.xterm')
    if ((key === 'closeActiveTab' || paneKeys.has(key)) && !inPanel) return
    if (paneKeys.has(key) && !terminal && target?.closest(editableSelector)) return
    if (!globalKeys.has(key) && terminal && !inPanel) return
    return actions.current?.[key]
  }

  for (const [key, code, modifiers = ['primary', 'shift'], keyLabel, alternate] of [...legacyShortcuts, ...paneShortcuts]) {
    const pane = keyLabel !== undefined
    const labels = alternate ? [keyLabel, alternate.label] : [keyLabel]
    const cyclic = key === 'previousPane' || key === 'nextPane'
    const supported = cyclic ? [...profiles, 'web:linux'] : profiles
    const binding = { code, modifiers }
    // DSH validates defaults for every profile at registration. Keep dock-scoped
    // defaults local so they also pass through outside the dock on native desktop.
    const id = 'bottom-terminal.' + key
    const defaults = pane ? {} : Object.fromEntries(supported.map(value => [value, binding]))
    try {
      disposers.push(service.register({
        id,
        // The editor shows these rows as unbound, so the name carries the working default.
        label: pane ? () => t('paneCommand', { name: t(key), keys: labels.join(' / ') }) : () => t(key),
        aliases: pane ? ['terminal', '底栏终端', '分屏', ...labels] : ['terminal'],
        defaults,
        regions: globalKeys.has(key) ? ['page', 'editable', 'terminal'] : ['page', 'terminal'],
        modals: [],
        resolve({ modal, target, source }) {
          // Desktop may deliver a registered digit directly (notably Ctrl+Shift+9,
          // close tab), bypassing the DOM capture listener.
          if (modal === null && picker && source !== 'menu' && inTerminal(target)) {
            const bound = service.catalog.getSnapshot().find(row => row.id === id)?.binding
            const digit = bound && digitCode.exec(bound.code)?.[1]
            if (digit && !bound.secondCode && bound.modifiers.length === 2
                && controlShift.every(modifier => bound.modifiers.includes(modifier))) {
              return { status: 'handled', run: () => enterDigit(digit) }
            }
          }
          cancelPicker()
          const run = modal === null ? resolve(key, target) : undefined
          return run ? { status: 'handled', run } : { status: 'pass' }
        },
      }))
      if (pane) {
        const bindings = [binding]
        if (alternate) bindings.push({ code, modifiers: alternate.modifiers })
        paneBindings.set(id, { key, bindings })
      }
      if (linuxWeb && !pane && !cyclic) linuxBindings.set(code, key)
    } catch (error) {
      console.warn('[bottom-terminal] Shortcut registration failed:', key, error)
    }
  }

  function keydown(event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229
        || event.key === 'Dead' || event.getModifierState('AltGraph')) return cancelPicker()
    const target = event.target instanceof Element ? event.target : null
    if (!target || target.closest('[role="dialog"]') || hasModal()) return cancelPicker()
    if (handlePicker(event, target)) return

    // Keep the emulator tab chord inside the terminal. It is handled before
    // the host's shortcuts so the escape sequence never reaches the shell, and
    // it is swallowed even when only one tab is open.
    const tabDirection = pageSwitchDirection(event)
    if (tabDirection !== 0 && inTerminal(target)) {
      event.preventDefault()
      event.stopPropagation()
      const run = tabDirection < 0 ? actions.current?.previousTab : actions.current?.nextTab
      run?.()
      return
    }

    // Capture matching commands before xterm consumes their key events.
    if (paneBindings.size && target.closest(panelSelector) && service.config.getSnapshot().status !== 'loading') {
      for (const row of service.catalog.getSnapshot()) {
        const spec = paneBindings.get(row.id)
        if (!spec || row.issue !== null || row.conflicts.length) continue
        const bindings = row.modified ? [row.binding] : spec.bindings
        const binding = bindings.find(item => item && matchesBinding(event, item))
        if (!binding) continue
        if (!row.modified && service.describeBinding(binding).conflicts.length) continue
        const run = resolve(spec.key, target)
        if (!run) return
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) run()
        return
      }
    }

    if (event.repeat || !event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return
    const legacy = linuxBindings.get(event.code)
    if (!legacy || (!globalKeys.has(legacy) && !target.closest(panelSelector) && target.closest(editableSelector))) return
    const run = resolve(legacy, target)
    if (!run) return
    event.preventDefault()
    event.stopPropagation()
    run()
  }

  // Keep local shortcuts available even if the host rejects command registration.
  function listen(type, handler, capture = true) {
    window.addEventListener(type, handler, capture)
    disposers.push(() => window.removeEventListener(type, handler, capture))
  }
  listen('keydown', keydown)
  listen('keyup', keyup)
  listen('focusin', focusin)
  listen('pointerdown', cancelPicker)
  listen('compositionstart', cancelPicker)
  listen('blur', cancelPicker, false) // Only window blur, not focus moving between panes.
  return () => {
    cancelPicker()
    for (const dispose of disposers) dispose()
  }
}
