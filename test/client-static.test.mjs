import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const clientPath = path.join(testDir, '..', 'client.js');
const SESSION_ID = 'session-persistent-test';

function readClientSource() {
  return fs.readFileSync(clientPath, 'utf8');
}

function createTestReact() {
  let currentInstance = null;
  let nextId = 0;

  const depsEqual = (left, right) => Array.isArray(left)
    && Array.isArray(right)
    && left.length === right.length
    && left.every((value, index) => Object.is(value, right[index]));

  const takeHook = (create) => {
    assert.ok(currentInstance, 'hook called outside a component render');
    const index = currentInstance.index++;
    if (!(index in currentInstance.hooks)) currentInstance.hooks[index] = create();
    return currentInstance.hooks[index];
  };

  const React = {
    createElement(type, props, ...children) {
      const flat = [];
      const append = (child) => {
        if (Array.isArray(child)) child.forEach(append);
        else if (child !== null && child !== undefined && child !== false) flat.push(child);
      };
      children.forEach(append);
      return { type, props: props ?? {}, children: flat };
    },
    useState(initial) {
      const hook = takeHook(() => ({
        value: typeof initial === 'function' ? initial() : initial,
      }));
      const setState = (next) => {
        hook.value = typeof next === 'function' ? next(hook.value) : next;
      };
      return [hook.value, setState];
    },
    useCallback(callback, deps) {
      const hook = takeHook(() => ({ callback, deps }));
      if (!depsEqual(hook.deps, deps)) {
        hook.callback = callback;
        hook.deps = deps;
      }
      return hook.callback;
    },
    useRef(initial) {
      return takeHook(() => ({ current: initial }));
    },
    useId() {
      return takeHook(() => `:dsh-persistent-test-${++nextId}:`);
    },
    useEffect(effect, deps) {
      const hook = takeHook(() => ({ initialized: false, deps: undefined, cleanup: undefined }));
      if (!hook.initialized || !depsEqual(hook.deps, deps)) {
        currentInstance.pendingEffects.push({ hook, effect, deps });
      }
    },
  };

  function mount(Component) {
    const instance = {
      Component,
      hooks: [],
      index: 0,
      hookCount: undefined,
      tree: null,
      pendingEffects: [],
    };
    return {
      get tree() {
        return instance.tree;
      },
      render(props) {
        instance.index = 0;
        instance.pendingEffects = [];
        const previous = currentInstance;
        currentInstance = instance;
        let nextTree;
        try {
          nextTree = Component(props);
        } finally {
          currentInstance = previous;
        }
        if (instance.hookCount === undefined) instance.hookCount = instance.index;
        else assert.equal(instance.index, instance.hookCount, 'component changed its hook count between renders');
        instance.tree = nextTree;
        const effects = instance.pendingEffects;
        instance.pendingEffects = [];
        for (const pending of effects) {
          const { hook, effect, deps } = pending;
          if (typeof hook.cleanup === 'function') {
            const cleanup = hook.cleanup;
            hook.cleanup = undefined;
            cleanup();
          }
          const cleanup = effect();
          hook.cleanup = typeof cleanup === 'function' ? cleanup : undefined;
          hook.deps = deps;
          hook.initialized = true;
        }
        return instance.tree;
      },
      unmount() {
        for (const hook of [...instance.hooks].reverse()) {
          if (hook && typeof hook.cleanup === 'function') {
            const cleanup = hook.cleanup;
            hook.cleanup = undefined;
            cleanup();
          }
        }
      },
    };
  }

  return { React, mount };
}

function loadClient(React, windowExtras = {}) {
  const source = readClientSource();
  let captured;
  const fakeWindow = {
    ...windowExtras,
    __ModuleLoader__: {
      load(definition) {
        captured = definition;
      },
    },
  };
  new Function('window', source)(fakeWindow);
  assert.ok(captured, 'window.__ModuleLoader__.load was not called');
  assert.equal(typeof captured.factory, 'function');
  const required = [];
  const client = captured.factory((name) => {
    required.push(name);
    if (name === 'react') return React;
    throw new Error(`unexpected require: ${name}`);
  });
  return { definition: captured, client, required };
}

function createRecordingSlots() {
  const registrations = [];
  const injections = [];
  const slots = {
    inject(name, callback) {
      injections.push(name);
      return callback();
    },
    register(options, component) {
      const registration = { options, component };
      registrations.push(registration);
      return () => {};
    },
  };
  return {
    slots,
    registrations,
    injections,
    get(name, key) {
      return registrations.find((registration) => registration.options.name === name
        && (key === undefined
          || registration.options.key === key
          || registration.options.id === key));
    },
  };
}

function createMockStore(initial) {
  let snapshot = initial;
  const listeners = new Set();
  return {
    getSnapshot() {
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next) {
      snapshot = next;
      for (const listener of [...listeners]) listener();
    },
    listenerCount() {
      return listeners.size;
    },
  };
}

function createEffectHost() {
  const disposers = [];
  return {
    effect(execute) {
      const dispose = execute();
      if (typeof dispose === 'function') disposers.push(dispose);
      return () => {
        const index = disposers.indexOf(dispose);
        if (index >= 0) disposers.splice(index, 1);
        if (typeof dispose === 'function') dispose();
      };
    },
    dispose() {
      while (disposers.length > 0) {
        const dispose = disposers.pop();
        if (typeof dispose === 'function') dispose();
      }
    },
  };
}

function modelSelectionProjection(current) {
  return {
    next: current ? { ...current } : null,
    lastUsed: current ? { ...current } : null,
  };
}

function makeSessionListSnapshot(state, mode) {
  const values = { modelSelection: modelSelectionProjection(state.current) };
  if (mode !== undefined) values.persistentMode = mode;
  return {
    ids: [SESSION_ID],
    byId: {
      [SESSION_ID]: {
        id: SESSION_ID,
        displayTitle: 'Persistent test',
        running: false,
        blank: false,
        updatedAt: 0,
      },
    },
    phase: 'ready',
    projectionsBySession: {
      [SESSION_ID]: { values, state: 'ready', error: null },
    },
  };
}

function makeDefaultState() {
  return {
    current: { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'low' },
    groups: [
      {
        id: 'other-provider',
        name: 'Other',
        models: [
          { id: 'deepseek-chat', name: 'Same model id elsewhere', reasoning: { efforts: [{ id: 'max' }] } },
        ],
      },
      {
        id: 'deepseek',
        name: 'DeepSeek',
        models: [
          {
            id: 'deepseek-chat',
            name: 'DeepSeek Chat',
            reasoning: {
              efforts: [{ id: 'off' }, { id: 'low' }, { id: 'max' }, { id: 'medium' }],
            },
          },
        ],
      },
    ],
  };
}

function setupToggle({
  state = makeDefaultState(),
  select = async () => ({ ok: true }),
  execute = async () => ({ ok: true, value: { result: { kind: 'success', text: 'ok' } } }),
  includeModelDirectories = true,
  directory,
  modelDirectories,
  fetch: fetchImpl,
  windowFetch,
} = {}) {
  const { React, mount } = createTestReact();
  const { client, required } = loadClient(React, windowFetch ? { fetch: windowFetch } : {});
  assert.deepEqual(required, ['react']);
  const recording = createRecordingSlots();
  const effectHost = createEffectHost();
  const selectCalls = [];
  const executeCalls = [];
  const directoryForCalls = [];
  const actualDirectory = directory ?? {
    store: createMockStore(state),
    select: async (selection) => {
      selectCalls.push(selection);
      return await select(selection);
    },
  };
  const ctx = {
    slots: recording.slots,
    remote: {
      commands: {
        execute: async (...args) => {
          executeCalls.push(args);
          return await execute(...args);
        },
      },
    },
    sessions: {
      list: createMockStore({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }),
    },
    effect: effectHost.effect,
  };
  if (includeModelDirectories) {
    ctx.modelDirectories = modelDirectories ?? {
      directoryFor(sessionId) {
        directoryForCalls.push(sessionId);
        return actualDirectory;
      },
    };
  }
  if (fetchImpl) ctx.fetch = fetchImpl;
  client.apply(ctx);
  const pane = recording.get('conversation.input.model.pane', 'persistent-mode');
  assert.ok(pane, 'persistent-mode pane was not registered');
  assert.equal(typeof pane.options.inject, 'function');
  const injected = pane.options.inject(SESSION_ID);
  assert.equal(typeof injected.setPersistent, 'function');
  return {
    setPersistent: injected.setPersistent,
    pausePersistent: injected.pausePersistent,
    resumePersistent: injected.resumePersistent,
    updatePersistentBudget: injected.updatePersistentBudget,
    selectCalls,
    executeCalls,
    directoryForCalls,
    recording,
    mount,
    ctx,
    directoryStore: actualDirectory.store,
    dispose: effectHost.dispose,
  };
}

function findAll(node, predicate, found = []) {
  if (node === null || node === undefined || typeof node !== 'object') return found;
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) findAll(child, predicate, found);
  return found;
}

function findOne(node, predicate, label = 'element') {
  const found = findAll(node, predicate);
  assert.equal(found.length, 1, `expected exactly one ${label}, got ${found.length}`);
  return found[0];
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return (node.children ?? []).map(textOf).join('');
}

function findRole(tree, role) {
  return findOne(tree, (node) => node.props?.role === role, `role=${role}`);
}

function findClass(tree, className) {
  return findOne(
    tree,
    (node) => typeof node.props?.className === 'string'
      && node.props.className.split(/\s+/).includes(className),
    `.${className}`,
  );
}

function flushAsync() {
  return new Promise((resolve) => setImmediate(resolve));
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}

function activeHostMode(overrides = {}) {
  return {
    active: true,
    paused: false,
    deadlineAt: 1_700_100_000_000,
    startedAt: 1_700_000_000_000,
    budgetMs: 100_000_000,
    ...overrides,
  };
}

function createFakeClock(start = 1_700_000_000_000) {
  const originalNow = Date.now;
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  let now = start;
  let nextId = 1;
  const intervals = new Map();
  const timeouts = new Map();
  globalThis.setInterval = (callback, delay) => {
    const id = nextId++;
    intervals.set(id, { callback, delay });
    return id;
  };
  globalThis.clearInterval = (id) => {
    intervals.delete(id);
  };
  globalThis.setTimeout = (callback, delay = 0) => {
    const id = nextId++;
    timeouts.set(id, { callback, delay, at: now + delay });
    return id;
  };
  globalThis.clearTimeout = (id) => {
    timeouts.delete(id);
  };
  Date.now = () => now;
  return {
    get now() {
      return now;
    },
    intervalCount() {
      return intervals.size;
    },
    intervalDelays() {
      return [...intervals.values()].map((interval) => interval.delay);
    },
    timeoutCount() {
      return timeouts.size;
    },
    timeoutDelays() {
      return [...timeouts.values()].map((timeout) => timeout.delay);
    },
    tick(ms = 1000) {
      now += ms;
      for (const interval of [...intervals.values()]) interval.callback();
      let ran = true;
      while (ran) {
        ran = false;
        for (const [id, timeout] of [...timeouts]) {
          if (timeout.at > now) continue;
          timeouts.delete(id);
          timeout.callback();
          ran = true;
        }
      }
    },
    restore() {
      Date.now = originalNow;
      globalThis.setInterval = originalSetInterval;
      globalThis.clearInterval = originalClearInterval;
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    },
  };
}

function setupComponents({ locale = 'zh', includeLocale = true, fetch: fetchImpl } = {}) {
  const { React, mount } = createTestReact();
  const { client } = loadClient(React);
  const recording = createRecordingSlots();
  const effectHost = createEffectHost();
  const ctx = {
    slots: recording.slots,
    remote: { commands: { execute: async () => ({ ok: true }) } },
    modelDirectories: {
      directoryFor: () => {
        throw new Error('component test should not call directoryFor');
      },
    },
    sessions: {
      list: createMockStore({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }),
    },
    effect: effectHost.effect,
  };
  if (includeLocale) {
    ctx.locale = { getSnapshot: () => ({ active: locale }) };
  }
  if (fetchImpl) ctx.fetch = fetchImpl;
  ctx.get = (name) => (name === 'locale' ? ctx.locale : undefined);
  client.apply(ctx);
  return {
    mount,
    Summary: recording.get('conversation.input.model.options', 'persistent-mode').component,
    Pane: recording.get('conversation.input.model.pane', 'persistent-mode').component,
    InputBadge: recording.get('conversation.input.right', 'persistent-input-badge').component,
    ReminderOverlay: recording.get('shell.overlay', 'persistent-reminder').component,
    recording,
  };
}

function exportedSliderCss() {
  const { React } = createTestReact();
  const { client } = loadClient(React);
  return client.BUDGET_SLIDER_CSS;
}

function exportedInputCss() {
  const { React } = createTestReact();
  const { client } = loadClient(React);
  return client.PERSISTENT_INPUT_CSS;
}

function createFakeComposerCard() {
  const attrs = new Map();
  const calls = [];
  return {
    attrs,
    calls,
    setAttribute(name, value) {
      calls.push(['set', name, String(value)]);
      attrs.set(name, String(value));
    },
    removeAttribute(name) {
      calls.push(['remove', name]);
      attrs.delete(name);
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
  };
}

function setupGuard({
  state = makeDefaultState(),
  mode = { active: false },
  selectImpl,
  executeImpl,
  fetch: fetchImpl,
  sessions: sessionsOverride,
} = {}) {
  const { React } = createTestReact();
  const { client, required } = loadClient(React);
  assert.deepEqual(required, ['react']);
  const recording = createRecordingSlots();
  const effectHost = createEffectHost();
  const selectCalls = [];
  const executeCalls = [];
  const directoryForCalls = [];
  const directoryStore = createMockStore({ ...state });
  const sessionsList = createMockStore(makeSessionListSnapshot(state, mode));
  const sessionBinding = { sessionId: SESSION_ID };

  const updateModelSelection = (current) => {
    const snapshot = sessionsList.getSnapshot();
    const previous = snapshot.projectionsBySession[SESSION_ID]
      ?? { values: {}, state: 'ready', error: null };
    sessionsList.set({
      ...snapshot,
      projectionsBySession: {
        ...snapshot.projectionsBySession,
        [SESSION_ID]: {
          ...previous,
          values: {
            ...(previous.values ?? {}),
            modelSelection: modelSelectionProjection(current),
          },
        },
      },
    });
  };

  const setMode = (nextMode) => {
    const snapshot = sessionsList.getSnapshot();
    const previous = snapshot.projectionsBySession[SESSION_ID]
      ?? { values: {}, state: 'ready', error: null };
    const values = {
      ...(previous.values ?? {}),
      modelSelection: modelSelectionProjection(directoryStore.getSnapshot().current),
    };
    if (nextMode === undefined) delete values.persistentMode;
    else values.persistentMode = nextMode;
    sessionsList.set({
      ...snapshot,
      projectionsBySession: {
        ...snapshot.projectionsBySession,
        [SESSION_ID]: { ...previous, values },
      },
    });
  };

  const setCurrent = (current) => {
    directoryStore.set({ ...directoryStore.getSnapshot(), current });
    updateModelSelection(directoryStore.getSnapshot().current);
  };

  const helpers = { setMode, setCurrent, directoryStore, sessionsList };
  const directory = {
    store: directoryStore,
    select: async (selection) => {
      selectCalls.push(selection);
      if (selectImpl) return await selectImpl(selection, helpers);
      const current = {
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
      };
      setCurrent(current);
      return { ok: true };
    },
  };

  const ctx = {
    slots: recording.slots,
    remote: {
      commands: {
        execute: async (...args) => {
          executeCalls.push(args);
          if (executeImpl) return await executeImpl(...args, helpers);
          return { ok: true, value: { result: { kind: 'success', text: 'ok' } } };
        },
      },
    },
    sessions: {
      list: sessionsList,
      binding(sessionId) {
        return sessionId === SESSION_ID ? sessionBinding : undefined;
      },
    },
    modelDirectories: {
      directoryFor(sessionId) {
        directoryForCalls.push(sessionId);
        return directory;
      },
    },
    effect: effectHost.effect,
  };
  if (fetchImpl) ctx.fetch = fetchImpl;
  if (sessionsOverride) Object.assign(ctx.sessions, sessionsOverride);
  client.apply(ctx);
  const pane = recording.get('conversation.input.model.pane', 'persistent-mode');
  assert.ok(pane, 'persistent-mode pane was not registered');
  const injected = pane.options.inject(SESSION_ID);
  return {
    client,
    ctx,
    recording,
    directory,
    directoryStore,
    sessionsList,
    selectCalls,
    executeCalls,
    directoryForCalls,
    setMode,
    setCurrent,
    dispose: effectHost.dispose,
    setPersistent: injected.setPersistent,
    pausePersistent: injected.pausePersistent,
    resumePersistent: injected.resumePersistent,
    updatePersistentBudget: injected.updatePersistentBudget,
  };
}

test('client.js is a ModuleLoader bundle that only requires react', () => {
  const source = readClientSource();
  assert.match(source, /window\.__ModuleLoader__\.load\s*\(\s*\{/);
  assert.match(source, /id\s*:\s*['"]dsh-persistent-mode['"]/);
  assert.match(source, /factory\s*\(\s*require\s*\)/);
  const required = [...source.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g)]
    .map((match) => match[1]);
  assert.deepEqual(required, ['react']);
  assert.doesNotMatch(source, /^\s*import\s/m);
  assert.doesNotMatch(source, /document\.|window\.(?:setTimeout|setInterval|addEventListener)/);
  assert.match(source, /\bsetTimeout\s*\(/);
  assert.match(source, /\bclearTimeout\s*\(/);
  assert.ok(source.includes('SNAP_DELAY_MS'));
  assert.ok(source.includes('draftRaw'));
  assert.ok(source.includes('snapTimerRef'));
  assert.match(source, /\bsetInterval\s*\(/);
  assert.match(source, /\bclearInterval\s*\(/);
});

test('client.js contains the required slot wiring, controls, state, and commands', () => {
  const source = readClientSource();
  for (const literal of [
    'conversation.input.model.options',
    'conversation.input.model.pane',
    'conversation.input.right',
    'shell.overlay',
    'PersistentInputBadge',
    'PersistentReminderOverlay',
    'PERSISTENT_INPUT_CSS',
    'PERSISTENT_REMINDER_CSS',
    'persistent-mode',
    'persistentMode',
    'useProjection',
    '/persistent on',
    '/persistent off',
    '/persistent pause',
    '/persistent resume',
    '/persistent budget ',
    'updatePersistentBudget',
    'BUDGET_OPTIONS',
    'SNAP_DELAY_MS',
    'draftRaw',
    'snapTimerRef',
    '30m',
    '1h',
    '2h',
    '4h',
    '8h',
    '12h',
    '24h',
    '3d',
    '7d',
    'useEffect',
    'setInterval',
    'clearInterval',
    'onChange',
    'onInput',
    'onPointerDown',
    'onTouchStart',
    'onPointerUp',
    'onTouchEnd',
    'onPointerCancel',
    'onTouchCancel',
    'onKeyDown',
    'onKeyUp',
    'onBlur',
    'setPointerCapture',
    'goal',
    'deadlineAt',
    'paused',
    'modelDirectories',
    'directoryFor',
    'directory.select',
    'reasoningEffort',
    'reportFailure',
    'dismiss',
    'sessions.list.subscribe',
    'directory.store.subscribe',
    'ctx.effect',
    'console.warn',
    'aria-valuetext',
    'data-composer-card',
    'data-dsh-persistent-active',
    'data-dsh-persistent-tier',
    'data-dsh-persistent-paused',
    'dsh-persistent-corner-badge',
    'dsh-persistent-infinity',
    'dsh-persistent-infinity-path',
    'dsh-persistent-reminder-layer',
    'dsh-persistent-reminder',
    'dsh-persistent-reminder-icon',
    'dsh-persistent-reminder-text',
    'dsh-pm-reminder-in',
    'dsh-pm-reminder-out',
    'persistent-reminder',
    'dsh-pm-inf-draw',
    'dsh-pm-inf-color',
    'pathLength',
    'data-model-menu-pane',
    'var(--dsw-alias-',
  ]) {
    assert.ok(source.includes(literal), `missing client.js literal: ${literal}`);
  }
  assert.ok(source.includes('拖动预算滑块开启或调整预算；激活期间守护当前模型最高可用推理档，关闭或完成后恢复此前档位；可随时暂停或继续；可能显著增加 token 用量。'));
  assert.doesNotMatch(source, /固定使用当前模型|锁定(?:当前模型|最高)/);
  assert.doesNotMatch(source, /role\s*:\s*['"]switch['"]|role\s*:\s*['"]radio['"]/);
  assert.match(source, /type\s*:\s*['"]range['"]/);
  assert.match(source, /min\s*:\s*0/);
  assert.match(source, /max\s*:\s*BUDGET_OPTIONS\.length/);
  assert.match(source, /step\s*:\s*['"]0\.01['"]/);
  assert.match(source, /role\s*:\s*['"]menuitem['"]/);
  assert.match(source, /order\s*:\s*20/);
  assert.match(source, /e\.id\s*!==\s*['"]off['"]/);
  assert.match(source, /e\.id\s*===\s*['"]max['"]/);
  assert.match(source, /persistentMode[\s\S]*permissions|permissions[\s\S]*persistentMode/);
});

test('slider CSS exports ten distinct themes, nine unique active animations, and a static Off', () => {
  const { React } = createTestReact();
  const { client } = loadClient(React);
  const css = client.BUDGET_SLIDER_CSS;
  assert.equal(typeof css, 'string');
  assert.ok(css.length > 12000);
  const accents = [];
  const animations = [];
  const runtimes = [];
  for (let level = 0; level <= 9; level += 1) {
    const blockMatch = css.match(new RegExp(`\\.dsh-persistent-slider-shell\\[data-level="${level}"\\]\\s*\\{([^}]*)\\}`));
    assert.ok(blockMatch, `missing theme block for level ${level}`);
    const block = blockMatch[1];
    const anim = block.match(/--pm-anim:\s*([^;]+);/)?.[1].trim();
    const duration = block.match(/--pm-dur:\s*([^;]+);/)?.[1].trim();
    const accent = block.match(/--pm-a:\s*([^;]+);/)?.[1].trim();
    assert.ok(anim, `level ${level} has no animation token`);
    assert.ok(duration, `level ${level} has no duration token`);
    assert.match(accent ?? '', /^#[0-9a-f]{6}$/i);
    accents.push(accent);
    runtimes.push(duration);
    for (const variable of ['--pm-b', '--pm-c', '--pm-deep', '--pm-glow-a', '--pm-glow-b', '--pm-glow-c']) {
      assert.ok(block.includes(variable), `level ${level} missing ${variable}`);
    }
    if (level === 0) {
      assert.equal(anim, 'none');
      assert.equal(duration, '0s');
    } else {
      assert.notEqual(anim, 'none');
      assert.notEqual(duration, '0s');
      animations.push(anim);
      assert.match(css, new RegExp(`animation:\\s*${anim}\\b`), `${anim} is not applied`);
    }
  }
  assert.equal(new Set(accents).size, 10);
  assert.equal(new Set(animations).size, 9);
  assert.equal(new Set(runtimes.slice(1)).size, 9);
  assert.doesNotMatch(css, /data-level="0"\][^{]*\{[^}]*animation\s*:/);

  const keyframes = [...css.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)].map((match) => match[1]);
  assert.ok(keyframes.length >= 10);
  assert.equal(new Set(keyframes).size, keyframes.length);
  for (const name of animations) assert.ok(keyframes.includes(name), `missing keyframes ${name}`);
  assert.ok(keyframes.includes('dsh-pm-stardust'));
  assert.match(css, /animation:\s*dsh-pm-stardust\b/);
});

test('slider CSS is scoped, GPU friendly, and supports focus, reduced motion, and light/dark', () => {
  const css = exportedSliderCss();
  const selectorLines = css.split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.endsWith('{')
      && !line.startsWith('@')
      && !/^\d/.test(line)
      && !/^(?:to|from)\b/.test(line));
  assert.ok(selectorLines.length > 35);
  for (const selector of selectorLines) {
    assert.ok(
      selector.startsWith('.dsh-persistent-pane .dsh-persistent-slider-shell'),
      `unscoped slider CSS selector: ${selector}`,
    );
  }
  assert.match(css, /\.dsh-persistent-budget-slider\s*\{[\s\S]*?background:\s*transparent;[\s\S]*?\}/);
  assert.match(css, /::-webkit-slider-runnable-track\s*\{[\s\S]*?background:\s*transparent;/);
  assert.match(css, /::-webkit-slider-thumb\s*\{[\s\S]*?width:\s*20px;[\s\S]*?height:\s*34px;[\s\S]*?background:\s*transparent;/);
  assert.match(css, /::-moz-range-track\s*\{[\s\S]*?background:\s*transparent;/);
  assert.match(css, /::-moz-range-thumb\s*\{[\s\S]*?background:\s*transparent;/);
  assert.ok(css.includes('transform:'));
  assert.ok(css.includes('opacity:'));
  assert.ok(css.includes(':hover'));
  assert.ok(css.includes(':focus-within'));
  assert.match(css, /outline:\s*2px solid var\(--dsw-alias-brand-primary/);
  assert.ok(css.includes('@media (prefers-color-scheme: light)'));
  assert.ok(css.includes('@media (prefers-color-scheme: dark)'));
  assert.ok(css.includes('@media (prefers-reduced-motion: reduce)'));
  const reducedMotion = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.ok(reducedMotion.includes('animation: none !important;'));
  assert.ok(reducedMotion.includes('transition: none !important;'));
  for (const layer of ['aura', 'rail', 'fill', 'ticks', 'thumb']) {
    assert.ok(css.includes(`.dsh-persistent-slider-${layer}`));
  }
  assert.ok(css.includes('width: calc((100% - 20px) * var(--pos, 0));'));
  assert.ok(css.includes('left: calc(10px + (100% - 20px) * var(--pos, 0));'));
});

test('pane injects the exported stylesheet and marks every decorative slider layer aria-hidden', () => {
  const css = exportedSliderCss();
  const { Pane, mount } = setupComponents();
  const view = mount(Pane);
  const tree = view.render(makePaneProps({ mode: makeInactiveMode() }));
  const style = findClass(tree, 'dsh-persistent-slider-styles');
  assert.equal(style.type, 'style');
  assert.equal(textOf(style), css);
  const shell = findClass(tree, 'dsh-persistent-slider-shell');
  assert.equal(shell.props['data-level'], '0');
  assert.equal(Number(shell.props.style['--pos']), 0);
  assert.equal(shell.props['data-disabled'], 'false');
  for (const layer of ['aura', 'rail', 'fill', 'ticks', 'thumb']) {
    assert.equal(findClass(shell, `dsh-persistent-slider-${layer}`).props['aria-hidden'], true, layer);
  }
  assert.equal(findClass(shell, 'dsh-persistent-budget-ticks').props['aria-hidden'], true);
  const dots = findAll(
    shell,
    (node) => typeof node.props?.className === 'string'
      && node.props.className.split(/\s+/).includes('dsh-persistent-slider-dot'),
  );
  assert.equal(dots.length, 10);
  assert.ok(dots[0].props.className.includes('is-reached'));
  assert.ok(dots[0].props.className.includes('is-current'));
  assert.equal(dots[1].props.className.includes('is-reached'), false);
  const slider = findClass(shell, 'dsh-persistent-budget-slider');
  assert.equal(slider.type, 'input');
  assert.equal(slider.props.type, 'range');
  assert.equal(slider.props.min, 0);
  assert.equal(slider.props.max, 9);
  assert.equal(slider.props.step, '0.01');
  assert.equal(slider.props.value, 0);
  assert.equal(slider.props['aria-label'], '预算滑块');
  assert.equal(slider.props['aria-valuetext'], 'Off');
});

test('persistent input CSS maps nine animated card tiers to the exact slider palettes', () => {
  const css = exportedInputCss();
  const sliderCss = exportedSliderCss();
  assert.equal(typeof css, 'string');
  assert.ok(css.length > 6000);
  const expectedAnimations = [
    'dsh-pm-input-mint-drift',
    'dsh-pm-input-flow',
    'dsh-pm-input-wave',
    'dsh-pm-input-orbit',
    'dsh-pm-input-nebula',
    'dsh-pm-input-shimmer',
    'dsh-pm-input-ember',
    'dsh-pm-input-solar',
    'dsh-pm-input-prism',
  ];
  const allKeyframes = [...css.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)].map((match) => match[1]);
  assert.equal(new Set(allKeyframes).size, allKeyframes.length);
  const keyframes = allKeyframes.filter((name) => name.startsWith('dsh-pm-input-'));
  assert.equal(keyframes.length, 9);
  assert.deepEqual([...keyframes].sort(), [...expectedAnimations].sort());
  assert.deepEqual(allKeyframes.filter((name) => !name.startsWith('dsh-pm-input-')).sort(), ['dsh-pm-inf-color', 'dsh-pm-inf-draw']);
  assert.ok(!css.includes('glow-pulse'));
  assert.ok(!css.includes('stardust'));
  assert.ok(!css.includes('breathe'));
  for (const match of css.matchAll(/@keyframes\s+([\w-]+)\s*\{([\s\S]*?)\n\s*\}/g)) {
    const [, name, body] = match;
    if (!name.startsWith('dsh-pm-input-')) continue;
    assert.doesNotMatch(body, /\bscale\b|\bopacity\b|\bbox-shadow\b|\btransform\b|\bbrightness\b/i, `${name} has forbidden property`);
    const properties = [...body.matchAll(/(?:^|[;{]\s*)(--[a-z-]+|[a-z-]+)\s*:/gi)].map((part) => part[1]);
    assert.ok(properties.length > 0, `${name} has no animated properties`);
    for (const property of properties) {
      assert.ok(
        ['background-position', '--dsh-pm-border-angle', 'filter'].includes(property),
        `${name} animates unexpected property ${property}`,
      );
    }
    if (name === 'dsh-pm-input-solar') {
      assert.deepEqual([...new Set(properties)], ['background-position']);
      assert.ok(!body.includes('filter'));
    }
  }
  assert.ok(css.includes('@property --dsh-pm-border-angle'));
  assert.match(css, /syntax:\s*'<angle>';/);
  assert.match(css, /inherits:\s*false;/);
  assert.match(css, /initial-value:\s*0deg;/);

  const seenAnimations = [];
  const seenDurations = [];
  const expectedDurations = ['5.6s', '3.2s', '4.4s', '6.4s', '8.2s', '2.8s', '4.8s', '4.6s', '5.2s'];
  for (let tier = 1; tier <= 9; tier += 1) {
    const sliderBlock = sliderCss.match(new RegExp(`\\.dsh-persistent-slider-shell\\[data-level="${tier}"\\]\\s*\\{([^}]*)\\}`))?.[1];
    assert.ok(sliderBlock, `missing slider tier ${tier}`);
    const tierRule = css.match(new RegExp(`\\[data-dsh-persistent-tier="${tier}"\\][\\s\\S]*?\\{([^}]*)\\}`));
    assert.ok(tierRule, `missing input tier ${tier}`);
    const block = tierRule[1];
    const value = (text, name) => text.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1].trim();
    assert.equal(value(block, '--dsh-pm-c1'), value(sliderBlock, '--pm-a'), `tier ${tier} c1`);
    assert.equal(value(block, '--dsh-pm-c2'), value(sliderBlock, '--pm-b'), `tier ${tier} c2`);
    assert.equal(value(block, '--dsh-pm-c3'), value(sliderBlock, '--pm-c'), `tier ${tier} c3`);
    assert.equal(value(block, '--dsh-pm-c-deep'), value(sliderBlock, '--pm-deep'), `tier ${tier} deep`);
    assert.ok(css.includes(`.dsh-persistent-corner-badge[data-level="${tier}"]`));
    assert.match(block, /--dsh-pm-border-bg:\s*(?:linear-gradient|conic-gradient)\(/);
    if (tier === 8) {
      assert.ok(!block.includes('repeating-conic-gradient'));
      assert.ok(!block.includes('conic-gradient'));
      assert.ok(block.includes('linear-gradient(115deg, #d97706, #f59e0b 14%, #fde68a 28%, #fffbeb 38%, #facc15 48%, #f59e0b 62%, #d97706 76%, #f59e0b 88%, #d97706)'));
      assert.ok(block.includes('--dsh-pm-border-size: 200% 100%;'));
    }
    const animation = value(block, '--dsh-pm-border-anim');
    const duration = value(block, '--dsh-pm-border-dur');
    assert.equal(animation, expectedAnimations[tier - 1]);
    assert.ok(keyframes.includes(animation));
    assert.match(duration, /^\d+(?:\.\d+)?s$/);
    assert.notEqual(duration, '0s');
    assert.equal(duration, expectedDurations[tier - 1]);
    seenAnimations.push(animation);
    seenDurations.push(duration);
    assert.doesNotMatch(block, /--dsh-pm-(?:glow|orb|glyph|glint)/);
  }
  assert.equal(new Set(seenAnimations).size, 9);
  assert.equal(new Set(seenDurations).size, 9);
  assert.ok(css.includes('background-size: var(--dsh-pm-border-size, 100% 100%);'));
  assert.ok(css.includes('animation: var(--dsh-pm-border-anim, none) var(--dsh-pm-border-dur, 0s)'));
  assert.ok(!css.includes('repeating-conic-gradient'));
  assert.doesNotMatch(css, /--dsh-pm-(?:glow|orb|glyph|glint)/);
});

test('persistent input CSS keeps the ring and transparent SVG badge scoped with paused, reduced-motion, and light/dark support', () => {
  const css = exportedInputCss();
  const selectorLines = css.split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.endsWith('{')
      && !line.startsWith('@')
      && !/^\d/.test(line)
      && !/^(?:to|from)\b/.test(line));
  assert.ok(selectorLines.length > 20);
  for (const selector of selectorLines) {
    assert.ok(
      selector.startsWith('[data-composer-card][data-dsh-persistent-active="true"]')
        || selector.startsWith('.dsh-persistent-corner-badge')
        || selector.startsWith('.dsh-persistent-infinity')
        || selector.startsWith('.dsh-persistent-input-styles'),
      `unscoped input CSS selector: ${selector}`,
    );
    if (selector.includes('[data-composer-card]')) {
      assert.ok(selector.includes('[data-dsh-persistent-active="true"]'), `card selector must be active-only: ${selector}`);
    }
  }
  const before = css.match(/\[data-composer-card\]\[data-dsh-persistent-active="true"\]:not\(\[class\*="cardWorkspaceTrigger"\]\)::before\s*\{([^}]*)\}/)?.[1];
  assert.ok(before, 'missing active card ::before ring');
  for (const declaration of [
    'position: absolute;',
    'inset: -1.5px;',
    'padding: 1.5px;',
    'border-radius: calc(var(--dsw-radius-panel, 16px) + 1.5px);',
    'pointer-events: none;',
    'z-index: 40;',
    'background: var(--dsh-pm-border-bg);',
    'linear-gradient(#000 0 0) content-box',
    'mask-composite: exclude;',
    '-webkit-mask-composite: xor;',
    'opacity: .92;',
  ]) {
    assert.ok(before.includes(declaration), `card ring missing ${declaration}`);
  }
  assert.doesNotMatch(before, /box-shadow|filter\s*:|transform\s*:/);
  assert.doesNotMatch(css, /\[data-composer-card\][^,{\n]*::after/, 'active composer card must have no ::after ghost layer');
  assert.doesNotMatch(css, /--dsh-pm-(?:glow|orb|glyph|glint)/);
  assert.ok(!css.includes('radial-gradient'));

  const badge = css.match(/\.dsh-persistent-corner-badge\s*\{([^}]*)\}/)?.[1];
  assert.ok(badge, 'missing badge base rule');
  for (const declaration of [
    'position: relative;',
    'right: auto;',
    'bottom: auto;',
    'flex: none;',
    'order: -1;',
    'width: 18px;',
    'height: 24px;',
    'pointer-events: none;',
    'z-index: auto;',
    'display: inline-flex;',
    'align-items: center;',
    'justify-content: center;',
    'color: var(--dsh-pm-c2, #38bdf8);',
    'background: transparent;',
    'border: 0;',
    'box-shadow: none;',
    'margin: 0 -6px;',
  ]) {
    assert.ok(badge.includes(declaration), `badge missing ${declaration}`);
  }
  for (const removed of [
    'position: absolute;', 'right: -8px;', 'bottom: -8px;', 'z-index: 70;',
    'border-radius:', 'backdrop-filter', 'linear-gradient', 'radial-gradient',
    '-webkit-background-clip', 'background-clip:', 'drop-shadow', 'saturate(',
  ]) {
    assert.ok(!badge.includes(removed), `badge still contains ${removed}`);
  }
  const narrowBadge = css.match(/@container \(max-width: 560px\)\s*\{\s*\.dsh-persistent-corner-badge\s*\{([^}]*)\}\s*\}/s)?.[1];
  assert.ok(narrowBadge, 'missing narrow composer container spacing rule');
  assert.ok(narrowBadge.includes('margin-left: -3px;'));
  assert.ok(narrowBadge.includes('margin-right: -3px;'));
  assert.ok(!css.includes('.dsh-persistent-corner-badge::before'));
  assert.ok(!css.includes('.dsh-persistent-corner-badge::after'));
  assert.ok(!css.includes('dsh-persistent-corner-badge-glyph'));
  assert.ok(!css.includes('backdrop-filter'));
  assert.ok(!css.includes('background-clip'));
  assert.ok(!css.includes('drop-shadow'));
  assert.doesNotMatch(css, /--dsh-pm-(?:orb|glyph|glint|glow)/);

  const svgRule = css.match(/\.dsh-persistent-infinity\s*\{([^}]*)\}/)?.[1];
  assert.ok(svgRule, 'missing SVG wrapper rule');
  for (const declaration of ['display: block;', 'width: 18px;', 'height: 11px;', 'overflow: visible;']) {
    assert.ok(svgRule.includes(declaration), `SVG rule missing ${declaration}`);
  }
  const pathRule = css.match(/\.dsh-persistent-infinity-path\s*\{([^}]*)\}/)?.[1];
  assert.ok(pathRule, 'missing infinity path rule');
  for (const declaration of [
    'fill: none;',
    'stroke: var(--dsh-pm-c2, #38bdf8);',
    'stroke-width: 2.1;',
    'stroke-linecap: round;',
    'stroke-linejoin: round;',
    'stroke-dasharray: 100;',
    'dsh-pm-inf-draw 1.3s cubic-bezier(.4, 0, .2, 1) both,',
    'dsh-pm-inf-color 4.6s ease-in-out 1.3s infinite alternate;',
  ]) {
    assert.ok(pathRule.includes(declaration), `infinity path missing ${declaration}`);
  }
  const drawBody = css.match(/@keyframes dsh-pm-inf-draw\s*\{([\s\S]*?)\n\s*\}/)?.[1];
  assert.ok(drawBody, 'missing dsh-pm-inf-draw keyframes');
  assert.ok(drawBody.includes('stroke-dashoffset: 100;'));
  assert.ok(drawBody.includes('stroke-dashoffset: 0;'));
  const colorBody = css.match(/@keyframes dsh-pm-inf-color\s*\{([\s\S]*?)\n\s*\}/)?.[1];
  assert.ok(colorBody, 'missing dsh-pm-inf-color keyframes');
  assert.ok(colorBody.includes('stroke: var(--dsh-pm-c2, #38bdf8);'));
  assert.ok(colorBody.includes('stroke: var(--dsh-pm-c1, #94a3b8);'));
  assert.ok(!/stroke-dashoffset|opacity|transform|scale/.test(colorBody));

  assert.match(css, /\.dsh-persistent-corner-badge\[data-paused="true"\]\s*\{[^}]*opacity:\s*\.64;/);
  assert.ok(css.includes('animation-play-state: paused !important;'));
  assert.match(css, /\.dsh-persistent-corner-badge\[data-paused="true"\] \.dsh-persistent-infinity-path\s*\{[^}]*animation-play-state:\s*paused !important;[^}]*stroke-dashoffset:\s*0 !important;/);
  assert.match(css, /\[data-composer-card\]\[data-dsh-persistent-active="true"\]\[data-dsh-persistent-paused="true"\]::before\s*\{[^}]*animation-play-state:\s*paused !important;[^}]*opacity:\s*\.55;/);
  assert.ok(!css.includes('data-dsh-persistent-paused="true"]::after'));
  assert.ok(css.includes('@media (prefers-color-scheme: light)'));
  assert.ok(css.includes('@media (prefers-color-scheme: dark)'));
  const lightBlock = css.slice(css.indexOf('@media (prefers-color-scheme: light)'), css.indexOf('@media (prefers-color-scheme: dark)'));
  const darkBlock = css.slice(css.indexOf('@media (prefers-color-scheme: dark)'), css.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.ok(lightBlock.includes('::before'));
  assert.ok(!lightBlock.includes('::after'));
  assert.ok(!lightBlock.includes('.dsh-persistent-corner-badge'));
  assert.ok(darkBlock.includes('::before'));
  assert.ok(!darkBlock.includes('::after'));
  assert.ok(!darkBlock.includes('.dsh-persistent-corner-badge'));
  assert.ok(css.includes('@media (prefers-reduced-motion: reduce)'));
  const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.ok(reduced.includes('animation: none !important;'));
  assert.ok(reduced.includes('transition: none !important;'));
  assert.ok(reduced.includes('opacity: .92 !important;'));
  assert.ok(reduced.includes('dsh-persistent-infinity-path'));
  assert.ok(reduced.includes('stroke: var(--dsh-pm-c2, #38bdf8) !important;'));
  assert.ok(reduced.includes('stroke-dashoffset: 0 !important;'));
  assert.ok(!/\[data-composer-card\][^,{\n]*::after/.test(reduced));
  assert.ok(!reduced.includes('.dsh-persistent-corner-badge::before'));
  assert.ok(!reduced.includes('.dsh-persistent-corner-badge::after'));
});

test('factory exports services and apply registers model-menu, input-right badge, and pane slots', () => {
  const { React } = createTestReact();
  const { definition, client } = loadClient(React);
  assert.equal(definition.id, 'dsh-persistent-mode');
  assert.deepEqual([...client.inject], ['slots', 'remote', 'remote.commands', 'sessions', 'modelDirectories']);
  assert.equal(typeof client.apply, 'function');

  const recording = createRecordingSlots();
  const effectHost = createEffectHost();
  client.apply({
    slots: recording.slots,
    remote: { commands: { execute: async () => ({ ok: true }) } },
    modelDirectories: { directoryFor: () => { throw new Error('not called'); } },
    sessions: {
      list: createMockStore({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }),
    },
    effect: effectHost.effect,
  });

  assert.deepEqual(recording.injections, [
    'conversation.input.model.options',
    'conversation.input.right',
    'conversation.input.model.pane',
    'shell.overlay',
  ]);
  assert.equal(recording.registrations.length, 4);
  const summary = recording.get('conversation.input.model.options', 'persistent-mode');
  assert.equal(summary.options.name, 'conversation.input.model.options');
  assert.equal(summary.options.id, 'persistent-mode');
  assert.equal(summary.options.order, 20);
  assert.equal(typeof summary.component, 'function');
  const pane = recording.get('conversation.input.model.pane', 'persistent-mode');
  assert.equal(pane.options.name, 'conversation.input.model.pane');
  assert.equal(pane.options.key, 'persistent-mode');
  assert.equal(typeof pane.options.inject, 'function');
  assert.equal(typeof pane.component, 'function');
  const badge = recording.get('conversation.input.right', 'persistent-input-badge');
  assert.ok(badge, 'persistent input badge registration is missing');
  assert.equal(badge.options.name, 'conversation.input.right');
  assert.equal(badge.options.id, 'persistent-input-badge');
  assert.equal(badge.options.order, 20);
  assert.equal(typeof badge.component, 'function');
  assert.equal(typeof client.PERSISTENT_INPUT_CSS, 'string');
  assert.ok(client.PERSISTENT_INPUT_CSS.includes('@keyframes dsh-pm-input-mint-drift'));

  const reminder = recording.get('shell.overlay', 'persistent-reminder');
  assert.ok(reminder, 'persistent reminder overlay is missing');
  assert.deepEqual(reminder.options, {
    name: 'shell.overlay',
    id: 'persistent-reminder',
    order: 90,
  });
  assert.equal(typeof reminder.component, 'function');
  assert.equal(typeof client.PERSISTENT_REMINDER_CSS, 'string');
  assert.equal(client.MODE_REFRESH_MS, 1500);
});

test('summary returns null while the persistentMode projection is undefined', () => {
  const { Summary, mount } = setupComponents();
  const view = mount(Summary);
  const opened = [];
  const projectionKeys = [];
  const props = {
    sessionId: SESSION_ID,
    locked: false,
    useProjection(key) {
      projectionKeys.push(key);
      return undefined;
    },
    openPane(pane) {
      opened.push(pane);
    },
  };
  const tree = view.render(props);
  assert.equal(tree, null);
  assert.ok(projectionKeys.includes('persistentMode'));
  assert.deepEqual(opened, []);
});

test('summary renders the standard Off menuitem and opens the pane', () => {
  const { Summary, mount } = setupComponents();
  const view = mount(Summary);
  const opened = [];
  const projectionKeys = [];
  const props = {
    sessionId: SESSION_ID,
    locked: false,
    useProjection(key) {
      projectionKeys.push(key);
      return { active: false };
    },
    openPane(pane) {
      opened.push(pane);
    },
  };
  const tree = view.render(props);
  const button = findOne(tree, (node) => node.type === 'button', 'summary button');
  assert.equal(button.props.type, 'button');
  assert.equal(button.props.role, 'menuitem');
  assert.equal(button.props['data-model-menu-pane'], 'persistent-mode');
  assert.equal(button.props.disabled, false);
  assert.equal(button.props.style.height, '34px');
  assert.equal(button.props.style.padding, '0 8px');
  assert.equal(button.props.style.gap, '6px');
  assert.equal(button.props.style.fontSize, '13px');
  assert.equal(button.props.style.lineHeight, '20px');
  assert.equal(button.props.style.background, 'transparent');
  assert.equal(button.props.style.borderRadius, 'var(--dsw-radius-md, 8px)');
  assert.ok(projectionKeys.includes('persistentMode'));
  const label = findClass(button, 'dsh-persistent-summary-label');
  const state = findClass(button, 'dsh-persistent-summary-state');
  const chevron = findClass(button, 'dsh-persistent-summary-chevron');
  assert.equal(textOf(label), 'Persistent 模式');
  assert.equal(label.props.style.flex, '1');
  assert.equal(textOf(state), 'Off');
  assert.equal(state.props.style.color, 'var(--dsw-alias-label-tertiary, #9ca3af)');
  assert.equal(textOf(chevron), '›');
  assert.equal(chevron.props['aria-hidden'], true);
  assert.equal(chevron.props.style.fontSize, '12px');
  assert.equal(chevron.props.style.color, 'var(--dsw-alias-label-tertiary, #9ca3af)');
  assert.equal(button.props['aria-label'], 'Persistent 模式 Off');
  assert.equal(textOf(button), 'Persistent 模式Off›');
  assert.doesNotMatch(textOf(button), /∞/);
  assert.equal(findAll(button, (node) => node.props?.className === 'dsh-persistent-status-dot').length, 0);
  button.props.onClick();
  assert.deepEqual(opened, [{ key: 'persistent-mode', title: 'Persistent 模式' }]);
});

test('summary stays hidden for a malformed projection without an active boolean', () => {
  const { Summary, mount } = setupComponents();
  const view = mount(Summary);
  const tree = view.render({
    sessionId: SESSION_ID,
    locked: false,
    useProjection: () => ({}),
    openPane() {
      throw new Error('hidden summary must not open the pane');
    },
  });
  assert.equal(tree, null);
});

test('summary shows On and Paused with tertiary values, chevron, and proper locked state', () => {
  const { Summary, mount } = setupComponents();
  const view = mount(Summary);
  let tree = view.render({
    sessionId: SESSION_ID,
    locked: false,
    useProjection: (key) => {
      assert.equal(key, 'persistentMode');
      return { active: true, paused: false };
    },
    openPane() {},
  });
  let button = findOne(tree, (node) => node.type === 'button', 'summary button');
  assert.equal(textOf(findClass(button, 'dsh-persistent-summary-state')), 'On');
  assert.equal(findClass(button, 'dsh-persistent-summary-state').props.style.color, 'var(--dsw-alias-label-tertiary, #9ca3af)');
  assert.equal(button.props['aria-label'], 'Persistent 模式 On');
  assert.equal(textOf(findClass(button, 'dsh-persistent-summary-chevron')), '›');

  tree = view.render({
    sessionId: SESSION_ID,
    locked: false,
    useProjection: () => ({ active: true, paused: true, deadlineAt: null, startedAt: null, budgetMs: null }),
    openPane() {},
  });
  button = findOne(tree, (node) => node.type === 'button', 'summary button');
  assert.equal(textOf(findClass(button, 'dsh-persistent-summary-state')), 'Paused');
  assert.equal(findClass(button, 'dsh-persistent-summary-state').props.style.color, 'var(--dsw-alias-label-tertiary, #9ca3af)');
  assert.equal(button.props['aria-label'], 'Persistent 模式 Paused');

  tree = view.render({
    sessionId: SESSION_ID,
    locked: true,
    useProjection: () => ({ active: true, paused: false }),
    openPane() {},
  });
  button = findOne(tree, (node) => node.type === 'button', 'summary button');
  assert.equal(button.props.disabled, true);
});

test('summary localizes its standard metatype label and pane title in English', () => {
  const { Summary, mount } = setupComponents({ locale: 'en-US' });
  const view = mount(Summary);
  const opened = [];
  const tree = view.render({
    sessionId: SESSION_ID,
    locked: false,
    useProjection: () => ({ active: false }),
    openPane: (pane) => opened.push(pane),
  });
  const button = findOne(tree, (node) => node.type === 'button', 'summary button');
  assert.equal(textOf(findClass(button, 'dsh-persistent-summary-label')), 'Persistent mode');
  assert.equal(textOf(findClass(button, 'dsh-persistent-summary-state')), 'Off');
  assert.equal(button.props['aria-label'], 'Persistent mode Off');
  button.props.onClick();
  assert.deepEqual(opened, [{ key: 'persistent-mode', title: 'Persistent mode' }]);
});

test('pane renders standard Off row, budget slider, description, and permissions without old controls', () => {
  const { Pane, mount } = setupComponents();
  const view = mount(Pane);
  const props = {
    sessionId: SESSION_ID,
    locked: false,
    dismiss() {},
    reportFailure() {},
    setPersistent: async () => ({ ok: true }),
    updatePersistentBudget: async () => ({ ok: true }),
    pausePersistent: async () => ({ ok: true }),
    resumePersistent: async () => ({ ok: true }),
    useProjection(key) {
      if (key === 'persistentMode') return makeInactiveMode();
      if (key === 'permissions') return { currentValue: 'workspace-write' };
      return undefined;
    },
  };
  const tree = view.render(props);
  const text = textOf(tree);
  assert.ok(!text.includes('∞'));
  assert.equal(textOf(findClass(tree, 'dsh-persistent-title')), 'Persistent 模式');
  assert.equal(textOf(findClass(tree, 'dsh-persistent-status-label')), 'Off');
  assert.equal(findClass(tree, 'dsh-persistent-status-label').props.style.color, 'var(--dsw-alias-label-tertiary, #9ca3af)');
  assert.ok(text.includes('拖动预算滑块开启或调整预算；激活期间守护当前模型最高可用推理档，关闭或完成后恢复此前档位；可随时暂停或继续；可能显著增加 token 用量。'));
  assert.ok(text.includes('当前权限：workspace-write · Persistent 不改变权限与审批设置'));
  assert.equal(findAll(tree, (node) => node.props?.role === 'switch' || node.props?.role === 'radio').length, 0);
  assert.equal(findAll(tree, (node) => node.props?.className === 'dsh-persistent-actions').length, 0);
  assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-label')), '预算');
  assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), 'Off');
  const slider = findClass(tree, 'dsh-persistent-budget-slider');
  assert.equal(slider.type, 'input');
  assert.equal(slider.props.type, 'range');
  assert.equal(slider.props.min, 0);
  assert.equal(slider.props.max, 9);
  assert.equal(slider.props.step, '0.01');
  assert.equal(slider.props.value, 0);
  assert.equal(slider.props.disabled, false);
  assert.equal(slider.props['aria-label'], '预算滑块');
  assert.equal(slider.props['aria-valuetext'], 'Off');
  assert.equal(typeof slider.props.onChange, 'function');
  assert.equal(typeof slider.props.onInput, 'function');
  assert.equal(typeof slider.props.onPointerUp, 'function');
  assert.equal(typeof slider.props.onTouchEnd, 'function');
  assert.equal(typeof slider.props.onKeyUp, 'function');
  assert.equal(typeof slider.props.onBlur, 'function');
  assert.equal(slider.props.style.width, '100%');
  assert.equal(slider.props.style.accentColor, 'var(--dsw-alias-brand-primary, #6366f1)');
  const ticks = findAll(tree, (node) => node.props?.className === 'dsh-persistent-budget-tick');
  assert.deepEqual(ticks.map((tick) => textOf(tick)), ['Off', '30m', '1h', '2h', '4h', '8h', '12h', '24h', '3d', '7d']);
  assert.equal(ticks[0].props.style.fontWeight, 600);
  assert.equal(ticks[0].props.style.color, 'var(--dsw-alias-label-primary, #e5e7eb)');
  assert.equal(ticks[1].props.style.fontWeight, 400);
  assert.equal(ticks[1].props.style.color, 'var(--dsw-alias-label-tertiary, #9ca3af)');
});

test('pane stays unavailable while the persistentMode projection is missing or malformed', () => {
  const { Pane, mount } = setupComponents();
  for (const entry of [
    { label: 'undefined', mode: undefined },
    { label: 'null', mode: null },
    { label: 'missing active', mode: {} },
    { label: 'non-boolean active', mode: { active: 'false' } },
  ]) {
    const view = mount(Pane);
    let requests = 0;
    const tree = view.render({
      sessionId: SESSION_ID,
      locked: false,
      dismiss() {},
      reportFailure() {},
      setPersistent: async () => {
        requests += 1;
        return { ok: true };
      },
      useProjection(key) {
        if (key === 'persistentMode') return entry.mode;
        if (key === 'permissions') return { currentValue: 'read-only' };
        return undefined;
      },
    });
    assert.equal(tree, null, `expected no pane for ${entry.label}`);
    assert.equal(requests, 0);
  }
});

test('pane becomes operable with an Off slider once the projection explicitly arrives', () => {
  const { Pane, mount } = setupComponents();
  const view = mount(Pane);
  let mode;
  const requested = [];
  const props = {
    sessionId: SESSION_ID,
    locked: false,
    dismiss() {},
    reportFailure() {},
    setPersistent: async (...args) => {
      requested.push(args);
      return { ok: true };
    },
    updatePersistentBudget: async () => ({ ok: true }),
    pausePersistent: async () => ({ ok: true }),
    resumePersistent: async () => ({ ok: true }),
    useProjection(key) {
      if (key === 'persistentMode') return mode;
      if (key === 'permissions') return { currentValue: 'read-only' };
      return undefined;
    },
  };
  assert.equal(view.render(props), null);
  mode = makeInactiveMode();
  const tree = view.render(props);
  const slider = findClass(tree, 'dsh-persistent-budget-slider');
  assert.equal(slider.props.value, 0);
  assert.equal(slider.props.disabled, false);
  assert.equal(findAll(tree, (node) => node.props?.role === 'switch').length, 0);
  assert.deepEqual(requested, []);
});

test('pane shows On and disables slider and actions when locked with unknown permissions', () => {
  const { Pane, mount } = setupComponents();
  const view = mount(Pane);
  const tree = view.render({
    sessionId: SESSION_ID,
    locked: true,
    dismiss() {},
    reportFailure() {},
    setPersistent: async () => ({ ok: true }),
    updatePersistentBudget: async () => ({ ok: true }),
    pausePersistent: async () => ({ ok: true }),
    resumePersistent: async () => ({ ok: true }),
    useProjection(key) {
      if (key === 'persistentMode') return makeActiveMode();
      if (key === 'permissions') return undefined;
      return undefined;
    },
  });
  assert.ok(textOf(tree).includes('当前权限：未知 · Persistent 不改变权限与审批设置'));
  const status = findClass(tree, 'dsh-persistent-status-label');
  assert.equal(textOf(status), 'On');
  assert.equal(status.props.style.color, 'var(--dsw-alias-label-tertiary, #9ca3af)');
  assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.disabled, true);
  assert.equal(findClass(tree, 'dsh-persistent-pause').props.disabled, true);
  assert.equal(findAll(tree, (node) => node.props?.role === 'switch').length, 0);
});

test('pane dragging the slider to Off while active calls setPersistent(false) and ignores locked input', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, mount } = setupComponents();
    const view = mount(Pane);
    const requested = [];
    const props = makePaneProps({
      mode: makeActiveMode({ budgetMs: 2 * 60 * 60 * 1000 }),
      setPersistent: async (...args) => {
        requested.push(args);
        return { ok: true };
      },
    });
    let tree = view.render(props);
    let slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 3);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '2h');
    slider.props.onPointerDown({ pointerId: 1, currentTarget: { setPointerCapture() {} } });
    slider.props.onChange({ target: { value: '0' } });
    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 0);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), 'Off');
    slider.props.onPointerUp();
    await flushAsync();
    assert.deepEqual(requested, [[false]]);

    tree = view.render({ ...props, locked: true });
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.disabled, true);
    slider.props.onChange({ target: { value: '2' } });
    const afterLockedChange = view.render({ ...props, locked: true });
    findClass(afterLockedChange, 'dsh-persistent-budget-slider').props.onPointerUp();
    await flushAsync();
    assert.deepEqual(requested, [[false]]);
  } finally {
    clock.restore();
  }
});

test('pane disables the slider while a budget commit is pending and stays open after success', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, mount } = setupComponents();
    const view = mount(Pane);
    const requested = [];
    const dismissed = [];
    const failures = [];
    let resolveRequest;
    const props = makePaneProps({
      mode: makeInactiveMode(),
      setPersistent(enabled, budget) {
        requested.push([enabled, budget]);
        return new Promise((resolve) => {
          resolveRequest = resolve;
        });
      },
      dismiss: () => {
        dismissed.push(true);
      },
      reportFailure: (message) => {
        failures.push(message);
      },
    });
    let tree = view.render(props);
    const firstSlider = findClass(tree, 'dsh-persistent-budget-slider');
    firstSlider.props.onPointerDown({ pointerId: 1, currentTarget: { setPointerCapture() {} } });
    firstSlider.props.onChange({ target: { value: '1' } });
    tree = view.render(props);
    findClass(tree, 'dsh-persistent-budget-slider').props.onPointerUp();
    assert.deepEqual(requested, [[true, '30m']]);
    tree = view.render(props);
    const pendingSlider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(pendingSlider.props.disabled, true);
    pendingSlider.props.onChange({ target: { value: '2' } });
    findClass(view.render(props), 'dsh-persistent-budget-slider').props.onPointerUp();
    assert.deepEqual(requested, [[true, '30m']]);
    assert.ok(textOf(tree).includes('正在更新 Persistent 模式…'));
    resolveRequest({ ok: true });
    await flushAsync();
    assert.deepEqual(dismissed, []);
    assert.deepEqual(failures, []);
    tree = view.render(props);
    assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.disabled, false);
  } finally {
    clock.restore();
  }
});

test('pane failed budget commit restores the draft and keeps the error visible', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, mount } = setupComponents();
    const view = mount(Pane);
    const dismissed = [];
    const failures = [];
    const requested = [];
    const props = makePaneProps({
      mode: makeInactiveMode(),
      setPersistent: async (...args) => {
        requested.push(args);
        return { ok: false, error: '预算格式无效' };
      },
      dismiss: () => {
        dismissed.push(true);
      },
      reportFailure: (message) => {
        failures.push(message);
      },
    });
    let tree = view.render(props);
    const initialSlider = findClass(tree, 'dsh-persistent-budget-slider');
    initialSlider.props.onPointerDown({ pointerId: 1, currentTarget: { setPointerCapture() {} } });
    initialSlider.props.onChange({ target: { value: '1' } });
    tree = view.render(props);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '30m');
    findClass(tree, 'dsh-persistent-budget-slider').props.onPointerUp();
    await flushAsync();
    assert.deepEqual(requested, [[true, '30m']]);
    assert.deepEqual(dismissed, []);
    assert.deepEqual(failures, ['预算格式无效']);
    tree = view.render(props);
    const alert = findOne(tree, (node) => node.props?.role === 'alert', 'visible error alert');
    assert.match(textOf(alert), /预算格式无效/);
    assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.value, 0);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), 'Off');
    assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.disabled, false);
  } finally {
    clock.restore();
  }
});

test('pane budget update rejection restores the current slot and reports a visible error', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, mount } = setupComponents();
    const view = mount(Pane);
    const failures = [];
    const updates = [];
    const offCalls = [];
    const props = makePaneProps({
      mode: makeActiveMode({ budgetMs: 2 * 60 * 60 * 1000 }),
      updatePersistentBudget: async (token) => {
        updates.push(token);
        throw new Error('bridge disconnected');
      },
      setPersistent: async (...args) => {
        offCalls.push(args);
        return { ok: true };
      },
      reportFailure: (message) => {
        failures.push(message);
      },
    });
    let tree = view.render(props);
    assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.value, 3);
    const firstSlider = findClass(tree, 'dsh-persistent-budget-slider');
    firstSlider.props.onPointerDown({ pointerId: 1, currentTarget: { setPointerCapture() {} } });
    firstSlider.props.onChange({ target: { value: '5' } });
    tree = view.render(props);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '8h');
    findClass(tree, 'dsh-persistent-budget-slider').props.onPointerUp();
    await flushAsync();
    assert.deepEqual(updates, ['8h']);
    assert.deepEqual(offCalls, []);
    assert.deepEqual(failures, ['bridge disconnected']);
    tree = view.render(props);
    assert.match(textOf(findOne(tree, (node) => node.props?.role === 'alert', 'visible error alert')), /bridge disconnected/);
    assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.value, 3);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '2h');
  } finally {
    clock.restore();
  }
});

test('enabling selects max over later efforts before executing the default-budget enable command', async () => {
  const harness = setupToggle();
  const result = await harness.setPersistent(true);
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(harness.directoryForCalls, [SESSION_ID]);
  assert.deepEqual(harness.selectCalls, [
    { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'max' },
  ]);
  assert.equal(harness.executeCalls.length, 1);
  assert.deepEqual(harness.executeCalls[0], [SESSION_ID, '/persistent on 24h', []]);
});

test('enabling falls back to the last non-off effort when max is absent', async () => {
  const state = makeDefaultState();
  state.groups[1].models[0].reasoning.efforts = [
    { id: 'high' },
    { id: 'low' },
    { id: 'off' },
  ];
  const harness = setupToggle({ state });
  const result = await harness.setPersistent(true);
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(harness.selectCalls[0], {
    provider: 'deepseek',
    model: 'deepseek-chat',
    reasoningEffort: 'low',
  });
});

test('enabling returns an error when the model directory service is unavailable', async () => {
  const harness = setupToggle({ includeModelDirectories: false });
  const result = await harness.setPersistent(true);
  assert.deepEqual(result, { ok: false, error: 'model selection service is unavailable' });
  assert.equal(harness.selectCalls.length, 0);
  assert.equal(harness.executeCalls.length, 0);
});

test('enabling rejects a directory without a current selection', async () => {
  const state = { current: null, groups: [] };
  const harness = setupToggle({ state });
  const result = await harness.setPersistent(true);
  assert.equal(result.ok, false);
  assert.equal(result.error, '当前会话尚未选择模型');
  assert.equal(harness.selectCalls.length, 0);
  assert.equal(harness.executeCalls.length, 0);
});

test('enabling rejects a current selection missing from the provider catalog', async () => {
  const state = makeDefaultState();
  state.groups[1].models = [];
  const harness = setupToggle({ state });
  const result = await harness.setPersistent(true);
  assert.equal(result.ok, false);
  assert.equal(result.error, '当前模型不在可用模型目录中');
  assert.equal(harness.selectCalls.length, 0);
  assert.equal(harness.executeCalls.length, 0);
});

test('enabling refuses a model with only an off reasoning effort', async () => {
  const state = makeDefaultState();
  state.groups[1].models[0].reasoning.efforts = [{ id: 'off' }];
  const harness = setupToggle({ state });
  const result = await harness.setPersistent(true);
  assert.deepEqual(result, { ok: false, error: '当前模型没有可用的推理档' });
  assert.equal(harness.selectCalls.length, 0);
  assert.equal(harness.executeCalls.length, 0);
});

test('enabling stops when the reasoning selection fails', async () => {
  const harness = setupToggle({
    select: async () => ({ ok: false, error: { code: 'denied', message: 'selection denied' } }),
  });
  const result = await harness.setPersistent(true);
  assert.deepEqual(result, { ok: false, error: 'selection denied' });
  assert.equal(harness.selectCalls.length, 1);
  assert.equal(harness.executeCalls.length, 0);
});

test('enabling rolls the effort back when command admission fails', async () => {
  const harness = setupToggle({
    execute: async () => ({ ok: false, error: { code: 'session/denied', message: 'command admission denied' } }),
  });
  const result = await harness.setPersistent(true);
  assert.deepEqual(result, { ok: false, error: 'command admission denied' });
  assert.deepEqual(harness.selectCalls, [
    { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'max' },
    { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'low' },
  ]);
  assert.equal(harness.executeCalls.length, 1);
});

test('enabling rolls the effort back when the command result is an error', async () => {
  const harness = setupToggle({
    execute: async () => ({ ok: true, value: { result: { kind: 'error', text: 'goal already exists' } } }),
  });
  const result = await harness.setPersistent(true);
  assert.deepEqual(result, { ok: false, error: 'goal already exists' });
  assert.equal(harness.selectCalls.length, 2);
  assert.deepEqual(harness.selectCalls[1], {
    provider: 'deepseek',
    model: 'deepseek-chat',
    reasoningEffort: 'low',
  });
});

test('enabling rolls back without an explicit effort when none was saved', async () => {
  const state = makeDefaultState();
  delete state.current.reasoningEffort;
  const harness = setupToggle({
    state,
    execute: async () => ({ ok: true, value: { result: { kind: 'error', text: 'cannot start' } } }),
  });
  const result = await harness.setPersistent(true);
  assert.deepEqual(result, { ok: false, error: 'cannot start' });
  assert.equal(harness.selectCalls.length, 2);
  assert.deepEqual(harness.selectCalls[1], {
    provider: 'deepseek',
    model: 'deepseek-chat',
  });
});

test('enabling rolls back when executing the command throws', async () => {
  const harness = setupToggle({
    execute: async () => {
      throw new Error('transport exploded');
    },
  });
  const result = await harness.setPersistent(true);
  assert.deepEqual(result, { ok: false, error: 'transport exploded' });
  assert.equal(harness.selectCalls.length, 2);
  assert.deepEqual(harness.selectCalls[1], {
    provider: 'deepseek',
    model: 'deepseek-chat',
    reasoningEffort: 'low',
  });
});

test('enabling catches directory exceptions and returns their message', async () => {
  const harness = setupToggle({
    modelDirectories: {
      directoryFor() {
        throw new Error('session has no binding');
      },
    },
  });
  const result = await harness.setPersistent(true);
  assert.deepEqual(result, { ok: false, error: 'session has no binding' });
  assert.equal(harness.executeCalls.length, 0);
});

test('enabling does not execute the command for an unknown or malformed command', async () => {
  const harness = setupToggle({
    execute: async () => ({ ok: true, value: undefined }),
  });
  const result = await harness.setPersistent(true);
  assert.equal(result.ok, false);
  assert.match(result.error, /unknown|malformed/i);
  assert.equal(harness.selectCalls.length, 2);
});

test('disabling directly executes /persistent off without touching the model directory', async () => {
  const harness = setupToggle({ includeModelDirectories: false });
  const result = await harness.setPersistent(false);
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(harness.directoryForCalls, []);
  assert.equal(harness.selectCalls.length, 0);
  assert.equal(harness.executeCalls.length, 1);
  assert.deepEqual(harness.executeCalls[0], [SESSION_ID, '/persistent off', []]);
});

test('disabling surfaces a command error result', async () => {
  const harness = setupToggle({
    execute: async () => ({ ok: true, value: { result: { kind: 'error', text: 'nothing to stop' } } }),
  });
  const result = await harness.setPersistent(false);
  assert.deepEqual(result, { ok: false, error: 'nothing to stop' });
  assert.deepEqual(harness.executeCalls[0], [SESSION_ID, '/persistent off', []]);
});

test('disabling surfaces command admission failures', async () => {
  const harness = setupToggle({
    execute: async () => ({ ok: false, error: { code: 'offline', message: 'host is offline' } }),
  });
  const result = await harness.setPersistent(false);
  assert.deepEqual(result, { ok: false, error: 'host is offline' });
});

function makeStateWithAlternateModel() {
  const state = makeDefaultState();
  state.groups[1].models.push({
    id: 'deepseek-reasoner',
    name: 'DeepSeek Reasoner',
    reasoning: {
      efforts: [{ id: 'off' }, { id: 'medium' }, { id: 'high' }],
    },
  });
  return state;
}

test('guard ignores unavailable projections then enforces max when active', async () => {
  const harness = setupGuard({ mode: undefined });
  await flushAsync();
  assert.equal(harness.selectCalls.length, 0);
  assert.ok(harness.directoryForCalls.includes(SESSION_ID));

  harness.setMode({});
  await flushAsync();
  assert.equal(harness.selectCalls.length, 0);

  harness.setMode({ active: true });
  await flushAsync();
  assert.deepEqual(harness.selectCalls, [
    { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'max' },
  ]);
  assert.equal(harness.directoryStore.getSnapshot().current.reasoningEffort, 'max');
});

test('guard corrects a manual downshift while preserving the first baseline', async () => {
  const harness = setupGuard({ mode: { active: true } });
  await flushAsync();
  assert.equal(harness.selectCalls.length, 1);
  assert.equal(harness.directoryStore.getSnapshot().current.reasoningEffort, 'max');

  harness.setCurrent({
    provider: 'deepseek',
    model: 'deepseek-chat',
    reasoningEffort: 'high',
  });
  await flushAsync();
  assert.equal(harness.selectCalls.length, 2);
  assert.deepEqual(harness.selectCalls[1], {
    provider: 'deepseek',
    model: 'deepseek-chat',
    reasoningEffort: 'max',
  });
  assert.equal(harness.directoryStore.getSnapshot().current.reasoningEffort, 'max');

  harness.setMode({ active: false });
  await flushAsync();
  assert.equal(harness.selectCalls.length, 3);
  assert.deepEqual(harness.selectCalls[2], {
    provider: 'deepseek',
    model: 'deepseek-chat',
    reasoningEffort: 'low',
  });
  assert.equal(harness.directoryStore.getSnapshot().current.reasoningEffort, 'low');
});

test('guard restores an explicit High baseline when persistentMode turns inactive', async () => {
  const state = makeDefaultState();
  state.current.reasoningEffort = 'high';
  const harness = setupGuard({ state, mode: { active: true } });
  await flushAsync();
  assert.deepEqual(harness.selectCalls, [
    { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'max' },
  ]);

  harness.setMode({ active: false });
  await flushAsync();
  assert.deepEqual(harness.selectCalls, [
    { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'max' },
    { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high' },
  ]);
  assert.equal(harness.directoryStore.getSnapshot().current.reasoningEffort, 'high');

  harness.setMode({ active: false });
  await flushAsync();
  assert.equal(harness.selectCalls.length, 2);
});

test('guard enforces the highest effort of a newly selected model while active', async () => {
  const harness = setupGuard({ state: makeStateWithAlternateModel(), mode: { active: true } });
  await flushAsync();
  assert.deepEqual(harness.selectCalls, [
    { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'max' },
  ]);

  harness.setCurrent({
    provider: 'deepseek',
    model: 'deepseek-reasoner',
    reasoningEffort: 'medium',
  });
  await flushAsync();
  assert.deepEqual(harness.selectCalls[1], {
    provider: 'deepseek',
    model: 'deepseek-reasoner',
    reasoningEffort: 'high',
  });
  assert.equal(harness.directoryStore.getSnapshot().current.model, 'deepseek-reasoner');
  assert.equal(harness.directoryStore.getSnapshot().current.reasoningEffort, 'high');
});

test('guard discards a baseline without restoring it on a different model', async () => {
  const harness = setupGuard({ state: makeStateWithAlternateModel(), mode: { active: true } });
  await flushAsync();
  assert.equal(harness.selectCalls.length, 1);

  harness.setCurrent({
    provider: 'deepseek',
    model: 'deepseek-reasoner',
    reasoningEffort: 'high',
  });
  await flushAsync();
  assert.equal(harness.selectCalls.length, 1);

  harness.setMode({ active: false });
  await flushAsync();
  assert.equal(harness.selectCalls.length, 1);

  harness.setCurrent({
    provider: 'deepseek',
    model: 'deepseek-chat',
    reasoningEffort: 'low',
  });
  await flushAsync();
  assert.equal(harness.selectCalls.length, 1);
});

test('guard does not select on an inactive session without a baseline', async () => {
  const harness = setupGuard({ mode: { active: false } });
  await flushAsync();
  harness.setCurrent({
    provider: 'deepseek',
    model: 'deepseek-chat',
    reasoningEffort: 'high',
  });
  harness.setMode({ active: false });
  await flushAsync();
  assert.equal(harness.selectCalls.length, 0);
});

test('guard restores a missing baseline effort by omitting reasoningEffort', async () => {
  const state = makeDefaultState();
  delete state.current.reasoningEffort;
  const harness = setupGuard({ state, mode: { active: true } });
  await flushAsync();
  assert.equal(harness.selectCalls[0].reasoningEffort, 'max');

  harness.setMode({ active: false });
  await flushAsync();
  assert.equal(harness.selectCalls.length, 2);
  assert.deepEqual(harness.selectCalls[1], {
    provider: 'deepseek',
    model: 'deepseek-chat',
  });
  assert.equal(Object.hasOwn(harness.selectCalls[1], 'reasoningEffort'), false);
});

test('UI enable records baseline before max and guard does not overwrite it', async () => {
  const harness = setupGuard({
    mode: { active: false },
    executeImpl: async (_sessionId, _line, _attachments, helpers) => {
      helpers.setMode({ active: true });
      return { ok: true, value: { result: { kind: 'success', text: 'ok' } } };
    },
  });
  await flushAsync();
  assert.equal(harness.selectCalls.length, 0);

  const result = await harness.setPersistent(true);
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(harness.selectCalls, [
    { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'max' },
  ]);
  assert.equal(harness.directoryStore.getSnapshot().current.reasoningEffort, 'max');

  harness.setMode({ active: true });
  await flushAsync();
  assert.equal(harness.selectCalls.length, 1);

  harness.setMode({ active: false });
  await flushAsync();
  assert.deepEqual(harness.selectCalls, [
    { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'max' },
    { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'low' },
  ]);
  assert.equal(harness.directoryStore.getSnapshot().current.reasoningEffort, 'low');
});

test('UI enable rolls back and clears the baseline when the command fails', async () => {
  const harness = setupGuard({
    mode: { active: false },
    executeImpl: async () => ({ ok: true, value: { result: { kind: 'error', text: 'command denied' } } }),
  });
  await flushAsync();
  const result = await harness.setPersistent(true);
  assert.deepEqual(result, { ok: false, error: 'command denied' });
  assert.deepEqual(harness.selectCalls, [
    { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'max' },
    { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'low' },
  ]);

  harness.setCurrent({
    provider: 'deepseek',
    model: 'deepseek-chat',
    reasoningEffort: 'high',
  });
  harness.setMode({ active: false });
  await flushAsync();
  assert.equal(harness.selectCalls.length, 2);
});

test('UI enable clears the baseline when selecting the highest effort fails', async () => {
  const harness = setupGuard({
    mode: { active: false },
    selectImpl: async () => ({ ok: false, error: { code: 'denied', message: 'selection denied' } }),
  });
  await flushAsync();
  const result = await harness.setPersistent(true);
  assert.deepEqual(result, { ok: false, error: 'selection denied' });
  assert.equal(harness.selectCalls.length, 1);

  harness.setCurrent({
    provider: 'deepseek',
    model: 'deepseek-chat',
    reasoningEffort: 'high',
  });
  harness.setMode({ active: false });
  await flushAsync();
  assert.equal(harness.selectCalls.length, 1);
});

test('guard reruns dirty in-flight notifications and converges to max', async () => {
  let resolveFirst;
  const firstSelect = new Promise((resolve) => {
    resolveFirst = resolve;
  });
  let attempts = 0;
  const harness = setupGuard({
    mode: { active: false },
    selectImpl: async (selection, helpers) => {
      attempts += 1;
      if (attempts === 1) {
        await firstSelect;
        return { ok: true };
      }
      helpers.setCurrent({
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
      });
      return { ok: true };
    },
  });
  await flushAsync();

  harness.setMode({ active: true });
  assert.equal(harness.selectCalls.length, 1);
  harness.setMode({ active: true });
  harness.setCurrent({
    provider: 'deepseek',
    model: 'deepseek-chat',
    reasoningEffort: 'high',
  });
  harness.sessionsList.set(harness.sessionsList.getSnapshot());
  assert.equal(harness.selectCalls.length, 1);

  resolveFirst({ ok: true });
  await flushAsync();
  assert.equal(harness.selectCalls.length, 2);
  assert.deepEqual(harness.selectCalls[1], {
    provider: 'deepseek',
    model: 'deepseek-chat',
    reasoningEffort: 'max',
  });
  assert.equal(harness.directoryStore.getSnapshot().current.reasoningEffort, 'max');
});

test('guard contains selection rejections and warns without crashing', async () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => {
    warnings.push(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(' '));
  };
  try {
    const harness = setupGuard({
      mode: { active: false },
      selectImpl: async () => {
        throw new Error('select rejected');
      },
    });
    await flushAsync();
    harness.setMode({ active: true });
    await flushAsync();
    assert.equal(harness.selectCalls.length, 1);
    assert.equal(harness.directoryStore.getSnapshot().current.reasoningEffort, 'low');
    assert.ok(warnings.some((warning) => warning.includes('select rejected')));
  } finally {
    console.warn = originalWarn;
  }
});

test('guard removes its sessions and directory subscriptions when disposed', async () => {
  const harness = setupGuard({ mode: { active: false } });
  await flushAsync();
  assert.equal(harness.sessionsList.listenerCount(), 1);
  assert.equal(harness.directoryStore.listenerCount(), 1);

  harness.dispose();
  assert.equal(harness.sessionsList.listenerCount(), 0);
  assert.equal(harness.directoryStore.listenerCount(), 0);

  harness.setMode({ active: true });
  harness.setCurrent({
    provider: 'deepseek',
    model: 'deepseek-chat',
    reasoningEffort: 'high',
  });
  await flushAsync();
  assert.equal(harness.selectCalls.length, 0);
});

test('guard replaces a stale directory subscription after session rebind', async () => {
  const state = makeDefaultState();
  state.current.reasoningEffort = 'high';
  const harness = setupGuard({ state, mode: { active: true } });
  await flushAsync();
  assert.equal(harness.directoryStore.listenerCount(), 1);
  assert.equal(harness.selectCalls.length, 1);

  const nextState = makeDefaultState();
  nextState.current.reasoningEffort = 'high';
  const nextStore = createMockStore(nextState);
  const nextSelectCalls = [];
  const nextDirectory = {
    store: nextStore,
    select: async (selection) => {
      nextSelectCalls.push(selection);
      nextStore.set({
        ...nextStore.getSnapshot(),
        current: {
          provider: selection.provider,
          model: selection.model,
          ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
        },
      });
      return { ok: true };
    },
  };
  let directoryForUses = 0;
  harness.ctx.modelDirectories.directoryFor = (sessionId) => {
    assert.equal(sessionId, SESSION_ID);
    directoryForUses += 1;
    return nextDirectory;
  };

  harness.setMode({ active: true });
  await flushAsync();
  assert.ok(directoryForUses >= 1);
  assert.equal(harness.directoryStore.listenerCount(), 0);
  assert.equal(nextStore.listenerCount(), 1);
  assert.deepEqual(nextSelectCalls, [
    { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'max' },
  ]);
  assert.equal(nextStore.getSnapshot().current.reasoningEffort, 'max');
  assert.equal(harness.selectCalls.length, 1);

  nextStore.set({
    ...nextStore.getSnapshot(),
    current: { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high' },
  });
  await flushAsync();
  assert.equal(nextSelectCalls.length, 2);
  assert.equal(nextSelectCalls[1].reasoningEffort, 'max');
  assert.equal(nextStore.getSnapshot().current.reasoningEffort, 'max');

  harness.setMode({ active: false });
  await flushAsync();
  assert.equal(nextSelectCalls.length, 3);
  assert.deepEqual(nextSelectCalls[2], {
    provider: 'deepseek',
    model: 'deepseek-chat',
    reasoningEffort: 'high',
  });
  assert.equal(nextStore.getSnapshot().current.reasoningEffort, 'high');
});

test('guard drops a stale directory subscription when directoryFor throws', async () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => {
    warnings.push(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(' '));
  };
  try {
    const harness = setupGuard({ mode: { active: false } });
    await flushAsync();
    assert.equal(harness.directoryStore.listenerCount(), 1);

    harness.ctx.modelDirectories.directoryFor = () => {
      throw new Error('session is not bound');
    };
    harness.sessionsList.set({ ...harness.sessionsList.getSnapshot() });
    await flushAsync();
    assert.equal(harness.directoryStore.listenerCount(), 0);

    harness.setMode({ active: true });
    await flushAsync();
    assert.equal(harness.selectCalls.length, 0);
    assert.ok(warnings.some((warning) => warning.includes('session is not bound')));
  } finally {
    console.warn = originalWarn;
  }
});

test('guard removes a cached directory subscription when the session binding disappears', async () => {
  const harness = setupGuard({ mode: { active: false } });
  await flushAsync();
  assert.equal(harness.directoryStore.listenerCount(), 1);

  harness.ctx.sessions.binding = () => undefined;
  harness.sessionsList.set({ ...harness.sessionsList.getSnapshot() });
  await flushAsync();
  assert.equal(harness.directoryStore.listenerCount(), 0);

  harness.setMode({ active: true });
  await flushAsync();
  assert.equal(harness.selectCalls.length, 0);
});

test('guard keeps the baseline after a failed restore and retries on the next notification', async () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => {
    warnings.push(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(' '));
  };
  try {
    const state = makeDefaultState();
    state.current.reasoningEffort = 'high';
    let restoreAttempts = 0;
    const harness = setupGuard({
      state,
      mode: { active: true },
      selectImpl: async (selection, helpers) => {
        if (selection.reasoningEffort === 'max') {
          helpers.setCurrent({ provider: selection.provider, model: selection.model, reasoningEffort: 'max' });
          return { ok: true };
        }
        restoreAttempts += 1;
        if (restoreAttempts === 1) {
          return { ok: false, error: { code: 'busy', message: 'restore busy' } };
        }
        helpers.setCurrent({ provider: selection.provider, model: selection.model, reasoningEffort: 'high' });
        return { ok: true };
      },
    });
    await flushAsync();
    assert.equal(harness.selectCalls.length, 1);

    harness.setMode({ active: false });
    await flushAsync();
    assert.equal(harness.selectCalls.length, 2);
    assert.equal(harness.selectCalls[1].reasoningEffort, 'high');
    assert.equal(harness.directoryStore.getSnapshot().current.reasoningEffort, 'max');
    assert.ok(warnings.some((warning) => warning.includes('restore busy')));

    harness.setMode({ active: false });
    await flushAsync();
    assert.equal(harness.selectCalls.length, 3);
    assert.equal(harness.selectCalls[2].reasoningEffort, 'high');
    assert.equal(harness.directoryStore.getSnapshot().current.reasoningEffort, 'high');

    harness.setMode({ active: false });
    await flushAsync();
    assert.equal(harness.selectCalls.length, 3);
  } finally {
    console.warn = originalWarn;
  }
});

test('guard keeps the baseline when restore throws and succeeds on a later notification', async () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => {
    warnings.push(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(' '));
  };
  try {
    const state = makeDefaultState();
    state.current.reasoningEffort = 'high';
    let restoreAttempts = 0;
    const harness = setupGuard({
      state,
      mode: { active: true },
      selectImpl: async (selection, helpers) => {
        if (selection.reasoningEffort === 'max') {
          helpers.setCurrent({ provider: selection.provider, model: selection.model, reasoningEffort: 'max' });
          return { ok: true };
        }
        restoreAttempts += 1;
        if (restoreAttempts === 1) throw new Error('restore exploded');
        helpers.setCurrent({ provider: selection.provider, model: selection.model, reasoningEffort: 'high' });
        return { ok: true };
      },
    });
    await flushAsync();
    assert.equal(harness.selectCalls.length, 1);

    harness.setMode({ active: false });
    await flushAsync();
    assert.equal(harness.selectCalls.length, 2);
    assert.equal(harness.directoryStore.getSnapshot().current.reasoningEffort, 'max');
    assert.ok(warnings.some((warning) => warning.includes('restore exploded')));

    harness.setMode({ active: false });
    await flushAsync();
    assert.equal(harness.selectCalls.length, 3);
    assert.equal(harness.directoryStore.getSnapshot().current.reasoningEffort, 'high');

    harness.setMode({ active: false });
    await flushAsync();
    assert.equal(harness.selectCalls.length, 3);
  } finally {
    console.warn = originalWarn;
  }
});

test('guard keeps the baseline after failed enforcement and retries on the next notification', async () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => {
    warnings.push(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(' '));
  };
  try {
    const state = makeDefaultState();
    state.current.reasoningEffort = 'high';
    let enforceAttempts = 0;
    const harness = setupGuard({
      state,
      mode: { active: true },
      selectImpl: async (selection, helpers) => {
        enforceAttempts += 1;
        if (enforceAttempts === 1) {
          return { ok: false, error: { code: 'busy', message: 'enforce busy' } };
        }
        helpers.setCurrent({
          provider: selection.provider,
          model: selection.model,
          reasoningEffort: selection.reasoningEffort,
        });
        return { ok: true };
      },
    });
    await flushAsync();
    assert.equal(harness.selectCalls.length, 1);
    assert.equal(harness.directoryStore.getSnapshot().current.reasoningEffort, 'high');
    assert.ok(warnings.some((warning) => warning.includes('enforce busy')));

    harness.setMode({ active: true });
    await flushAsync();
    assert.equal(harness.selectCalls.length, 2);
    assert.equal(harness.selectCalls[1].reasoningEffort, 'max');
    assert.equal(harness.directoryStore.getSnapshot().current.reasoningEffort, 'max');

    harness.setMode({ active: false });
    await flushAsync();
    assert.equal(harness.selectCalls.length, 3);
    assert.equal(harness.selectCalls[2].reasoningEffort, 'high');
    assert.equal(harness.directoryStore.getSnapshot().current.reasoningEffort, 'high');
  } finally {
    console.warn = originalWarn;
  }
});

function makeInactiveMode() {
  return { active: false, paused: false, deadlineAt: null, startedAt: null, budgetMs: null };
}

function makeActiveMode(overrides = {}) {
  return {
    active: true,
    paused: false,
    deadlineAt: null,
    startedAt: null,
    budgetMs: 24 * 60 * 60 * 1000,
    ...overrides,
  };
}

function makePaneProps({
  mode,
  permissions = { currentValue: 'read-only' },
  goal,
  locked = false,
  dismiss = () => {},
  reportFailure = () => {},
  setPersistent = async () => ({ ok: true }),
  pausePersistent = async () => ({ ok: true }),
  resumePersistent = async () => ({ ok: true }),
  updatePersistentBudget = async () => ({ ok: true }),
} = {}) {
  return {
    sessionId: SESSION_ID,
    locked,
    dismiss,
    reportFailure,
    setPersistent,
    pausePersistent,
    resumePersistent,
    updatePersistentBudget,
    useProjection(key) {
      if (key === 'persistentMode') return mode;
      if (key === 'permissions') return permissions;
      if (key === 'goal') return goal;
      return undefined;
    },
  };
}

test('injected setPersistent sends the selected duration for every budget option', async () => {
  for (const budget of ['30m', '1h', '2h', '4h', '8h', '12h', '24h', '3d', '7d']) {
    const harness = setupToggle();
    const result = await harness.setPersistent(true, budget);
    assert.deepEqual(result, { ok: true });
    assert.equal(harness.selectCalls.length, 1);
    assert.equal(harness.executeCalls.length, 1);
    assert.deepEqual(harness.executeCalls[0], [SESSION_ID, `/persistent on ${budget}`, []]);
  }
});

test('injected updatePersistentBudget sends /persistent budget with the selected token', async () => {
  for (const budget of ['30m', '1h', '2h', '4h', '8h', '12h', '24h', '3d', '7d']) {
    const harness = setupToggle();
    const result = await harness.updatePersistentBudget(budget);
    assert.deepEqual(result, { ok: true });
    assert.equal(harness.selectCalls.length, 0);
    assert.equal(harness.executeCalls.length, 1);
    assert.deepEqual(harness.executeCalls[0], [SESSION_ID, `/persistent budget ${budget}`, []]);
  }
});

test('injected pause and resume actions execute their slash commands', async () => {
  const harness = setupToggle();
  const paused = await harness.pausePersistent();
  assert.deepEqual(paused, { ok: true });
  const resumed = await harness.resumePersistent();
  assert.deepEqual(resumed, { ok: true });
  assert.equal(harness.selectCalls.length, 0);
  assert.deepEqual(harness.executeCalls, [
    [SESSION_ID, '/persistent pause', []],
    [SESSION_ID, '/persistent resume', []],
  ]);
});

test('pause and resume actions surface command errors and exceptions', async () => {
  let harness = setupToggle({
    execute: async () => ({ ok: true, value: { result: { kind: 'error', text: 'pause rejected' } } }),
  });
  assert.deepEqual(await harness.pausePersistent(), { ok: false, error: 'pause rejected' });

  harness = setupToggle({
    execute: async () => ({ ok: false, error: { code: 'offline', message: 'host is offline' } }),
  });
  assert.deepEqual(await harness.resumePersistent(), { ok: false, error: 'host is offline' });

  harness = setupToggle({
    execute: async () => {
      throw new Error('transport down');
    },
  });
  assert.deepEqual(await harness.pausePersistent(), { ok: false, error: 'transport down' });
});

test('guard keeps the highest effort enforced while persistentMode is paused', async () => {
  const harness = setupGuard({
    mode: {
      active: true,
      paused: true,
      deadlineAt: null,
      startedAt: null,
      budgetMs: null,
    },
  });
  await flushAsync();
  assert.deepEqual(harness.selectCalls, [
    { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'max' },
  ]);
  harness.setCurrent({
    provider: 'deepseek',
    model: 'deepseek-chat',
    reasoningEffort: 'high',
  });
  await flushAsync();
  assert.equal(harness.selectCalls.length, 2);
  assert.equal(harness.selectCalls[1].reasoningEffort, 'max');
  assert.equal(harness.directoryStore.getSnapshot().current.reasoningEffort, 'max');
});

test('pane shows Off without countdown, rounds, or actions when inactive', () => {
  const { Pane, mount } = setupComponents();
  const view = mount(Pane);
  const tree = view.render(makePaneProps({
    mode: makeInactiveMode(),
    goal: null,
  }));
  const text = textOf(tree);
  assert.equal(textOf(findClass(tree, 'dsh-persistent-status-label')), 'Off');
  assert.equal(findClass(tree, 'dsh-persistent-status-label').props.style.color, 'var(--dsw-alias-label-tertiary, #9ca3af)');
  assert.equal(text.includes('剩余时间'), false);
  assert.equal(text.includes('轮次'), false);
  assert.equal(findAll(tree, (node) => node.props?.className === 'dsh-persistent-status').length, 0);
  assert.equal(findAll(tree, (node) => node.props?.className === 'dsh-persistent-actions').length, 0);
});

test('pane shows a running countdown, pauses, resumes, and cleans up its interval', () => {
  const clock = createFakeClock();
  try {
    const { Pane, mount } = setupComponents();
    const view = mount(Pane);
    const deadlineAt = clock.now + ((2 * 60 * 60) + (3 * 60) + 4) * 1000;
    const runningMode = {
      active: true,
      paused: false,
      deadlineAt,
      startedAt: clock.now - 1000,
      budgetMs: deadlineAt - (clock.now - 1000),
    };
    const runningProps = makePaneProps({ mode: runningMode, goal: null });

    let tree = view.render(runningProps);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-status-label')), 'On');
    assert.ok(textOf(tree).includes('剩余时间 02:03:04'));
    assert.equal(clock.intervalCount(), 1);
    assert.deepEqual(clock.intervalDelays(), [1000]);

    clock.tick(1000);
    tree = view.render(runningProps);
    assert.ok(textOf(tree).includes('剩余时间 02:03:03'));

    const pausedProps = makePaneProps({ mode: { ...runningMode, paused: true }, goal: null });
    tree = view.render(pausedProps);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-status-label')), 'Paused');
    assert.equal(textOf(tree).includes('剩余时间'), false);
    assert.equal(clock.intervalCount(), 0);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-resume')), '继续');

    tree = view.render(runningProps);
    assert.ok(textOf(tree).includes('剩余时间 02:03:03'));
    assert.equal(clock.intervalCount(), 1);

    view.unmount();
    assert.equal(clock.intervalCount(), 0);
  } finally {
    clock.restore();
  }
});

test('pane shows running status without a countdown when deadlineAt is missing', () => {
  const clock = createFakeClock();
  try {
    const { Pane, mount } = setupComponents();
    const view = mount(Pane);
    const tree = view.render(makePaneProps({
      mode: { active: true, paused: false, deadlineAt: null, startedAt: null, budgetMs: null },
      goal: null,
    }));
    assert.equal(textOf(findClass(tree, 'dsh-persistent-status-label')), 'On');
    assert.equal(textOf(tree).includes('剩余时间'), false);
    assert.equal(clock.intervalCount(), 0);
    view.unmount();
    assert.equal(clock.intervalCount(), 0);
  } finally {
    clock.restore();
  }
});

test('pane shows rounds from the real goal projection shape and omits unavailable rounds', () => {
  const { Pane, mount } = setupComponents();
  const view = mount(Pane);
  const mode = makeActiveMode();

  let tree = view.render(makePaneProps({
    mode,
    goal: {
      goal: {
        id: 'goal-1',
        revision: 2,
        objective: 'Finish the task',
        phase: 'active',
        maxGoalRounds: 12,
      },
      roundsStarted: 4,
      createdAt: 10,
      updatedAt: 20,
    },
  }));
  assert.equal(textOf(findClass(tree, 'dsh-persistent-rounds')), '轮次 4/12');

  tree = view.render(makePaneProps({
    mode,
    goal: { goal: { roundsStarted: 2, maxGoalRounds: 8 } },
  }));
  assert.equal(textOf(findClass(tree, 'dsh-persistent-rounds')), '轮次 2/8');

  tree = view.render(makePaneProps({ mode, goal: null }));
  assert.equal(findAll(tree, (node) => node.props?.className === 'dsh-persistent-rounds').length, 0);

  tree = view.render(makePaneProps({
    mode: makeInactiveMode(),
    goal: {
      goal: { id: 'goal-1', revision: 2, objective: 'Done', phase: 'complete', maxGoalRounds: 12 },
      roundsStarted: 4,
      createdAt: 10,
      updatedAt: 20,
    },
  }));
  assert.equal(findAll(tree, (node) => node.props?.className === 'dsh-persistent-rounds').length, 0);
});

test('fine-grained pointer drag previews raw values, visually snaps only after 180ms, and commits final raw on release', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, mount } = setupComponents();
    const view = mount(Pane);
    const calls = [];
    const dismissed = [];
    const props = makePaneProps({
      mode: makeInactiveMode(),
      setPersistent: async (...args) => {
        calls.push(args);
        return { ok: true };
      },
      dismiss: () => {
        dismissed.push(true);
      },
    });
    let tree = view.render(props);
    const initialSlider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(initialSlider.props.value, 0);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), 'Off');
    let capturedPointer;
    initialSlider.props.onPointerDown({
      pointerId: 7,
      currentTarget: {
        setPointerCapture(id) {
          capturedPointer = id;
        },
      },
    });
    assert.equal(capturedPointer, 7);
    initialSlider.props.onChange({ target: { value: '1.4' } });
    assert.equal(calls.length, 0);
    assert.equal(clock.timeoutCount(), 1);
    assert.deepEqual(clock.timeoutDelays(), [180]);

    tree = view.render(props);
    let slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.step, '0.01');
    assert.equal(slider.props.value, 1.4);
    assert.equal(slider.props.disabled, false);
    assert.equal(slider.props['aria-valuetext'], '30m');
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '30m');
    const ticks = findAll(tree, (node) => node.props?.className === 'dsh-persistent-budget-tick');
    assert.equal(ticks[1].props.style.fontWeight, 600);
    assert.equal(ticks[0].props.style.fontWeight, 400);
    assert.equal(calls.length, 0);
    assert.equal(textOf(tree).includes('正在更新 Persistent 模式…'), false);

    slider.props.onInput({ target: { value: '2.6' } });
    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 2.6);
    assert.equal(slider.props.disabled, false);
    assert.equal(slider.props['aria-valuetext'], '2h');
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '2h');
    assert.equal(clock.timeoutCount(), 1);
    assert.equal(calls.length, 0);

    slider.props.onChange({ target: { value: '3.05' } });
    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 3.05);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '2h');
    assert.equal(clock.timeoutCount(), 1);
    assert.equal(calls.length, 0);

    slider.props.onInput({ target: { value: '4.72' } });
    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 4.72);
    assert.equal(slider.props.disabled, false);
    assert.equal(slider.props['aria-valuetext'], '8h');
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '8h');
    assert.equal(clock.timeoutCount(), 1);
    assert.equal(calls.length, 0);

    clock.tick(179);
    await flushAsync();
    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 4.72);
    assert.equal(calls.length, 0);
    assert.equal(clock.timeoutCount(), 1);

    clock.tick(1);
    await flushAsync();
    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 5);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '8h');
    assert.equal(slider.props.disabled, false);
    assert.equal(calls.length, 0);
    assert.equal(clock.timeoutCount(), 0);
    assert.equal(textOf(view.render(props)).includes('正在更新 Persistent 模式…'), false);

    slider.props.onChange({ target: { value: '4.1' } });
    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 4.1);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '4h');
    assert.equal(clock.timeoutCount(), 1);
    assert.equal(calls.length, 0);

    clock.tick(100);
    slider.props.onInput({ target: { value: '4.1' } });
    assert.equal(clock.timeoutCount(), 1);
    clock.tick(80);
    await flushAsync();
    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 4);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '4h');
    assert.equal(calls.length, 0);
    assert.equal(clock.timeoutCount(), 0);
    assert.equal(slider.props.disabled, false);

    slider.props.onChange({ target: { value: '4.6' } });
    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 4.6);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '8h');
    assert.equal(clock.timeoutCount(), 1);
    clock.tick(180);
    await flushAsync();
    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 5);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '8h');
    assert.equal(slider.props.disabled, false);
    assert.equal(calls.length, 0);
    assert.equal(clock.timeoutCount(), 0);
    assert.equal(textOf(tree).includes('正在更新 Persistent 模式…'), false);

    slider.props.onPointerUp();
    assert.deepEqual(calls, [[true, '8h']]);
    assert.equal(clock.timeoutCount(), 0);
    await flushAsync();
    assert.deepEqual(calls, [[true, '8h']]);
    assert.deepEqual(dismissed, []);
    tree = view.render(props);
    assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.disabled, false);
    for (const eventName of ['onPointerUp', 'onTouchEnd', 'onKeyUp', 'onBlur']) {
      findClass(tree, 'dsh-persistent-budget-slider').props[eventName]();
    }
    await flushAsync();
    assert.deepEqual(calls, [[true, '8h']]);
    assert.equal(clock.timeoutCount(), 0);
  } finally {
    clock.restore();
  }
});

test('pointer release before visual snap rounds the final raw immediately and submits once', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, mount } = setupComponents();
    const view = mount(Pane);
    const calls = [];
    const props = makePaneProps({
      mode: makeInactiveMode(),
      setPersistent: async (...args) => {
        calls.push(args);
        return { ok: true };
      },
    });
    let tree = view.render(props);
    let slider = findClass(tree, 'dsh-persistent-budget-slider');
    slider.props.onPointerDown({ pointerId: 1, currentTarget: { setPointerCapture() {} } });
    slider.props.onChange({ target: { value: '4.2' } });
    assert.equal(clock.timeoutCount(), 1);
    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 4.2);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '4h');
    assert.deepEqual(calls, []);
    clock.tick(50);
    assert.deepEqual(calls, []);
    slider.props.onPointerUp();
    assert.equal(clock.timeoutCount(), 0);
    assert.deepEqual(calls, [[true, '4h']]);
    await flushAsync();
    assert.deepEqual(calls, [[true, '4h']]);
    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 4);
    slider.props.onPointerUp();
    slider.props.onTouchEnd();
    await flushAsync();
    assert.deepEqual(calls, [[true, '4h']]);
    clock.tick(180);
    assert.equal(clock.timeoutCount(), 0);
    assert.deepEqual(calls, [[true, '4h']]);
  } finally {
    clock.restore();
  }
});

test('pane shows Pause and Resume actions according to state and sends their callbacks', async () => {
  const { Pane, mount } = setupComponents();
  const view = mount(Pane);
  const pausedCalls = [];
  const resumedCalls = [];
  const dismissed = [];
  const runningMode = { active: true, paused: false, deadlineAt: null, startedAt: null, budgetMs: null };
  const common = {
    pausePersistent: async () => {
      pausedCalls.push(true);
      return { ok: true };
    },
    resumePersistent: async () => {
      resumedCalls.push(true);
      return { ok: true };
    },
    dismiss: () => {
      dismissed.push(true);
    },
  };

  let tree = view.render(makePaneProps({ ...common, mode: runningMode }));
  const pause = findClass(tree, 'dsh-persistent-pause');
  assert.equal(textOf(pause), '暂停');
  assert.ok(pause.props['aria-label'].includes('暂停'));
  assert.equal(findAll(tree, (node) => node.props?.className === 'dsh-persistent-resume').length, 0);
  pause.props.onClick();
  await flushAsync();
  assert.equal(pausedCalls.length, 1);
  assert.equal(resumedCalls.length, 0);
  assert.deepEqual(dismissed, []);

  tree = view.render(makePaneProps({ ...common, mode: { ...runningMode, paused: true } }));
  const resume = findClass(tree, 'dsh-persistent-resume');
  assert.equal(textOf(resume), '继续');
  assert.ok(resume.props['aria-label'].includes('继续'));
  assert.equal(findAll(tree, (node) => node.props?.className === 'dsh-persistent-pause').length, 0);
  resume.props.onClick();
  await flushAsync();
  assert.equal(resumedCalls.length, 1);
  assert.deepEqual(dismissed, []);
});

test('pane disables slider and Pause when locked and blocks duplicate actions while pending', async () => {
  const { Pane, mount } = setupComponents();
  const view = mount(Pane);
  const runningMode = makeActiveMode();
  const calls = [];

  let tree = view.render(makePaneProps({
    mode: runningMode,
    locked: true,
    pausePersistent: async () => {
      calls.push('pause');
      return { ok: true };
    },
  }));
  assert.equal(findClass(tree, 'dsh-persistent-pause').props.disabled, true);
  assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.disabled, true);
  assert.equal(findAll(tree, (node) => node.props?.role === 'switch' || node.props?.role === 'radio').length, 0);
  findClass(tree, 'dsh-persistent-pause').props.onClick();
  await flushAsync();
  assert.deepEqual(calls, []);

  let resolvePause;
  const pendingProps = makePaneProps({
    mode: runningMode,
    pausePersistent: () => {
      calls.push('pending-pause');
      return new Promise((resolve) => {
        resolvePause = resolve;
      });
    },
  });
  tree = view.render(pendingProps);
  findClass(tree, 'dsh-persistent-pause').props.onClick();
  tree = view.render(pendingProps);
  const pendingPause = findClass(tree, 'dsh-persistent-pause');
  assert.equal(pendingPause.props.disabled, true);
  assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.disabled, true);
  pendingPause.props.onClick();
  assert.equal(calls.length, 1);
  assert.ok(textOf(tree).includes('正在更新 Persistent 模式…'));
  resolvePause({ ok: true });
  await flushAsync();
  tree = view.render(pendingProps);
  assert.equal(findClass(tree, 'dsh-persistent-pause').props.disabled, false);
  assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.disabled, false);
});

test('pane pause failures call reportFailure and remain visible', async () => {
  const { Pane, mount } = setupComponents();
  const view = mount(Pane);
  const failures = [];
  const props = makePaneProps({
    mode: { active: true, paused: false, deadlineAt: null, startedAt: null, budgetMs: null },
    pausePersistent: async () => ({ ok: false, error: 'pause failed' }),
    reportFailure: (message) => {
      failures.push(message);
    },
  });
  let tree = view.render(props);
  findClass(tree, 'dsh-persistent-pause').props.onClick();
  await flushAsync();
  assert.deepEqual(failures, ['pause failed']);
  tree = view.render(props);
  const alert = findOne(tree, (node) => node.props?.role === 'alert', 'visible error alert');
  assert.match(textOf(alert), /pause failed/);
  assert.equal(findClass(tree, 'dsh-persistent-pause').props.disabled, false);
});

test('budget ticks and values use the same compact m/h/d notation in Chinese and English', () => {
  const zh = setupComponents({ locale: 'zh-CN' });
  const zhView = zh.mount(zh.Pane);
  const zhTree = zhView.render(makePaneProps({
    mode: makeActiveMode({ budgetMs: 7 * 24 * 60 * 60 * 1000 }),
  }));
  const zhTicks = findAll(zhTree, node => node.props?.className === 'dsh-persistent-budget-tick');
  assert.deepEqual(zhTicks.map(textOf), [
    'Off', '30m', '1h', '2h', '4h', '8h', '12h', '24h', '3d', '7d',
  ]);
  assert.equal(textOf(findClass(zhTree, 'dsh-persistent-budget-value')), '7d');
  assert.equal(findClass(zhTree, 'dsh-persistent-budget-slider').props['aria-valuetext'], '7d');
  const customTree = zhView.render(makePaneProps({
    mode: makeActiveMode({ budgetMs: 90 * 60 * 1000 }),
  }));
  assert.equal(textOf(findClass(customTree, 'dsh-persistent-budget-value')), '1h30m');
  assert.equal(findClass(customTree, 'dsh-persistent-budget-slider').props['aria-valuetext'], '1h30m');
  zhView.unmount();

  const en = setupComponents({ locale: 'en-US' });
  const enView = en.mount(en.Pane);
  const enTree = enView.render(makePaneProps({
    mode: makeActiveMode({ budgetMs: 7 * 24 * 60 * 60 * 1000 }),
  }));
  const enTicks = findAll(enTree, node => node.props?.className === 'dsh-persistent-budget-tick');
  assert.deepEqual(enTicks.map(textOf), [
    'Off', '30m', '1h', '2h', '4h', '8h', '12h', '24h', '3d', '7d',
  ]);
  assert.equal(textOf(findClass(enTree, 'dsh-persistent-budget-value')), '7d');
  enView.unmount();
});

test('English locale localizes status, budget, actions, and descriptions', () => {
  const { Pane, mount } = setupComponents({ locale: 'en-US' });
  const view = mount(Pane);
  const mode = makeActiveMode();
  let tree = view.render(makePaneProps({
    mode,
    permissions: { currentValue: 'read-only' },
    goal: {
      goal: { id: 'g1', revision: 1, objective: 'Ship it', phase: 'active', maxGoalRounds: 8 },
      roundsStarted: 2,
      createdAt: 1,
      updatedAt: 2,
    },
  }));
  let text = textOf(tree);
  assert.equal(textOf(findClass(tree, 'dsh-persistent-title')), 'Persistent mode');
  assert.equal(textOf(findClass(tree, 'dsh-persistent-status-label')), 'On');
  assert.ok(text.includes('Drag the budget slider to start Persistent or adjust the current budget. While active, it guards the highest available reasoning effort for the current model and restores the previous effort when turned off or completed; you can pause or resume at any time. This may significantly increase token usage.'));
  assert.ok(text.includes('Budget'));
  assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '24h');
  const slider = findClass(tree, 'dsh-persistent-budget-slider');
  assert.equal(slider.props['aria-label'], 'Budget slider');
  assert.equal(slider.props['aria-valuetext'], '24h');
  assert.equal(slider.props.value, 7);
  assert.ok(text.includes('Rounds 2/8'));
  assert.ok(text.includes('Current permissions: read-only · Persistent does not change permissions or approval settings'));
  assert.equal(findClass(tree, 'dsh-persistent-pause').props['aria-label'], 'Pause Persistent mode');
  assert.equal(textOf(findClass(tree, 'dsh-persistent-pause')), 'Pause');
  assert.equal(findAll(tree, (node) => node.props?.role === 'switch' || node.props?.role === 'radio').length, 0);

  tree = view.render(makePaneProps({
    mode: makeActiveMode({ paused: true, budgetMs: 45 * 60 * 1000 }),
    permissions: { currentValue: 'read-only' },
  }));
  text = textOf(tree);
  assert.equal(textOf(findClass(tree, 'dsh-persistent-status-label')), 'Paused');
  assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '45m');
  assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props['aria-valuetext'], '45m');
  assert.equal(findClass(tree, 'dsh-persistent-resume').props['aria-label'], 'Resume Persistent mode');
  assert.equal(textOf(findClass(tree, 'dsh-persistent-resume')), 'Resume');
});

test('browser navigator language is the fallback while host locale takes priority', () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    value: { language: 'en-US', languages: ['en-US'] },
    configurable: true,
  });
  try {
    let components = setupComponents({ includeLocale: false });
    let view = components.mount(components.Pane);
    let tree = view.render(makePaneProps({
      mode: makeInactiveMode(),
    }));
    assert.ok(textOf(tree).includes('Budget'));
    assert.ok(textOf(tree).includes('Drag the budget slider'));

    components = setupComponents({ locale: 'zh-CN' });
    view = components.mount(components.Pane);
    tree = view.render(makePaneProps({
      mode: makeInactiveMode(),
    }));
    assert.ok(textOf(tree).includes('预算'));
    assert.ok(textOf(tree).includes('拖动预算滑块'));
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
  }
});

test('pane layout wraps controls and uses theme tokens for narrow screens', () => {
  const { Pane, mount } = setupComponents();
  const view = mount(Pane);
  const tree = view.render(makePaneProps({
    mode: makeActiveMode(),
    goal: {
      goal: { id: 'g1', revision: 1, objective: 'Layout', phase: 'active', maxGoalRounds: 8 },
      roundsStarted: 1,
      createdAt: 1,
      updatedAt: 2,
    },
  }));
  const pane = findClass(tree, 'dsh-persistent-pane');
  assert.equal(pane.props.style.maxWidth, '100%');
  assert.equal(pane.props.style.overflowWrap, 'anywhere');
  assert.match(pane.props.style.color, /var\(--dsw-alias-/);
  assert.equal(findClass(tree, 'dsh-persistent-row').props.style.flexWrap, 'wrap');
  assert.equal(findClass(tree, 'dsh-persistent-status').props.style.flexWrap, 'wrap');
  assert.equal(findClass(tree, 'dsh-persistent-budget-row').props.style.flexWrap, 'wrap');
  assert.equal(findClass(tree, 'dsh-persistent-actions').props.style.flexWrap, 'wrap');
  const slider = findClass(tree, 'dsh-persistent-budget-slider');
  assert.equal(slider.props.style.width, '100%');
  assert.equal(slider.props.style.accentColor, 'var(--dsw-alias-brand-primary, #6366f1)');
  assert.equal(findClass(tree, 'dsh-persistent-budget-ticks').props.style.flexWrap, 'wrap');
});

test('slider maps all nine duration tokens to their coordinates and Chinese labels', () => {
  const cases = [
    ['30m', 30 * 60 * 1000, 1, '30m'],
    ['1h', 60 * 60 * 1000, 2, '1h'],
    ['2h', 2 * 60 * 60 * 1000, 3, '2h'],
    ['4h', 4 * 60 * 60 * 1000, 4, '4h'],
    ['8h', 8 * 60 * 60 * 1000, 5, '8h'],
    ['12h', 12 * 60 * 60 * 1000, 6, '12h'],
    ['24h', 24 * 60 * 60 * 1000, 7, '24h'],
    ['3d', 3 * 24 * 60 * 60 * 1000, 8, '3d'],
    ['7d', 7 * 24 * 60 * 60 * 1000, 9, '7d'],
  ];
  for (const [, ms, expectedIndex, expectedLabel] of cases) {
    const { Pane, mount } = setupComponents();
    const view = mount(Pane);
    const tree = view.render(makePaneProps({ mode: makeActiveMode({ budgetMs: ms }) }));
    assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.value, expectedIndex);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), expectedLabel);
    assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props['aria-valuetext'], expectedLabel);
    const shell = findClass(tree, 'dsh-persistent-slider-shell');
    assert.equal(shell.props['data-level'], String(expectedIndex));
    assert.ok(Math.abs(Number(shell.props.style['--pos']) - expectedIndex / 9) < 1e-9);
  }
});

test('slider shell data-level and --pos follow continuous raw, visual snap, and final commit', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, mount } = setupComponents();
    const view = mount(Pane);
    const calls = [];
    const props = makePaneProps({
      mode: makeInactiveMode(),
      setPersistent: async (...args) => {
        calls.push(args);
        return { ok: true };
      },
    });
    const closeTo = (actual, expected) => Math.abs(Number(actual) - expected) < 1e-9;
    let tree = view.render(props);
    let shell = findClass(tree, 'dsh-persistent-slider-shell');
    assert.equal(shell.props['data-level'], '0');
    assert.ok(closeTo(shell.props.style['--pos'], 0));
    let dots = findAll(
      shell,
      (node) => typeof node.props?.className === 'string'
        && node.props.className.split(/\s+/).includes('dsh-persistent-slider-dot'),
    );
    assert.equal(dots.length, 10);
    assert.ok(dots[0].props.className.includes('is-current'));
    assert.equal(dots.filter((dot) => dot.props.className.includes('is-reached')).length, 1);

    let slider = findClass(tree, 'dsh-persistent-budget-slider');
    slider.props.onPointerDown({ pointerId: 1, currentTarget: { setPointerCapture() {} } });
    slider.props.onChange({ target: { value: '2.6' } });
    tree = view.render(props);
    shell = findClass(tree, 'dsh-persistent-slider-shell');
    assert.equal(shell.props['data-level'], '3');
    assert.equal(shell.props['data-disabled'], 'false');
    assert.ok(closeTo(shell.props.style['--pos'], 2.6 / 9));
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 2.6);
    assert.equal(slider.props.disabled, false);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '2h');
    dots = findAll(
      tree,
      (node) => typeof node.props?.className === 'string'
        && node.props.className.split(/\s+/).includes('dsh-persistent-slider-dot'),
    );
    assert.ok(dots[3].props.className.includes('is-current'));
    assert.equal(dots.filter((dot) => dot.props.className.includes('is-reached')).length, 4);
    assert.deepEqual(calls, []);
    assert.equal(clock.timeoutCount(), 1);

    clock.tick(180);
    await flushAsync();
    tree = view.render(props);
    shell = findClass(tree, 'dsh-persistent-slider-shell');
    assert.equal(shell.props['data-level'], '3');
    assert.ok(closeTo(shell.props.style['--pos'], 3 / 9));
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 3);
    assert.equal(slider.props.disabled, false);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '2h');
    assert.deepEqual(calls, []);

    slider.props.onChange({ target: { value: '4.2' } });
    tree = view.render(props);
    shell = findClass(tree, 'dsh-persistent-slider-shell');
    assert.equal(shell.props['data-level'], '4');
    assert.ok(closeTo(shell.props.style['--pos'], 4.2 / 9));
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 4.2);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '4h');
    assert.deepEqual(calls, []);

    slider.props.onPointerUp();
    assert.deepEqual(calls, [[true, '4h']]);
    assert.equal(clock.timeoutCount(), 0);
    await flushAsync();
    tree = view.render(props);
    shell = findClass(tree, 'dsh-persistent-slider-shell');
    assert.equal(shell.props['data-level'], '4');
    assert.ok(closeTo(shell.props.style['--pos'], 4 / 9));
    assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.value, 4);
    assert.deepEqual(calls, [[true, '4h']]);
  } finally {
    clock.restore();
  }
});

test('pointer, touch, and blur release handlers flush a dirty draft exactly once', async () => {
  const clock = createFakeClock();
  try {
    const cases = [
      ['onPointerDown', 'onPointerUp'],
      ['onTouchStart', 'onTouchEnd'],
      ['onPointerDown', 'onBlur'],
    ];
    for (const [startEvent, endEvent] of cases) {
      const { Pane, mount } = setupComponents();
      const view = mount(Pane);
      const calls = [];
      const props = makePaneProps({
        mode: makeInactiveMode(),
        setPersistent: async (...args) => {
          calls.push(args);
          return { ok: true };
        },
      });
      let tree = view.render(props);
      const firstSlider = findClass(tree, 'dsh-persistent-budget-slider');
      firstSlider.props[startEvent]({ pointerId: 1, currentTarget: { setPointerCapture() {} } });
      firstSlider.props.onChange({ target: { value: '1.4' } });
      tree = view.render(props);
      const slider = findClass(tree, 'dsh-persistent-budget-slider');
      assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '30m');
      assert.equal(calls.length, 0);
      assert.equal(clock.timeoutCount(), 1);
      slider.props[endEvent]();
      assert.equal(clock.timeoutCount(), 0);
      assert.deepEqual(calls, [[true, '30m']], `${startEvent} → ${endEvent}`);
      await flushAsync();
      assert.deepEqual(calls, [[true, '30m']], `${startEvent} → ${endEvent}`);
      slider.props[endEvent]();
      await flushAsync();
      assert.equal(calls.length, 1, `${startEvent} → ${endEvent}`);
    }
  } finally {
    clock.restore();
  }
});

test('active slider updates budget while running and paused without dismissing', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, mount } = setupComponents();
    const view = mount(Pane);
    const updates = [];
    const offCalls = [];
    const dismissed = [];
    const common = {
      updatePersistentBudget: async (token) => {
        updates.push(token);
        return { ok: true };
      },
      setPersistent: async (...args) => {
        offCalls.push(args);
        return { ok: true };
      },
      dismiss: () => {
        dismissed.push(true);
      },
    };
    const runningProps = makePaneProps({
      ...common,
      mode: makeActiveMode({ budgetMs: 24 * 60 * 60 * 1000 }),
    });
    let tree = view.render(runningProps);
    let slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 7);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '24h');
    slider.props.onPointerDown({ pointerId: 1, currentTarget: { setPointerCapture() {} } });
    slider.props.onChange({ target: { value: '3' } });
    tree = view.render(runningProps);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '2h');
    assert.equal(updates.length, 0);
    findClass(tree, 'dsh-persistent-budget-slider').props.onPointerUp();
    await flushAsync();
    assert.deepEqual(updates, ['2h']);
    assert.deepEqual(offCalls, []);
    assert.deepEqual(dismissed, []);

    const pausedProps = makePaneProps({
      ...common,
      mode: makeActiveMode({ paused: true, budgetMs: 2 * 60 * 60 * 1000 }),
    });
    tree = view.render(pausedProps);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-status-label')), 'Paused');
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 3);
    slider.props.onPointerDown({ pointerId: 2, currentTarget: { setPointerCapture() {} } });
    slider.props.onChange({ target: { value: '5' } });
    tree = view.render(pausedProps);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '8h');
    assert.deepEqual(updates, ['2h']);
    findClass(tree, 'dsh-persistent-budget-slider').props.onPointerUp();
    await flushAsync();
    assert.deepEqual(updates, ['2h', '8h']);
    assert.deepEqual(offCalls, []);
    assert.deepEqual(dismissed, []);
  } finally {
    clock.restore();
  }
});

test('active same-slot commits and untouched pointer releases are no-ops', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, mount } = setupComponents();
    const view = mount(Pane);
    const updates = [];
    const props = makePaneProps({
      mode: makeActiveMode({ budgetMs: 2 * 60 * 60 * 1000 }),
      updatePersistentBudget: async (token) => {
        updates.push(token);
        return { ok: true };
      },
    });
    let tree = view.render(props);
    let slider = findClass(tree, 'dsh-persistent-budget-slider');
    slider.props.onPointerDown({ pointerId: 1, currentTarget: { setPointerCapture() {} } });
    slider.props.onPointerUp();
    await flushAsync();
    assert.deepEqual(updates, []);

    slider.props.onPointerDown({ pointerId: 2, currentTarget: { setPointerCapture() {} } });
    slider.props.onChange({ target: { value: '3' } });
    tree = view.render(props);
    findClass(tree, 'dsh-persistent-budget-slider').props.onPointerUp();
    await flushAsync();
    assert.deepEqual(updates, []);
    assert.equal(clock.timeoutCount(), 0);
  } finally {
    clock.restore();
  }
});

test('active custom budget displays its real duration and commits the selected slot', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, mount } = setupComponents();
    const view = mount(Pane);
    const updates = [];
    const offCalls = [];
    const props = makePaneProps({
      mode: makeActiveMode({ budgetMs: 45 * 60 * 1000 }),
      updatePersistentBudget: async (token) => {
        updates.push(token);
        return { ok: true };
      },
      setPersistent: async (...args) => {
        offCalls.push(args);
        return { ok: true };
      },
    });
    let tree = view.render(props);
    let slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 1);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '45m');
    assert.equal(slider.props['aria-valuetext'], '45m');
    slider.props.onPointerUp();
    await flushAsync();
    assert.deepEqual(updates, []);

    slider.props.onPointerDown({ pointerId: 1, currentTarget: { setPointerCapture() {} } });
    slider.props.onChange({ target: { value: '1' } });
    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '30m');
    slider.props.onPointerUp();
    await flushAsync();
    assert.deepEqual(updates, ['30m']);

    slider.props.onPointerDown({ pointerId: 2, currentTarget: { setPointerCapture() {} } });
    slider.props.onChange({ target: { value: '4' } });
    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '4h');
    slider.props.onPointerUp();
    await flushAsync();
    assert.deepEqual(updates, ['30m', '4h']);
    assert.deepEqual(offCalls, []);
  } finally {
    clock.restore();
  }
});

test('visual snap timeout is cleared on unmount without submitting', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, mount } = setupComponents();
    const view = mount(Pane);
    const calls = [];
    const props = makePaneProps({
      mode: makeInactiveMode(),
      setPersistent: async (...args) => {
        calls.push(args);
        return { ok: true };
      },
    });
    let tree = view.render(props);
    const slider = findClass(tree, 'dsh-persistent-budget-slider');
    slider.props.onPointerDown({ pointerId: 1, currentTarget: { setPointerCapture() {} } });
    slider.props.onChange({ target: { value: '2.6' } });
    tree = view.render(props);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '2h');
    assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.value, 2.6);
    assert.equal(clock.timeoutCount(), 1);
    assert.deepEqual(clock.timeoutDelays(), [180]);
    assert.equal(clock.intervalCount(), 0);
    view.unmount();
    assert.equal(clock.timeoutCount(), 0);
    assert.equal(clock.intervalCount(), 0);
    clock.tick(180);
    await flushAsync();
    assert.deepEqual(calls, []);
  } finally {
    clock.restore();
  }
});

test('Pause and Resume restore an uncommitted draft before invoking their action', async () => {
  const clock = createFakeClock();
  try {
    for (const scenario of [
      { kind: 'pause', mode: makeActiveMode({ budgetMs: 2 * 60 * 60 * 1000 }) },
      { kind: 'resume', mode: makeActiveMode({ paused: true, budgetMs: 2 * 60 * 60 * 1000 }) },
    ]) {
      const { Pane, mount } = setupComponents();
      const view = mount(Pane);
      const budgetCalls = [];
      const pauseCalls = [];
      const resumeCalls = [];
      const props = makePaneProps({
        mode: scenario.mode,
        setPersistent: async (...args) => {
          budgetCalls.push(['set', ...args]);
          return { ok: true };
        },
        updatePersistentBudget: async (token) => {
          budgetCalls.push(['update', token]);
          return { ok: true };
        },
        pausePersistent: async () => {
          pauseCalls.push(true);
          return { ok: true };
        },
        resumePersistent: async () => {
          resumeCalls.push(true);
          return { ok: true };
        },
      });
      let tree = view.render(props);
      const slider = findClass(tree, 'dsh-persistent-budget-slider');
      assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '2h');
      slider.props.onPointerDown({ pointerId: 1, currentTarget: { setPointerCapture() {} } });
      slider.props.onChange({ target: { value: '4.6' } });
      tree = view.render(props);
      assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '8h');
      assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.value, 4.6);
      assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.disabled, false);
      assert.equal(clock.timeoutCount(), 1);
      assert.deepEqual(budgetCalls, []);

      const buttonClass = scenario.kind === 'pause' ? 'dsh-persistent-pause' : 'dsh-persistent-resume';
      findClass(tree, buttonClass).props.onClick();
      assert.equal(clock.timeoutCount(), 0);
      await flushAsync();
      assert.deepEqual(pauseCalls, scenario.kind === 'pause' ? [true] : []);
      assert.deepEqual(resumeCalls, scenario.kind === 'resume' ? [true] : []);
      assert.deepEqual(budgetCalls, []);
      tree = view.render(props);
      assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '2h');
      assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.value, 3);
      assert.equal(clock.timeoutCount(), 0);
      const restoredSlider = findClass(tree, 'dsh-persistent-budget-slider');
      restoredSlider.props.onPointerUp();
      restoredSlider.props.onKeyUp();
      await flushAsync();
      assert.deepEqual(budgetCalls, []);
    }
  } finally {
    clock.restore();
  }
});

test('custom keyboard keys move whole slots, prevent native stepping, and commit only on keyup', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, mount } = setupComponents();
    const view = mount(Pane);
    const calls = [];
    const props = makePaneProps({
      mode: makeInactiveMode(),
      setPersistent: async (...args) => {
        calls.push(args);
        return { ok: true };
      },
    });
    let tree = view.render(props);
    let slider = findClass(tree, 'dsh-persistent-budget-slider');
    const keys = [
      'ArrowRight', 'ArrowUp', 'ArrowRight', 'ArrowLeft',
      'ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowRight',
    ];
    for (const key of keys) {
      const event = { key, prevented: 0, preventDefault() { this.prevented += 1; } };
      slider.props.onKeyDown(event);
      assert.equal(event.prevented, 1, key);
    }
    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 4);
    assert.equal(slider.props.disabled, false);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '4h');
    assert.deepEqual(calls, []);
    clock.tick(500);
    await flushAsync();
    assert.deepEqual(calls, []);
    assert.equal(clock.timeoutCount(), 0);

    slider.props.onKeyUp({ key: 'ArrowRight' });
    assert.deepEqual(calls, [[true, '4h']]);
    await flushAsync();
    tree = view.render(props);
    findClass(tree, 'dsh-persistent-budget-slider').props.onKeyUp();
    await flushAsync();
    assert.deepEqual(calls, [[true, '4h']]);

    const endComponents = setupComponents();
    const endView = endComponents.mount(endComponents.Pane);
    const endCalls = [];
    let endTree = endView.render(makePaneProps({
      mode: makeInactiveMode(),
      setPersistent: async (...args) => {
        endCalls.push(args);
        return { ok: true };
      },
    }));
    let endSlider = findClass(endTree, 'dsh-persistent-budget-slider');
    const endEvent = { key: 'End', prevented: 0, preventDefault() { this.prevented += 1; } };
    endSlider.props.onKeyDown(endEvent);
    assert.equal(endEvent.prevented, 1);
    endTree = endView.render(makePaneProps({ mode: makeInactiveMode(), setPersistent: async (...args) => { endCalls.push(args); return { ok: true }; } }));
    endSlider = findClass(endTree, 'dsh-persistent-budget-slider');
    assert.equal(endSlider.props.value, 9);
    assert.equal(textOf(findClass(endTree, 'dsh-persistent-budget-value')), '7d');
    assert.deepEqual(endCalls, []);
    endSlider.props.onKeyUp({ key: 'End' });
    assert.deepEqual(endCalls, [[true, '7d']]);
    await flushAsync();

    const homeComponents = setupComponents();
    const homeView = homeComponents.mount(homeComponents.Pane);
    const homeCalls = [];
    const homeProps = makePaneProps({
      mode: makeActiveMode({ budgetMs: 24 * 60 * 60 * 1000 }),
      setPersistent: async (...args) => {
        homeCalls.push(args);
        return { ok: true };
      },
    });
    let homeTree = homeView.render(homeProps);
    let homeSlider = findClass(homeTree, 'dsh-persistent-budget-slider');
    const homeEvent = { key: 'Home', prevented: 0, preventDefault() { this.prevented += 1; } };
    homeSlider.props.onKeyDown(homeEvent);
    assert.equal(homeEvent.prevented, 1);
    homeTree = homeView.render(homeProps);
    homeSlider = findClass(homeTree, 'dsh-persistent-budget-slider');
    assert.equal(homeSlider.props.value, 0);
    assert.equal(textOf(findClass(homeTree, 'dsh-persistent-budget-value')), 'Off');
    assert.deepEqual(homeCalls, []);
    homeSlider.props.onKeyUp({ key: 'Home' });
    assert.deepEqual(homeCalls, [[false]]);
  } finally {
    clock.restore();
  }
});

test('pointercancel and touchcancel discard the draft without submitting', async () => {
  const clock = createFakeClock();
  try {
    for (const [startEvent, cancelEvent] of [
      ['onPointerDown', 'onPointerCancel'],
      ['onTouchStart', 'onTouchCancel'],
    ]) {
      const { Pane, mount } = setupComponents();
      const view = mount(Pane);
      const calls = [];
      const props = makePaneProps({
        mode: makeInactiveMode(),
        setPersistent: async (...args) => {
          calls.push(args);
          return { ok: true };
        },
      });
      let tree = view.render(props);
      const slider = findClass(tree, 'dsh-persistent-budget-slider');
      slider.props[startEvent]({ pointerId: 1, currentTarget: { setPointerCapture() {} } });
      slider.props.onChange({ target: { value: '2.6' } });
      tree = view.render(props);
      assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '2h');
      assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.value, 2.6);
      assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.disabled, false);
      assert.equal(clock.timeoutCount(), 1);
      assert.deepEqual(calls, []);

      findClass(tree, 'dsh-persistent-budget-slider').props[cancelEvent]();
      assert.equal(clock.timeoutCount(), 0);
      tree = view.render(props);
      assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), 'Off');
      assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.value, 0);
      assert.deepEqual(calls, []);
      const restoredSlider = findClass(tree, 'dsh-persistent-budget-slider');
      restoredSlider.props.onPointerUp();
      restoredSlider.props.onTouchEnd();
      await flushAsync();
      assert.deepEqual(calls, []);
      assert.equal(clock.timeoutCount(), 0);
      clock.tick(180);
      await flushAsync();
      assert.deepEqual(calls, []);
    }
  } finally {
    clock.restore();
  }
});

test('direct change without pointerdown rounds immediately, submits once, and dedupes duplicate input', async () => {
  const clock = createFakeClock();
  try {
    let components = setupComponents();
    let view = components.mount(components.Pane);
    const calls = [];
    let props = makePaneProps({
      mode: makeInactiveMode(),
      setPersistent: async (...args) => {
        calls.push(args);
        return { ok: true };
      },
    });
    let tree = view.render(props);
    let slider = findClass(tree, 'dsh-persistent-budget-slider');
    slider.props.onChange({ target: { value: '2.6' } });
    assert.deepEqual(calls, [[true, '2h']]);
    slider.props.onInput({ target: { value: '4.8' } });
    assert.deepEqual(calls, [[true, '2h']]);
    await flushAsync();
    assert.deepEqual(calls, [[true, '2h']]);
    assert.equal(clock.timeoutCount(), 0);
    tree = view.render(props);
    assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.disabled, false);

    components = setupComponents();
    view = components.mount(components.Pane);
    const zeroCalls = [];
    props = makePaneProps({
      mode: makeInactiveMode(),
      setPersistent: async (...args) => {
        zeroCalls.push(args);
        return { ok: true };
      },
    });
    tree = view.render(props);
    findClass(tree, 'dsh-persistent-budget-slider').props.onChange({ target: { value: '0.4' } });
    tree = view.render(props);
    assert.deepEqual(zeroCalls, []);
    assert.equal(findClass(tree, 'dsh-persistent-budget-slider').props.value, 0);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), 'Off');
    assert.equal(clock.timeoutCount(), 0);

    components = setupComponents();
    view = components.mount(components.Pane);
    const offCalls = [];
    props = makePaneProps({
      mode: makeActiveMode({ budgetMs: 2 * 60 * 60 * 1000 }),
      setPersistent: async (...args) => {
        offCalls.push(args);
        return { ok: true };
      },
    });
    tree = view.render(props);
    findClass(tree, 'dsh-persistent-budget-slider').props.onInput({ target: { value: '0.4' } });
    assert.deepEqual(offCalls, [[false]]);
    await flushAsync();
    assert.deepEqual(offCalls, [[false]]);
    assert.equal(clock.timeoutCount(), 0);

    components = setupComponents();
    view = components.mount(components.Pane);
    const integerCalls = [];
    props = makePaneProps({
      mode: makeInactiveMode(),
      setPersistent: async (...args) => {
        integerCalls.push(args);
        return { ok: true };
      },
    });
    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    slider.props.onInput({ target: { value: '5' } });
    slider.props.onChange({ target: { value: '5' } });
    assert.deepEqual(integerCalls, [[true, '8h']]);
    await flushAsync();
    assert.deepEqual(integerCalls, [[true, '8h']]);
    assert.equal(clock.timeoutCount(), 0);
  } finally {
    clock.restore();
  }
});

test('continuing movement before 180ms cancels and resets the visual snap deadline', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, mount } = setupComponents();
    const view = mount(Pane);
    const calls = [];
    const props = makePaneProps({
      mode: makeInactiveMode(),
      setPersistent: async (...args) => {
        calls.push(args);
        return { ok: true };
      },
    });
    let tree = view.render(props);
    let slider = findClass(tree, 'dsh-persistent-budget-slider');
    slider.props.onPointerDown({ pointerId: 1, currentTarget: { setPointerCapture() {} } });
    slider.props.onChange({ target: { value: '1.2' } });
    assert.equal(clock.timeoutCount(), 1);
    assert.deepEqual(clock.timeoutDelays(), [180]);
    clock.tick(100);

    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 1.2);
    slider.props.onChange({ target: { value: '1.4' } });
    assert.equal(clock.timeoutCount(), 1);

    clock.tick(80);
    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 1.4);
    assert.equal(clock.timeoutCount(), 1);
    assert.deepEqual(calls, []);

    clock.tick(99);
    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 1.4);
    assert.equal(clock.timeoutCount(), 1);

    clock.tick(1);
    await flushAsync();
    tree = view.render(props);
    slider = findClass(tree, 'dsh-persistent-budget-slider');
    assert.equal(slider.props.value, 1);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-budget-value')), '30m');
    assert.equal(slider.props.disabled, false);
    assert.equal(clock.timeoutCount(), 0);
    assert.deepEqual(calls, []);

    slider.props.onPointerUp();
    assert.deepEqual(calls, [[true, '30m']]);
  } finally {
    clock.restore();
  }
});

test('input badge renders nothing for missing, malformed, or inactive persistentMode', () => {
  for (const mode of [undefined, null, makeInactiveMode(), { active: 'true', paused: false }]) {
    const { InputBadge, mount } = setupComponents();
    const view = mount(InputBadge);
    const keys = [];
    const tree = view.render({
      sessionId: SESSION_ID,
      useProjection(key) {
        keys.push(key);
        return key === 'persistentMode' ? mode : undefined;
      },
    });
    assert.equal(tree, null);
    assert.deepEqual(keys, ['persistentMode']);
  }
});

test('active input badge renders a transparent tier-colored infinity SVG with localized aria for all tiers', () => {
  const css = exportedInputCss();
  const lucideInfinityPath = 'M12 12c-2-2.67-4-4-6-4a4 4 0 1 0 0 8c2 0 4-1.33 6-4Zm0 0c2 2.67 4 4 6 4a4 4 0 0 0 0-8c-2 0-4 1.33-6 4Z';
  const cases = [
    [1, 30 * 60 * 1000, '30m', '30m'],
    [2, 60 * 60 * 1000, '1h', '1h'],
    [3, 2 * 60 * 60 * 1000, '2h', '2h'],
    [4, 4 * 60 * 60 * 1000, '4h', '4h'],
    [5, 8 * 60 * 60 * 1000, '8h', '8h'],
    [6, 12 * 60 * 60 * 1000, '12h', '12h'],
    [7, 24 * 60 * 60 * 1000, '24h', '24h'],
    [8, 3 * 24 * 60 * 60 * 1000, '3d', '3d'],
    [9, 7 * 24 * 60 * 60 * 1000, '7d', '7d'],
  ];
  for (const [tier, ms, zh, en] of cases) {
    const { InputBadge, mount } = setupComponents({ locale: 'zh-CN' });
    const view = mount(InputBadge);
    const keys = [];
    const tree = view.render({
      sessionId: SESSION_ID,
      useProjection(key) {
        keys.push(key);
        return key === 'persistentMode' ? makeActiveMode({ budgetMs: ms }) : undefined;
      },
    });
    assert.deepEqual(keys, ['persistentMode']);
    const style = findClass(tree, 'dsh-persistent-input-styles');
    assert.equal(style.type, 'style');
    assert.equal(textOf(style), css);
    const badge = findClass(tree, 'dsh-persistent-corner-badge');
    assert.equal(badge.type, 'span');
    assert.equal(badge.props['data-level'], String(tier));
    assert.equal(badge.props['data-paused'], 'false');
    assert.equal(badge.props.role, 'img');
    assert.equal(badge.props.ref && typeof badge.props.ref, 'object');
    const zhLabel = `Persistent 模式 On · 预算 ${zh}`;
    assert.equal(badge.props['aria-label'], zhLabel);
    assert.equal(badge.props.title, zhLabel);
    assert.equal(badge.children.length, 1);
    const svg = badge.children[0];
    assert.equal(svg.type, 'svg');
    assert.equal(svg.props.key, tier);
    assert.equal(svg.props.className, 'dsh-persistent-infinity');
    assert.equal(svg.props.viewBox, '2 6 20 12');
    assert.equal(svg.props.width, 18);
    assert.equal(svg.props.height, 11);
    assert.equal(svg.props.fill, 'none');
    assert.equal(svg.props.stroke, 'currentColor');
    assert.equal(svg.props.strokeWidth, 2.1);
    assert.equal(svg.props.strokeLinecap, 'round');
    assert.equal(svg.props.strokeLinejoin, 'round');
    assert.equal(svg.props['aria-hidden'], true);
    assert.equal(svg.props.focusable, 'false');
    assert.equal(svg.children.length, 1);
    const pathNode = svg.children[0];
    assert.equal(pathNode.type, 'path');
    assert.equal(pathNode.props.key, tier);
    assert.equal(pathNode.props.className, 'dsh-persistent-infinity-path');
    assert.equal(pathNode.props.d, lucideInfinityPath);
    assert.equal(pathNode.props.pathLength, 100);
    assert.equal(pathNode.props.fill, 'none');
    assert.equal(pathNode.props.stroke, 'currentColor');
    assert.equal(pathNode.props.strokeWidth, 2.1);
    assert.equal(pathNode.props.strokeLinecap, 'round');
    assert.equal(pathNode.props.strokeLinejoin, 'round');
    assert.equal(pathNode.children.length, 0);
    assert.equal(textOf(badge), '');

    const english = setupComponents({ locale: 'en-US' });
    const englishView = english.mount(english.InputBadge);
    const englishTree = englishView.render({
      sessionId: SESSION_ID,
      useProjection: () => makeActiveMode({ budgetMs: ms }),
    });
    const englishBadge = findClass(englishTree, 'dsh-persistent-corner-badge');
    assert.equal(englishBadge.props['data-level'], String(tier));
    assert.equal(englishBadge.props['aria-label'], `Persistent mode On · Budget ${en}`);
    assert.equal(englishBadge.props.title, `Persistent mode On · Budget ${en}`);
    const englishPath = findClass(englishTree, 'dsh-persistent-infinity-path');
    assert.equal(englishPath.type, 'path');
    assert.equal(englishPath.props.d, lucideInfinityPath);
    assert.equal(englishPath.props.pathLength, 100);
  }
});

test('input badge maps custom budgets to nearest tier, describes actual duration, and marks paused state', () => {
  let components = setupComponents({ locale: 'zh-CN' });
  let view = components.mount(components.InputBadge);
  let tree = view.render({
    sessionId: SESSION_ID,
    useProjection: () => makeActiveMode({ paused: true, budgetMs: 45 * 60 * 1000 }),
  });
  let badge = findClass(tree, 'dsh-persistent-corner-badge');
  assert.equal(badge.props['data-level'], '1');
  assert.equal(badge.props['data-paused'], 'true');
  assert.equal(badge.props['aria-label'], 'Persistent 模式 Paused · 预算 45m');
  assert.equal(badge.props.title, 'Persistent 模式 Paused · 预算 45m');
  assert.ok(findClass(tree, 'dsh-persistent-input-styles'));

  components = setupComponents({ locale: 'en-US' });
  view = components.mount(components.InputBadge);
  tree = view.render({
    sessionId: SESSION_ID,
    useProjection: () => makeActiveMode({ paused: false, budgetMs: 45 * 60 * 1000 }),
  });
  badge = findClass(tree, 'dsh-persistent-corner-badge');
  assert.equal(badge.props['data-level'], '1');
  assert.equal(badge.props['data-paused'], 'false');
  assert.equal(badge.props['aria-label'], 'Persistent mode On · Budget 45m');
  assert.equal(badge.props.title, 'Persistent mode On · Budget 45m');

  components = setupComponents({ locale: 'zh-CN' });
  view = components.mount(components.InputBadge);
  tree = view.render({
    sessionId: SESSION_ID,
    useProjection: () => makeActiveMode({ budgetMs: null }),
  });
  badge = findClass(tree, 'dsh-persistent-corner-badge');
  assert.equal(badge.props['data-level'], '7');
  assert.equal(badge.props['aria-label'], 'Persistent 模式 On · 预算 24h');
});

test('input badge effect marks the closest composer card and updates and cleans tier and paused attributes', () => {
  const { InputBadge, mount } = setupComponents();
  const view = mount(InputBadge);
  const card = createFakeComposerCard();
  const closestCalls = [];
  const badgeNode = {
    closest(selector) {
      closestCalls.push(selector);
      return selector === '[data-composer-card]' ? card : null;
    },
  };
  const propsFor = (mode) => ({
    sessionId: SESSION_ID,
    useProjection: (key) => (key === 'persistentMode' ? mode : undefined),
  });

  let tree = view.render(propsFor(makeActiveMode({ budgetMs: 2 * 60 * 60 * 1000 })));
  assert.equal(card.attrs.size, 0);
  const badgeTree = findClass(tree, 'dsh-persistent-corner-badge');
  assert.equal(badgeTree.props.ref.current, null);
  badgeTree.props.ref.current = badgeNode;

  tree = view.render(propsFor(makeActiveMode({ paused: true, budgetMs: 2 * 60 * 60 * 1000 })));
  assert.deepEqual(closestCalls.at(-1), '[data-composer-card]');
  assert.equal(card.getAttribute('data-dsh-persistent-active'), 'true');
  assert.equal(card.getAttribute('data-dsh-persistent-tier'), '3');
  assert.equal(card.getAttribute('data-dsh-persistent-paused'), 'true');
  assert.equal(findClass(tree, 'dsh-persistent-infinity-path').props.key, 3);

  tree = view.render(propsFor(makeActiveMode({ budgetMs: 8 * 60 * 60 * 1000 })));
  assert.equal(card.getAttribute('data-dsh-persistent-active'), 'true');
  assert.equal(card.getAttribute('data-dsh-persistent-tier'), '5');
  assert.equal(card.getAttribute('data-dsh-persistent-paused'), null);
  assert.ok(card.calls.some((call) => call[0] === 'remove' && call[1] === 'data-dsh-persistent-active'));
  assert.ok(card.calls.some((call) => call[0] === 'remove' && call[1] === 'data-dsh-persistent-tier'));
  assert.ok(card.calls.some((call) => call[0] === 'remove' && call[1] === 'data-dsh-persistent-paused'));
  assert.equal(findClass(tree, 'dsh-persistent-corner-badge').props['data-level'], '5');

  const inactiveTree = view.render(propsFor(makeInactiveMode()));
  assert.equal(inactiveTree, null);
  assert.equal(card.attrs.size, 0);
  assert.equal(card.getAttribute('data-dsh-persistent-active'), null);
  assert.equal(card.getAttribute('data-dsh-persistent-tier'), null);
  assert.equal(card.getAttribute('data-dsh-persistent-paused'), null);

  const secondView = mount(InputBadge);
  const secondCard = createFakeComposerCard();
  const secondNode = { closest: () => secondCard };
  const secondMode = makeActiveMode({ budgetMs: 12 * 60 * 60 * 1000 });
  let secondTree = secondView.render(propsFor(secondMode));
  findClass(secondTree, 'dsh-persistent-corner-badge').props.ref.current = secondNode;
  secondTree = secondView.render(propsFor(makeActiveMode({ paused: true, budgetMs: 12 * 60 * 60 * 1000 })));
  assert.equal(secondCard.getAttribute('data-dsh-persistent-active'), 'true');
  assert.equal(secondCard.getAttribute('data-dsh-persistent-tier'), '6');
  assert.equal(secondCard.getAttribute('data-dsh-persistent-paused'), 'true');
  secondView.unmount();
  assert.equal(secondCard.attrs.size, 0);
});

test('reminder CSS is scoped, honors toast theme tokens, and fades in, holds, and fades out', () => {
  const { React } = createTestReact();
  const { client } = loadClient(React);
  const css = client.PERSISTENT_REMINDER_CSS;
  assert.equal(typeof css, 'string');
  assert.match(css, /@keyframes dsh-pm-reminder-in\s*\{\s*from\s*\{\s*opacity:\s*0;[^}]*\}\s*to\s*\{\s*opacity:\s*1;/s);
  assert.match(css, /@keyframes dsh-pm-reminder-fade-in\s*\{\s*from\s*\{\s*opacity:\s*0;\s*\}\s*to\s*\{\s*opacity:\s*1;\s*\}/s);
  assert.match(css, /@keyframes dsh-pm-reminder-out\s*\{\s*from\s*\{\s*opacity:\s*1;\s*\}\s*to\s*\{\s*opacity:\s*0;\s*\}/s);
  assert.match(css, /\.dsh-persistent-reminder-layer\s*\{[^}]*position:\s*fixed;[^}]*top:\s*96px;[^}]*z-index:\s*1090;[^}]*justify-content:\s*center;[^}]*pointer-events:\s*none;/s);
  assert.match(css, /\.dsh-persistent-reminder\s*\{[^}]*pointer-events:\s*auto;[^}]*cursor:\s*pointer;[^}]*animation:\s*dsh-pm-reminder-in 220ms cubic-bezier\(\.2, \.8, \.2, 1\) both,\s*dsh-pm-reminder-out 520ms ease 2200ms forwards;/s);
  assert.match(css, /\.dsh-persistent-reminder\[data-hovered="true"\]\s*\{\s*animation-play-state:\s*paused;\s*\}/s);
  assert.match(css, /\.dsh-persistent-reminder-live\s*\{[^}]*position:\s*absolute;[^}]*clip-path:\s*inset\(50%\);[^}]*pointer-events:\s*none;/s);
  assert.ok(css.includes('var(--dsw-alias-toast-bg'));
  assert.ok(css.includes('var(--dsw-alias-toast-label'));
  assert.ok(css.includes('var(--dsw-shadow-lv3'));
  assert.ok(css.includes('var(--dsh-pm-reminder-accent'));
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*\.dsh-persistent-reminder\s*\{\s*animation-name:\s*dsh-pm-reminder-fade-in, dsh-pm-reminder-out;/s);
  assert.match(css, /@media\s*\(forced-colors:\s*active\)\s*\{[\s\S]*\.dsh-persistent-reminder\s*\{[^}]*background:\s*Canvas;[^}]*color:\s*CanvasText;[^}]*border-color:\s*CanvasText;[^}]*box-shadow:\s*none;[^}]*forced-color-adjust:\s*auto;/s);
  assert.ok(css.includes('.dsh-persistent-reminder[data-tone="error"] .dsh-persistent-reminder-icon'));
  assert.ok(!css.includes('!important'));
  assert.ok(!css.includes('document.'));
});

test('a successful budget action fades a concise status reminder and auto-dismisses it', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, ReminderOverlay, mount } = setupComponents({ locale: 'zh-CN' });
    const paneView = mount(Pane);
    const overlayView = mount(ReminderOverlay);
    const initial = overlayView.render();
    assert.ok(findClass(initial, 'dsh-persistent-reminder-live'));
    assert.equal(findAll(initial, node => node.props?.className === 'dsh-persistent-reminder').length, 0);
    assert.equal(clock.timeoutCount(), 0);
    const calls = [];
    const props = makePaneProps({
      mode: makeInactiveMode(),
      setPersistent: async (...args) => {
        calls.push(args);
        return { ok: true };
      },
    });
    let paneTree = paneView.render(props);
    const slider = findClass(paneTree, 'dsh-persistent-budget-slider');
    slider.props.onChange({ target: { value: '3' } });
    await flushAsync();
    await flushAsync();
    assert.deepEqual(calls, [[true, '2h']]);

    let tree = overlayView.render();
    assert.ok(findClass(tree, 'dsh-persistent-reminder-styles'));
    const layer = findClass(tree, 'dsh-persistent-reminder-layer');
    assert.equal(layer.props['data-tier'], '3');
    assert.equal(layer.props['data-tone'], 'info');
    assert.equal(layer.props.style['--dsh-pm-reminder-accent'], '#60a5fa');
    const reminder = findClass(tree, 'dsh-persistent-reminder');
    assert.equal(reminder.props['aria-hidden'], 'true');
    assert.equal(reminder.props['data-hovered'], 'false');
    assert.equal(reminder.props['data-tone'], 'info');
    const live = findClass(tree, 'dsh-persistent-reminder-live');
    assert.equal(live.props.role, 'status');
    assert.equal(live.props['aria-live'], 'polite');
    assert.equal(live.props['aria-atomic'], 'true');
    assert.equal(textOf(live), 'Persistent 已开启 · 预算 2h');
    assert.equal(textOf(findClass(tree, 'dsh-persistent-reminder-icon')), '∞');
    assert.equal(textOf(findClass(tree, 'dsh-persistent-reminder-text')), 'Persistent 已开启 · 预算 2h');
    assert.ok(!textOf(paneTree).includes('Persistent 已开启 · 预算 2h'));
    assert.deepEqual(clock.timeoutDelays(), [2800]);
    assert.equal(clock.timeoutCount(), 1);

    clock.tick(2799);
    await flushAsync();
    tree = overlayView.render();
    assert.equal(findClass(tree, 'dsh-persistent-reminder-text').children[0], 'Persistent 已开启 · 预算 2h');
    clock.tick(1);
    await flushAsync();
    const cleared = overlayView.render();
    assert.equal(findAll(cleared, node => node.props?.className === 'dsh-persistent-reminder').length, 0);
    assert.equal(textOf(findClass(cleared, 'dsh-persistent-reminder-live')), '');
    assert.equal(clock.timeoutCount(), 0);
    paneView.unmount();
    overlayView.unmount();
  } finally {
    clock.restore();
  }
});

test('every budget tier gets a concise reminder in the matching tier accent, including English', async () => {
  const clock = createFakeClock();
  const accents = ['#94a3b8', '#34d399', '#38bdf8', '#60a5fa', '#a78bfa', '#c084fc', '#f472b6', '#fb923c', '#facc15', '#e879f9'];
  try {
    for (let index = 1; index <= 9; index += 1) {
      const { Pane, ReminderOverlay, mount } = setupComponents({ locale: 'zh-CN' });
      const paneView = mount(Pane);
      const overlayView = mount(ReminderOverlay);
      overlayView.render();
      const props = makePaneProps({ mode: makeInactiveMode() });
      const tree = paneView.render(props);
      findClass(tree, 'dsh-persistent-budget-slider').props.onChange({ target: { value: String(index) } });
      await flushAsync();
      await flushAsync();
      const reminderTree = overlayView.render();
      const option = ['30m', '1h', '2h', '4h', '8h', '12h', '24h', '3d', '7d'][index - 1];
      assert.equal(findClass(reminderTree, 'dsh-persistent-reminder-layer').props['data-tier'], String(index));
      assert.equal(findClass(reminderTree, 'dsh-persistent-reminder-layer').props.style['--dsh-pm-reminder-accent'], accents[index]);
      assert.equal(textOf(findClass(reminderTree, 'dsh-persistent-reminder-text')), `Persistent 已开启 · 预算 ${option}`);
      paneView.unmount();
      overlayView.unmount();
    }
    const english = setupComponents({ locale: 'en-US' });
    const paneView = english.mount(english.Pane);
    const overlayView = english.mount(english.ReminderOverlay);
    overlayView.render();
    const tree = paneView.render(makePaneProps({ mode: makeInactiveMode() }));
    findClass(tree, 'dsh-persistent-budget-slider').props.onChange({ target: { value: '5' } });
    await flushAsync();
    await flushAsync();
    const reminderTree = overlayView.render();
    assert.equal(textOf(findClass(reminderTree, 'dsh-persistent-reminder-text')), 'Persistent on · Budget 8h');
    assert.equal(findClass(reminderTree, 'dsh-persistent-reminder-layer').props.style['--dsh-pm-reminder-accent'], '#c084fc');
    paneView.unmount();
    overlayView.unmount();
  } finally {
    clock.restore();
  }
});

test('budget updates, pause, resume, and Off each show their own reminder', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, ReminderOverlay, mount } = setupComponents({ locale: 'zh-CN' });
    const paneView = mount(Pane);
    const overlayView = mount(ReminderOverlay);
    overlayView.render();
    const calls = [];
    const actions = {
      updatePersistentBudget: async (token) => {
        calls.push(['budget', token]);
        return { ok: true };
      },
      pausePersistent: async () => {
        calls.push(['pause']);
        return { ok: true };
      },
      resumePersistent: async () => {
        calls.push(['resume']);
        return { ok: true };
      },
      setPersistent: async (enabled) => {
        calls.push(['set', enabled]);
        return { ok: true };
      },
    };
    const runningProps = makePaneProps({
      mode: makeActiveMode({ budgetMs: 24 * 60 * 60 * 1000 }),
      ...actions,
    });
    let tree = paneView.render(runningProps);
    findClass(tree, 'dsh-persistent-budget-slider').props.onChange({ target: { value: '5' } });
    await flushAsync();
    await flushAsync();
    let reminder = overlayView.render();
    assert.equal(textOf(findClass(reminder, 'dsh-persistent-reminder-text')), '预算已调整为 8h');
    assert.equal(findClass(reminder, 'dsh-persistent-reminder-layer').props.style['--dsh-pm-reminder-accent'], '#c084fc');

    const runningEight = makePaneProps({
      mode: makeActiveMode({ budgetMs: 8 * 60 * 60 * 1000 }),
      ...actions,
    });
    tree = paneView.render(runningEight);
    findClass(tree, 'dsh-persistent-pause').props.onClick();
    await flushAsync();
    await flushAsync();
    reminder = overlayView.render();
    assert.equal(textOf(findClass(reminder, 'dsh-persistent-reminder-text')), 'Persistent 已暂停');
    assert.equal(findClass(reminder, 'dsh-persistent-reminder-layer').props['data-tier'], '5');
    assert.equal(findClass(reminder, 'dsh-persistent-reminder-layer').props.style['--dsh-pm-reminder-accent'], '#c084fc');

    const pausedProps = makePaneProps({
      mode: makeActiveMode({ paused: true, budgetMs: 8 * 60 * 60 * 1000 }),
      ...actions,
    });
    tree = paneView.render(pausedProps);
    findClass(tree, 'dsh-persistent-resume').props.onClick();
    await flushAsync();
    await flushAsync();
    reminder = overlayView.render();
    assert.equal(textOf(findClass(reminder, 'dsh-persistent-reminder-text')), 'Persistent 已继续');

    tree = paneView.render(runningEight);
    findClass(tree, 'dsh-persistent-budget-slider').props.onChange({ target: { value: '0' } });
    await flushAsync();
    await flushAsync();
    reminder = overlayView.render();
    assert.equal(textOf(findClass(reminder, 'dsh-persistent-reminder-text')), 'Persistent 已关闭');
    assert.equal(findClass(reminder, 'dsh-persistent-reminder-layer').props['data-tier'], '0');
    assert.equal(findClass(reminder, 'dsh-persistent-reminder-layer').props.style['--dsh-pm-reminder-accent'], '#94a3b8');
    assert.deepEqual(calls, [['budget', '8h'], ['pause'], ['resume'], ['set', false]]);
    paneView.unmount();
    overlayView.unmount();
  } finally {
    clock.restore();
  }
});

test('a new reminder restarts the fade cycle and the previous timer cannot dismiss it', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, ReminderOverlay, mount } = setupComponents({ locale: 'zh-CN' });
    const paneView = mount(Pane);
    const overlayView = mount(ReminderOverlay);
    overlayView.render();
    const props = makePaneProps({ mode: makeInactiveMode() });
    let tree = paneView.render(props);
    findClass(tree, 'dsh-persistent-budget-slider').props.onChange({ target: { value: '3' } });
    await flushAsync();
    await flushAsync();
    let reminder = overlayView.render();
    assert.equal(findClass(reminder, 'dsh-persistent-reminder-layer').props['data-tier'], '3');
    assert.equal(clock.timeoutCount(), 1);
    clock.tick(2000);
    tree = paneView.render(props);
    findClass(tree, 'dsh-persistent-budget-slider').props.onChange({ target: { value: '5' } });
    await flushAsync();
    await flushAsync();
    reminder = overlayView.render();
    assert.equal(findClass(reminder, 'dsh-persistent-reminder-layer').props['data-tier'], '5');
    assert.equal(textOf(findClass(reminder, 'dsh-persistent-reminder-text')), 'Persistent 已开启 · 预算 8h');
    assert.equal(clock.timeoutCount(), 1);
    clock.tick(800);
    await flushAsync();
    assert.ok(overlayView.render(), 'a new reminder must survive the previous reminder deadline');
    clock.tick(1999);
    await flushAsync();
    assert.ok(overlayView.render());
    clock.tick(1);
    await flushAsync();
    const cleared = overlayView.render();
    assert.equal(findAll(cleared, node => node.props?.className === 'dsh-persistent-reminder').length, 0);
    assert.equal(textOf(findClass(cleared, 'dsh-persistent-reminder-live')), '');
    assert.equal(clock.timeoutCount(), 0);
    paneView.unmount();
    overlayView.unmount();
  } finally {
    clock.restore();
  }
});

test('a failed action clears any visible reminder and still reports the error', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, ReminderOverlay, mount } = setupComponents({ locale: 'zh-CN' });
    const paneView = mount(Pane);
    const overlayView = mount(ReminderOverlay);
    overlayView.render();
    const failures = [];
    let tree = paneView.render(makePaneProps({
      mode: makeInactiveMode(),
      setPersistent: async () => ({ ok: true }),
    }));
    findClass(tree, 'dsh-persistent-budget-slider').props.onChange({ target: { value: '2' } });
    await flushAsync();
    await flushAsync();
    assert.ok(overlayView.render());
    const failingProps = makePaneProps({
      mode: makeInactiveMode(),
      setPersistent: async () => ({ ok: false, error: 'command rejected' }),
      reportFailure: (message) => {
        failures.push(message);
      },
    });
    tree = paneView.render(failingProps);
    findClass(tree, 'dsh-persistent-budget-slider').props.onChange({ target: { value: '4' } });
    await flushAsync();
    await flushAsync();
    const cleared = overlayView.render();
    assert.equal(findAll(cleared, node => node.props?.className === 'dsh-persistent-reminder').length, 0);
    assert.equal(textOf(findClass(cleared, 'dsh-persistent-reminder-live')), '');
    assert.deepEqual(failures, ['command rejected']);
    assert.equal(clock.timeoutCount(), 0);
    paneView.unmount();
    overlayView.unmount();
  } finally {
    clock.restore();
  }
});

const TEST_BUDGET_MS = {
  '30m': 30 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '2h': 2 * 60 * 60 * 1000,
  '4h': 4 * 60 * 60 * 1000,
  '8h': 8 * 60 * 60 * 1000,
  '12h': 12 * 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '3d': 3 * 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
};

function setupHostHttp({ initialMode = makeInactiveMode(), fetchOverride } = {}) {
  let hostMode = initialMode;
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, headers: init.headers, body });
    if (fetchOverride) return await fetchOverride({ url, method, body, calls, setHostMode: (mode) => { hostMode = mode; } });
    if (method === 'GET') return jsonResponse(200, { ok: true, mode: hostMode });
    if (body.action === 'on') {
      const ms = TEST_BUDGET_MS[body.budget];
      hostMode = activeHostMode({ budgetMs: ms, deadlineAt: Date.now() + ms, startedAt: Date.now() });
    } else if (body.action === 'budget') {
      const ms = TEST_BUDGET_MS[body.budget];
      hostMode = activeHostMode({ ...hostMode, budgetMs: ms, deadlineAt: Date.now() + ms });
    } else if (body.action === 'pause') {
      hostMode = activeHostMode({ ...hostMode, paused: true });
    } else if (body.action === 'resume') {
      hostMode = activeHostMode({ ...hostMode, paused: false });
    } else if (body.action === 'off') {
      hostMode = makeInactiveMode();
    }
    return jsonResponse(200, { ok: true, result: { kind: 'success', text: 'ok' }, mode: hostMode });
  };
  const harness = setupToggle({ fetch: fetchImpl });
  return {
    ...harness,
    fetchCalls: calls,
    getHostMode: () => hostMode,
    setHostMode: (mode) => {
      hostMode = mode;
    },
  };
}

test('UI actions use the silent owner HTTP control route and never invoke logged slash commands', async () => {
  const h = setupHostHttp();
  try {
    assert.deepEqual(await h.setPersistent(true, '30m'), { ok: true });
    assert.deepEqual(await h.updatePersistentBudget('2h'), { ok: true });
    assert.deepEqual(await h.pausePersistent(), { ok: true });
    assert.deepEqual(await h.resumePersistent(), { ok: true });
    assert.deepEqual(await h.setPersistent(false), { ok: true });
    assert.equal(h.executeCalls.length, 0, 'remote.commands.execute must not be used when the silent route is available');
    assert.deepEqual(h.fetchCalls.map(call => [call.method, call.url, call.body]), [
      ['POST', 'persistent-mode/control', { sessionId: SESSION_ID, action: 'on', budget: '30m' }],
      ['POST', 'persistent-mode/control', { sessionId: SESSION_ID, action: 'budget', budget: '2h' }],
      ['POST', 'persistent-mode/control', { sessionId: SESSION_ID, action: 'pause' }],
      ['POST', 'persistent-mode/control', { sessionId: SESSION_ID, action: 'resume' }],
      ['POST', 'persistent-mode/control', { sessionId: SESSION_ID, action: 'off' }],
    ]);
    for (const call of h.fetchCalls) {
      assert.equal(call.headers['content-type'], 'application/json');
      assert.equal(call.headers.accept, 'application/json');
    }
    assert.equal(h.selectCalls.length, 1);
    assert.equal(h.selectCalls[0].reasoningEffort, 'max');
    assert.equal(h.getHostMode().active, false);
  } finally {
    h.dispose();
  }
});

test('silent control failures restore the previous effort and surface the Host message', async () => {
  let h = setupHostHttp({
    fetchOverride: async () => jsonResponse(503, { ok: false, error: { code: 'unavailable', message: 'control route unavailable' } }),
  });
  try {
    assert.deepEqual(await h.setPersistent(true, '2h'), { ok: false, error: 'control route unavailable' });
    assert.equal(h.executeCalls.length, 0);
    assert.equal(h.selectCalls.length, 2);
    assert.equal(h.selectCalls[0].reasoningEffort, 'max');
    assert.equal(h.selectCalls[1].reasoningEffort, 'low');
    assert.equal(h.directoryStore.getSnapshot().current.reasoningEffort, 'low');
    assert.deepEqual(await h.pausePersistent(), { ok: false, error: 'control route unavailable' });

    h.dispose();
    h = setupHostHttp({
      fetchOverride: async () => {
        throw new Error('network down');
      },
    });
    assert.deepEqual(await h.updatePersistentBudget('1h'), { ok: false, error: 'network down' });
    h.dispose();
    h = setupHostHttp({
      fetchOverride: async () => ({ ok: false, status: 502, json: async () => undefined }),
    });
    assert.deepEqual(await h.resumePersistent(), { ok: false, error: 'Persistent control failed (HTTP 502)' });
    assert.equal(h.executeCalls.length, 0);
  } finally {
    h.dispose();
  }
});

test('HTTP hydration and control responses drive the UI through the local mode cache even when the projection is stale', async () => {
  const clock = createFakeClock();
  const h = setupHostHttp();
  try {
    const staleProjection = makeInactiveMode();
    const list = h.ctx.sessions.list;
    const snapshot = list.getSnapshot();
    list.set({
      ...snapshot,
      projectionsBySession: {
        [SESSION_ID]: { values: { persistentMode: staleProjection }, state: 'ready', error: null },
      },
    });
    const summaryView = h.mount(h.recording.get('conversation.input.model.options', 'persistent-mode').component);
    const badgeView = h.mount(h.recording.get('conversation.input.right', 'persistent-input-badge').component);
    const summaryProps = {
      sessionId: SESSION_ID,
      locked: false,
      openPane() {},
      useProjection: () => staleProjection,
    };
    const badgeProps = { sessionId: SESSION_ID, useProjection: () => staleProjection };
    assert.equal(h.fetchCalls.length, 0);
    assert.equal(textOf(findClass(summaryView.render(summaryProps), 'dsh-persistent-summary-state')), 'Off');
    await flushAsync();
    await flushAsync();
    assert.equal(h.fetchCalls.length, 1);
    assert.equal(h.fetchCalls[0].method, 'GET');
    assert.equal(h.fetchCalls[0].url, `persistent-mode/control?sessionId=${encodeURIComponent(SESSION_ID)}`);
    assert.equal(h.fetchCalls[0].headers.accept, 'application/json');
    summaryView.render(summaryProps);

    await h.setPersistent(true, '2h');
    await flushAsync();
    let summary = summaryView.render(summaryProps);
    assert.equal(textOf(findClass(summary, 'dsh-persistent-summary-state')), 'On');
    let badge = badgeView.render(badgeProps);
    assert.equal(findClass(badge, 'dsh-persistent-corner-badge').props['data-level'], '3');
    assert.equal(clock.timeoutCount(), 1);
    assert.equal(clock.timeoutDelays()[0], 1500);

    await h.updatePersistentBudget('8h');
    await flushAsync();
    badge = badgeView.render(badgeProps);
    assert.equal(findClass(badge, 'dsh-persistent-corner-badge').props['data-level'], '5');
    summary = summaryView.render(summaryProps);
    assert.equal(textOf(findClass(summary, 'dsh-persistent-summary-state')), 'On');

    // Host-side automatic stop (expiry/goal completion) arrives through polling.
    h.setHostMode(makeInactiveMode());
    clock.tick(1500);
    await flushAsync();
    await flushAsync();
    await flushAsync();
    summary = summaryView.render(summaryProps);
    assert.equal(textOf(findClass(summary, 'dsh-persistent-summary-state')), 'Off');
    assert.equal(badgeView.render(badgeProps), null);
    assert.equal(h.directoryStore.getSnapshot().current.reasoningEffort, 'low');

    await h.setPersistent(false);
    await flushAsync();
    summaryView.unmount();
    badgeView.unmount();
  } finally {
    h.dispose();
    clock.restore();
  }
});

test('a newer log-derived projection wins over a stale local cache after a manual slash command', async () => {
  const clock = createFakeClock();
  const h = setupHostHttp();
  try {
    const staleProjection = makeInactiveMode();
    h.ctx.sessions.list.set({
      ...h.ctx.sessions.list.getSnapshot(),
      projectionsBySession: {
        [SESSION_ID]: { values: { persistentMode: staleProjection }, state: 'ready', error: null },
      },
    });
    const summaryView = h.mount(h.recording.get('conversation.input.model.options', 'persistent-mode').component);
    const badgeView = h.mount(h.recording.get('conversation.input.right', 'persistent-input-badge').component);
    await h.setPersistent(true, '2h');
    let projection = staleProjection;
    const summaryProps = {
      sessionId: SESSION_ID,
      locked: false,
      openPane() {},
      useProjection: () => projection,
    };
    let tree = summaryView.render(summaryProps);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-summary-state')), 'On');
    assert.equal(findClass(badgeView.render({ sessionId: SESSION_ID, useProjection: () => projection }), 'dsh-persistent-corner-badge').props['data-level'], '3');
    // Manual `/persistent budget 4h` still appends command/done and updates
    // both the Host runtime and the log-derived projection.
    projection = {
      active: true,
      paused: false,
      deadlineAt: 1_700_200_000_000,
      startedAt: 1_700_000_000_000,
      budgetMs: 4 * 60 * 60 * 1000,
    };
    h.setHostMode(projection);
    const manualBadge = findClass(badgeView.render({ sessionId: SESSION_ID, useProjection: () => projection }), 'dsh-persistent-corner-badge');
    assert.equal(manualBadge.props['data-level'], '4');
    // The default locale follows navigator language: Windows here reports zh-CN
    // while the Ubuntu CI runner reports en-US. Accept either localized title.
    assert.match(manualBadge.props.title, /^(?:Persistent 模式 On · 预算 4h|Persistent mode On · Budget 4h)$/u);
    tree = summaryView.render(summaryProps);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-summary-state')), 'On');
    await flushAsync();
    await flushAsync();
    assert.equal(findClass(badgeView.render({ sessionId: SESSION_ID, useProjection: () => projection }), 'dsh-persistent-corner-badge').props['data-level'], '4');
    summaryView.unmount();
    badgeView.unmount();
    await h.setPersistent(false);
  } finally {
    h.dispose();
    clock.restore();
  }
});

test('hover pauses a reminder before its fade-out, leaving resumes the remaining time, and click dismisses it', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, ReminderOverlay, mount } = setupComponents({ locale: 'zh-CN' });
    const paneView = mount(Pane);
    const overlayView = mount(ReminderOverlay);
    overlayView.render();
    const paneTree = paneView.render(makePaneProps({ mode: makeInactiveMode() }));
    findClass(paneTree, 'dsh-persistent-budget-slider').props.onChange({ target: { value: '3' } });
    await flushAsync();
    await flushAsync();
    let tree = overlayView.render();
    let reminder = findClass(tree, 'dsh-persistent-reminder');
    assert.equal(clock.timeoutCount(), 1);
    clock.tick(500);
    reminder.props.onMouseEnter();
    tree = overlayView.render();
    reminder = findClass(tree, 'dsh-persistent-reminder');
    assert.equal(reminder.props['data-hovered'], 'true');
    assert.equal(clock.timeoutCount(), 0);
    clock.tick(10000);
    tree = overlayView.render();
    assert.ok(findClass(tree, 'dsh-persistent-reminder'));
    assert.equal(findClass(tree, 'dsh-persistent-reminder').props['data-hovered'], 'true');
    findClass(tree, 'dsh-persistent-reminder').props.onMouseLeave();
    tree = overlayView.render();
    assert.equal(findClass(tree, 'dsh-persistent-reminder').props['data-hovered'], 'false');
    assert.deepEqual(clock.timeoutDelays(), [2300]);
    clock.tick(2299);
    await flushAsync();
    tree = overlayView.render();
    assert.ok(findClass(tree, 'dsh-persistent-reminder'));
    clock.tick(1);
    await flushAsync();
    tree = overlayView.render();
    assert.equal(findAll(tree, node => node.props?.className === 'dsh-persistent-reminder').length, 0);

    const secondPane = mount(Pane);
    const secondOverlay = mount(ReminderOverlay);
    secondOverlay.render();
    const secondTree = secondPane.render(makePaneProps({ mode: makeInactiveMode() }));
    findClass(secondTree, 'dsh-persistent-budget-slider').props.onChange({ target: { value: '2' } });
    await flushAsync();
    await flushAsync();
    tree = secondOverlay.render();
    findClass(tree, 'dsh-persistent-reminder').props.onClick();
    tree = secondOverlay.render();
    assert.equal(findAll(tree, node => node.props?.className === 'dsh-persistent-reminder').length, 0);
    assert.equal(clock.timeoutCount(), 0);
    paneView.unmount();
    overlayView.unmount();
    secondPane.unmount();
    secondOverlay.unmount();
  } finally {
    clock.restore();
  }
});

test('switching the active session immediately clears a reminder owned by the previous session', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, InputBadge, ReminderOverlay, mount } = setupComponents({ locale: 'zh-CN' });
    const badgeView = mount(InputBadge);
    const overlayView = mount(ReminderOverlay);
    const paneView = mount(Pane);
    badgeView.render({ sessionId: SESSION_ID, useProjection: () => makeActiveMode({ budgetMs: 30 * 60 * 1000 }) });
    overlayView.render();
    const paneTree = paneView.render(makePaneProps({ mode: makeInactiveMode() }));
    findClass(paneTree, 'dsh-persistent-budget-slider').props.onChange({ target: { value: '2' } });
    await flushAsync();
    await flushAsync();
    let tree = overlayView.render();
    assert.equal(textOf(findClass(tree, 'dsh-persistent-reminder-text')), 'Persistent 已开启 · 预算 1h');
    assert.equal(clock.timeoutCount(), 1);
    badgeView.render({ sessionId: 'session-other', useProjection: () => makeInactiveMode() });
    tree = overlayView.render();
    assert.equal(findAll(tree, node => node.props?.className === 'dsh-persistent-reminder').length, 0);
    assert.equal(textOf(findClass(tree, 'dsh-persistent-reminder-live')), '');
    assert.equal(clock.timeoutCount(), 0);
    badgeView.unmount();
    overlayView.unmount();
    paneView.unmount();
  } finally {
    clock.restore();
  }
});

test('custom budgets use a neutral accent for pause/resume reminders instead of a misleading nearest tier', async () => {
  const clock = createFakeClock();
  try {
    const { Pane, ReminderOverlay, mount } = setupComponents({ locale: 'zh-CN' });
    const paneView = mount(Pane);
    const overlayView = mount(ReminderOverlay);
    overlayView.render();
    const customMode = makeActiveMode({ budgetMs: 45 * 60 * 1000 });
    let tree = paneView.render(makePaneProps({
      mode: customMode,
      pausePersistent: async () => ({ ok: true }),
    }));
    findClass(tree, 'dsh-persistent-pause').props.onClick();
    await flushAsync();
    await flushAsync();
    let reminder = overlayView.render();
    assert.equal(textOf(findClass(reminder, 'dsh-persistent-reminder-text')), 'Persistent 已暂停');
    assert.equal(findClass(reminder, 'dsh-persistent-reminder-layer').props['data-tier'], '0');
    assert.equal(findClass(reminder, 'dsh-persistent-reminder-layer').props.style['--dsh-pm-reminder-accent'], '#94a3b8');
    paneView.unmount();
    overlayView.unmount();
  } finally {
    clock.restore();
  }
});

test('the optional fetch probe tolerates a Cordis no-inject error and uses browser fetch when available', async () => {
  const h = setupToggle();
  Object.defineProperty(h.ctx, 'fetch', {
    configurable: true,
    get() {
      throw new Error('cannot get property "fetch" without inject');
    },
  });
  try {
    // No browser global in this test: the throwing service probe is swallowed
    // and the documented legacy transport remains usable.
    assert.deepEqual(await h.pausePersistent(), { ok: true });
    assert.equal(h.executeCalls.length, 1);
    assert.deepEqual(h.executeCalls[0], [SESSION_ID, '/persistent pause', []]);

  } finally {
    h.dispose();
  }

  // In the real browser renderer window.fetch is the transport; reading the
  // undeclared Cordis service must not prevent reaching it.
  const calls = [];
  const browser = setupToggle({
    windowFetch: async (url, init) => {
      calls.push({ url, init });
      return jsonResponse(200, {
        ok: true,
        result: { kind: 'success', text: 'ok' },
        mode: makeInactiveMode(),
      });
    },
  });
  Object.defineProperty(browser.ctx, 'fetch', {
    configurable: true,
    get() {
      throw new Error('cannot get property "fetch" without inject');
    },
  });
  try {
    assert.deepEqual(await browser.resumePersistent(), { ok: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'persistent-mode/control');
    assert.equal(calls[0].init.method, 'POST');
    assert.deepEqual(JSON.parse(calls[0].init.body), { sessionId: SESSION_ID, action: 'resume' });
    assert.equal(browser.executeCalls.length, 0, 'window.fetch path must not call remote.commands.execute');
  } finally {
    browser.dispose();
  }
});
