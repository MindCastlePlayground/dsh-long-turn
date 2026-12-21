window.__ModuleLoader__.load({
  id: 'dsh-persistent-mode',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useId, useRef, useState } = React;

    const SLOT_OPTIONS = 'conversation.input.model.options';
    const SLOT_PANE = 'conversation.input.model.pane';
    const SLOT_INPUT_RIGHT = 'conversation.input.right';
    const SLOT_SHELL_OVERLAY = 'shell.overlay';
    const PANE_KEY = 'persistent-mode';
    const INPUT_BADGE_KEY = 'persistent-input-badge';
    const REMINDER_OVERLAY_KEY = 'persistent-reminder';
    const DISABLE_COMMAND = '/persistent off';
    const PAUSE_COMMAND = '/persistent pause';
    const RESUME_COMMAND = '/persistent resume';
    const BUDGET_OPTIONS = [
      { token: '30m', ms: 30 * 60 * 1000, zh: '30 分钟', en: '30m' },
      { token: '1h', ms: 60 * 60 * 1000, zh: '1 小时', en: '1h' },
      { token: '2h', ms: 2 * 60 * 60 * 1000, zh: '2 小时', en: '2h' },
      { token: '4h', ms: 4 * 60 * 60 * 1000, zh: '4 小时', en: '4h' },
      { token: '8h', ms: 8 * 60 * 60 * 1000, zh: '8 小时', en: '8h' },
      { token: '12h', ms: 12 * 60 * 60 * 1000, zh: '12 小时', en: '12h' },
      { token: '24h', ms: 24 * 60 * 60 * 1000, zh: '24 小时', en: '24h' },
      { token: '3d', ms: 3 * 24 * 60 * 60 * 1000, zh: '3 天', en: '3d' },
      { token: '7d', ms: 7 * 24 * 60 * 60 * 1000, zh: '7 天', en: '7d' },
    ];
    const BUDGETS = BUDGET_OPTIONS.map(option => option.token);
    const DEFAULT_BUDGET = '24h';
    const DEFAULT_BUDGET_INDEX = BUDGET_OPTIONS.findIndex(option => option.token === DEFAULT_BUDGET) + 1;
    const SNAP_DELAY_MS = 180;
    const CONTROL_ROUTE = 'persistent-mode/control';
    const MODE_REFRESH_MS = 1500;
    const REMINDER_FADE_IN_MS = 220;
    const REMINDER_HOLD_MS = 2200;
    const REMINDER_FADE_OUT_MS = 520;
    const REMINDER_LIFETIME_MS = REMINDER_HOLD_MS + REMINDER_FADE_OUT_MS + 80;
    const REMINDER_ACCENTS = [
      '#94a3b8',
      '#34d399',
      '#38bdf8',
      '#60a5fa',
      '#a78bfa',
      '#c084fc',
      '#f472b6',
      '#fb923c',
      '#facc15',
      '#e879f9',
    ];
    const INFINITY_PATH = 'M12 12c-2-2.67-4-4-6-4a4 4 0 1 0 0 8c2 0 4-1.33 6-4Zm0 0c2 2.67 4 4 6 4a4 4 0 0 0 0-8c-2 0-4 1.33-6 4Z';

    const BUDGET_SLIDER_CSS = `
      @keyframes dsh-pm-breathe {
        0%, 100% { opacity: .52; transform: scale(.92); }
        50% { opacity: .96; transform: scale(1.07); }
      }
      @keyframes dsh-pm-flow {
        0% { background-position: 200% 50%; }
        100% { background-position: -40% 50%; }
      }
      @keyframes dsh-pm-pulse {
        0%, 100% { opacity: .46; transform: scale(.95); }
        42% { opacity: .98; transform: scale(1.075); }
        68% { opacity: .58; transform: scale(.985); }
      }
      @keyframes dsh-pm-orbit {
        to { transform: rotate(360deg); }
      }
      @keyframes dsh-pm-nebula {
        0% { opacity: .34; transform: translate3d(-9%, 2%, 0) scale(.9) rotate(-6deg); }
        52% { opacity: .86; transform: translate3d(10%, -7%, 0) scale(1.13) rotate(7deg); }
        100% { opacity: .46; transform: translate3d(29%, 4%, 0) scale(.94) rotate(-3deg); }
      }
      @keyframes dsh-pm-shimmer {
        0%, 42% { opacity: 0; transform: translateX(-150%) skewX(-18deg); }
        56% { opacity: .95; }
        80%, 100% { opacity: 0; transform: translateX(340%) skewX(-18deg); }
      }
      @keyframes dsh-pm-ember {
        0%, 100% { opacity: .52; transform: translate3d(0, 1px, 0) scale(.99); }
        34% { opacity: .98; transform: translate3d(1.3%, -1px, 0) scale(1.018); }
        56% { opacity: .7; transform: translate3d(-.8%, .5px, 0) scale(1.004); }
        78% { opacity: .92; transform: translate3d(.8%, -1px, 0) scale(1.014); }
      }
      @keyframes dsh-pm-solar {
        to { transform: rotate(360deg); }
      }
      @keyframes dsh-pm-prism {
        0% { background-position: 0% 50%; filter: hue-rotate(0deg) saturate(1.06); }
        50% { filter: hue-rotate(180deg) saturate(1.18); }
        100% { background-position: 260% 50%; filter: hue-rotate(360deg) saturate(1.06); }
      }
      @keyframes dsh-pm-stardust {
        0% { opacity: .24; transform: translate3d(0, 0, 0) scale(.985); }
        50% { opacity: .94; transform: translate3d(3px, -1px, 0) scale(1.018); }
        100% { opacity: .46; transform: translate3d(-2px, 1px, 0) scale(.995); }
      }

      .dsh-persistent-pane .dsh-persistent-slider-shell {
        --pm-a: #94a3b8;
        --pm-b: #64748b;
        --pm-c: #e2e8f0;
        --pm-deep: #475569;
        --pm-glow-a: rgba(148, 163, 184, .20);
        --pm-glow-b: rgba(100, 116, 139, .16);
        --pm-glow-c: rgba(226, 232, 240, .10);
        --pm-anim: none;
        --pm-dur: 0s;
        --pm-rail: rgba(100, 116, 139, .24);
        --pm-rail-highlight: rgba(255, 255, 255, .22);
        --pm-aura-strength: .9;
        position: relative;
        display: block;
        width: 100%;
        max-width: 100%;
        height: 48px;
        margin: 2px 0 0;
        padding: 0;
        isolation: isolate;
        border-radius: 12px;
        -webkit-tap-highlight-color: transparent;
        transition: opacity .18s ease, filter .18s ease;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-disabled="true"] {
        opacity: .55;
        filter: saturate(.65);
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell:focus-within {
        outline: 2px solid var(--dsw-alias-brand-primary, #6366f1);
        outline-offset: 3px;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-budget-slider {
        position: absolute;
        left: 0;
        top: 0;
        z-index: 8;
        display: block;
        width: 100%;
        height: 34px;
        margin: 0;
        padding: 0;
        box-sizing: border-box;
        -webkit-appearance: none;
        appearance: none;
        background: transparent;
        border: 0;
        border-radius: 999px;
        outline: none;
        cursor: pointer;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-budget-slider::-webkit-slider-runnable-track {
        width: 100%;
        height: 34px;
        background: transparent;
        border: 0;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-budget-slider::-webkit-slider-thumb {
        -webkit-appearance: none;
        appearance: none;
        width: 20px;
        height: 34px;
        margin-top: 0;
        border: 0;
        border-radius: 10px;
        background: transparent;
        box-shadow: none;
        cursor: grab;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-budget-slider:active::-webkit-slider-thumb {
        cursor: grabbing;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-budget-slider::-moz-range-track {
        width: 100%;
        height: 34px;
        background: transparent;
        border: 0;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-budget-slider::-moz-range-thumb {
        width: 20px;
        height: 34px;
        background: transparent;
        border: 0;
        border-radius: 10px;
        box-shadow: none;
        cursor: grab;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-aura,
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-rail,
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-fill,
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-ticks,
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-thumb,
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-budget-ticks {
        pointer-events: none;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-aura {
        position: absolute;
        left: -4px;
        right: -4px;
        top: 0;
        height: 34px;
        z-index: 0;
        border-radius: 999px;
        opacity: var(--pm-aura-strength);
        background:
          radial-gradient(ellipse 68% 100% at 20% 50%, var(--pm-glow-a), transparent 72%),
          radial-gradient(ellipse 55% 100% at 54% 50%, var(--pm-glow-b), transparent 74%),
          radial-gradient(ellipse 42% 100% at 88% 50%, var(--pm-glow-c), transparent 76%);
        filter: blur(8px) saturate(1.08);
        transform-origin: center;
        transition: filter .18s ease;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-aura::before,
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-aura::after {
        content: '';
        position: absolute;
        pointer-events: none;
        opacity: 0;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-rail {
        position: absolute;
        left: 10px;
        right: 10px;
        top: 17px;
        height: 9px;
        z-index: 1;
        overflow: hidden;
        border-radius: 999px;
        transform: translateY(-50%);
        background: linear-gradient(180deg, var(--pm-rail-highlight), transparent 48%), var(--pm-rail);
        box-shadow: inset 0 1px 1px rgba(15, 23, 42, .20), 0 1px 0 rgba(255, 255, 255, .08);
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-rail::after {
        content: '';
        position: absolute;
        top: 0;
        bottom: 0;
        left: 0;
        width: 45%;
        opacity: 0;
        pointer-events: none;
        border-radius: inherit;
        transform: translateX(-140%) skewX(-18deg);
        background: linear-gradient(105deg, transparent 0%, rgba(255, 255, 255, .86) 48%, transparent 100%);
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-fill {
        position: absolute;
        left: 10px;
        top: 17px;
        height: 9px;
        width: calc((100% - 20px) * var(--pos, 0));
        min-width: 0;
        z-index: 2;
        overflow: hidden;
        border-radius: 999px;
        transform: translateY(-50%);
        background: linear-gradient(90deg, var(--pm-deep), var(--pm-b) 32%, var(--pm-c) 64%, var(--pm-a));
        box-shadow: 0 0 10px var(--pm-glow-a), 0 0 18px var(--pm-glow-b);
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-fill::after {
        content: '';
        position: absolute;
        inset: 0;
        opacity: 0;
        pointer-events: none;
        border-radius: inherit;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-ticks {
        position: absolute;
        left: 10px;
        right: 10px;
        top: 17px;
        height: 9px;
        z-index: 3;
        display: flex;
        align-items: center;
        justify-content: space-between;
        transform: translateY(-50%);
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-dot {
        flex: none;
        width: 4px;
        height: 4px;
        border-radius: 50%;
        background: rgba(148, 163, 184, .55);
        background: color-mix(in srgb, var(--dsw-alias-label-tertiary, #94a3b8) 58%, transparent);
        box-shadow: 0 0 0 1px rgba(15, 23, 42, .16);
        transition: transform .18s ease, background .18s ease, box-shadow .18s ease;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-dot.is-reached {
        background: var(--pm-c);
        box-shadow: 0 0 6px var(--pm-glow-a);
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-dot.is-current {
        width: 6px;
        height: 6px;
        background: var(--pm-c);
        box-shadow: 0 0 0 1px var(--pm-a), 0 0 8px var(--pm-glow-a), 0 0 14px var(--pm-glow-b);
        transform: scale(1.08);
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-thumb {
        position: absolute;
        left: calc(10px + (100% - 20px) * var(--pos, 0));
        top: 17px;
        width: 18px;
        height: 18px;
        z-index: 5;
        isolation: isolate;
        border-radius: 50%;
        transform: translate(-50%, -50%);
        background:
          radial-gradient(circle at 32% 28%, rgba(255, 255, 255, .98) 0 8%, rgba(255, 255, 255, .35) 18%, transparent 38%),
          linear-gradient(145deg, var(--pm-c), var(--pm-a) 48%, var(--pm-deep));
        box-shadow:
          inset 0 1px 1px rgba(255, 255, 255, .56),
          inset 0 -1px 2px rgba(15, 23, 42, .28),
          0 1px 3px rgba(15, 23, 42, .34),
          0 0 10px var(--pm-glow-a),
          0 0 20px var(--pm-glow-b);
        transition: transform .16s ease, box-shadow .18s ease, filter .18s ease;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-thumb::before {
        content: '';
        position: absolute;
        inset: -6px;
        z-index: -1;
        opacity: 0;
        pointer-events: none;
        border-radius: 50%;
        transform-origin: center;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-thumb::after {
        content: '';
        position: absolute;
        inset: 3px;
        z-index: 2;
        opacity: .86;
        pointer-events: none;
        border-radius: 50%;
        background: radial-gradient(circle at 35% 30%, rgba(255, 255, 255, .86), transparent 50%);
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell:hover .dsh-persistent-slider-thumb,
      .dsh-persistent-pane .dsh-persistent-slider-shell:focus-within .dsh-persistent-slider-thumb {
        transform: translate(-50%, -50%) scale(1.075);
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell:hover .dsh-persistent-slider-aura,
      .dsh-persistent-pane .dsh-persistent-slider-shell:focus-within .dsh-persistent-slider-aura {
        filter: blur(7px) saturate(1.2) brightness(1.06);
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-budget-ticks {
        position: absolute;
        left: 2px;
        right: 2px;
        bottom: 0;
        top: auto;
        align-items: center;
        pointer-events: none;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-budget-tick[data-current="true"] {
        text-shadow: 0 0 8px var(--pm-glow-a);
      }

      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="0"] {
        --pm-a: #94a3b8; --pm-b: #64748b; --pm-c: #e2e8f0; --pm-deep: #475569;
        --pm-glow-a: rgba(148, 163, 184, .20); --pm-glow-b: rgba(100, 116, 139, .16); --pm-glow-c: rgba(226, 232, 240, .10);
        --pm-anim: none; --pm-dur: 0s;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="1"] {
        --pm-a: #34d399; --pm-b: #2dd4bf; --pm-c: #d1fae5; --pm-deep: #0f766e;
        --pm-glow-a: rgba(52, 211, 153, .34); --pm-glow-b: rgba(45, 212, 191, .24); --pm-glow-c: rgba(209, 250, 229, .14);
        --pm-anim: dsh-pm-breathe; --pm-dur: 2.8s;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="2"] {
        --pm-a: #38bdf8; --pm-b: #22d3ee; --pm-c: #e0f2fe; --pm-deep: #0e7490;
        --pm-glow-a: rgba(56, 189, 248, .32); --pm-glow-b: rgba(34, 211, 238, .24); --pm-glow-c: rgba(224, 242, 254, .14);
        --pm-anim: dsh-pm-flow; --pm-dur: 3.2s;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="3"] {
        --pm-a: #60a5fa; --pm-b: #3b82f6; --pm-c: #dbeafe; --pm-deep: #1d4ed8;
        --pm-glow-a: rgba(96, 165, 250, .32); --pm-glow-b: rgba(59, 130, 246, .24); --pm-glow-c: rgba(219, 234, 254, .12);
        --pm-anim: dsh-pm-pulse; --pm-dur: 2.2s;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="4"] {
        --pm-a: #a78bfa; --pm-b: #818cf8; --pm-c: #ede9fe; --pm-deep: #4338ca;
        --pm-glow-a: rgba(167, 139, 250, .32); --pm-glow-b: rgba(129, 140, 248, .24); --pm-glow-c: rgba(237, 233, 254, .14);
        --pm-anim: dsh-pm-orbit; --pm-dur: 5.2s;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="5"] {
        --pm-a: #c084fc; --pm-b: #a855f7; --pm-c: #f5d0fe; --pm-deep: #6b21a8;
        --pm-glow-a: rgba(192, 132, 252, .34); --pm-glow-b: rgba(168, 85, 247, .26); --pm-glow-c: rgba(245, 208, 254, .14);
        --pm-anim: dsh-pm-nebula; --pm-dur: 7.4s;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="6"] {
        --pm-a: #f472b6; --pm-b: #ec4899; --pm-c: #fce7f3; --pm-deep: #be185d;
        --pm-glow-a: rgba(244, 114, 182, .36); --pm-glow-b: rgba(236, 72, 153, .26); --pm-glow-c: rgba(252, 231, 243, .14);
        --pm-anim: dsh-pm-shimmer; --pm-dur: 2.6s;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="7"] {
        --pm-a: #fb923c; --pm-b: #f97316; --pm-c: #ffedd5; --pm-deep: #9a3412;
        --pm-glow-a: rgba(251, 146, 60, .36); --pm-glow-b: rgba(249, 115, 22, .28); --pm-glow-c: rgba(254, 215, 170, .14);
        --pm-anim: dsh-pm-ember; --pm-dur: 3.6s;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="8"] {
        --pm-a: #facc15; --pm-b: #f59e0b; --pm-c: #fef9c3; --pm-deep: #b45309;
        --pm-glow-a: rgba(250, 204, 21, .36); --pm-glow-b: rgba(245, 158, 11, .28); --pm-glow-c: rgba(254, 240, 138, .16);
        --pm-anim: dsh-pm-solar; --pm-dur: 9s;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="9"] {
        --pm-a: #e879f9; --pm-b: #38bdf8; --pm-c: #fef3c7; --pm-deep: #7c3aed;
        --pm-glow-a: rgba(232, 121, 249, .30); --pm-glow-b: rgba(56, 189, 248, .28); --pm-glow-c: rgba(74, 222, 128, .20);
        --pm-anim: dsh-pm-prism; --pm-dur: 5.6s;
      }

      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="1"] .dsh-persistent-slider-aura {
        animation: dsh-pm-breathe var(--pm-dur) ease-in-out infinite;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="1"] .dsh-persistent-slider-thumb::before {
        opacity: .86;
        background: radial-gradient(circle, var(--pm-glow-a) 0%, var(--pm-glow-b) 38%, transparent 72%);
        animation: dsh-pm-breathe var(--pm-dur) ease-in-out infinite;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="2"] .dsh-persistent-slider-fill {
        background: linear-gradient(90deg, #0e7490, #22d3ee 24%, #ecfeff 48%, #67e8f9 66%, #0ea5e9 82%, #0e7490);
        background-size: 240% 100%;
        animation: dsh-pm-flow var(--pm-dur) linear infinite;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="3"] .dsh-persistent-slider-aura {
        animation: dsh-pm-pulse var(--pm-dur) cubic-bezier(.4, 0, .2, 1) infinite;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="3"] .dsh-persistent-slider-thumb::before {
        opacity: .9;
        background: radial-gradient(circle, rgba(96, 165, 250, .52) 0%, rgba(59, 130, 246, .28) 40%, transparent 70%);
        animation: dsh-pm-pulse var(--pm-dur) cubic-bezier(.4, 0, .2, 1) infinite;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="4"] .dsh-persistent-slider-thumb::before {
        inset: -7px;
        opacity: .95;
        background: conic-gradient(from 0deg, transparent 0deg 24deg, var(--pm-c) 54deg, transparent 82deg, var(--pm-b) 140deg, transparent 190deg, var(--pm-a) 246deg, transparent 300deg, var(--pm-c) 360deg);
        -webkit-mask: radial-gradient(circle, transparent 55%, #000 58%, #000 88%, transparent 91%);
        mask: radial-gradient(circle, transparent 55%, #000 58%, #000 88%, transparent 91%);
        filter: drop-shadow(0 0 4px var(--pm-glow-a));
        animation: dsh-pm-orbit var(--pm-dur) linear infinite;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="5"] .dsh-persistent-slider-aura::before {
        left: 8%;
        top: -45%;
        width: 44%;
        height: 190%;
        border-radius: 50%;
        background: radial-gradient(circle at 40% 40%, var(--pm-a), var(--pm-b) 38%, transparent 72%);
        filter: blur(7px);
        opacity: .55;
        animation: dsh-pm-nebula var(--pm-dur) ease-in-out infinite alternate;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="5"] .dsh-persistent-slider-aura::after {
        right: 4%;
        top: -20%;
        width: 38%;
        height: 150%;
        border-radius: 50%;
        background: radial-gradient(circle at 50% 50%, var(--pm-c), var(--pm-a) 32%, transparent 72%);
        filter: blur(8px);
        opacity: .42;
        animation: dsh-pm-nebula 6.2s ease-in-out -2.4s infinite alternate-reverse;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="6"] .dsh-persistent-slider-rail::after {
        opacity: 1;
        animation: dsh-pm-shimmer var(--pm-dur) ease-in-out infinite;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="7"] .dsh-persistent-slider-aura {
        animation: dsh-pm-ember var(--pm-dur) ease-in-out infinite;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="7"] .dsh-persistent-slider-fill::after {
        opacity: .8;
        background-image:
          radial-gradient(circle, rgba(255, 237, 213, .95) 0 1px, transparent 1.6px),
          radial-gradient(circle, rgba(253, 186, 116, .9) 0 1px, transparent 1.6px);
        background-size: 18px 100%, 27px 100%;
        background-position: 5px 30%, 13px 70%;
        background-repeat: repeat-x;
        animation: dsh-pm-ember var(--pm-dur) ease-in-out -1.2s infinite;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="8"] .dsh-persistent-slider-thumb::before {
        inset: -11px;
        opacity: .95;
        background: repeating-conic-gradient(from 0deg, rgba(254, 240, 138, .95) 0deg 5deg, transparent 5deg 17deg, rgba(251, 191, 36, .68) 17deg 21deg, transparent 21deg 30deg);
        -webkit-mask: radial-gradient(circle, transparent 44%, #000 48%, #000 76%, transparent 80%);
        mask: radial-gradient(circle, transparent 44%, #000 48%, #000 76%, transparent 80%);
        filter: drop-shadow(0 0 4px rgba(253, 224, 71, .9));
        animation: dsh-pm-solar var(--pm-dur) linear infinite;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="9"] .dsh-persistent-slider-fill {
        background: linear-gradient(90deg, #ff4d8d, #ffb347, #ffe66d, #4ade80, #38bdf8, #818cf8, #e879f9, #ff4d8d);
        background-size: 260% 100%;
        animation: dsh-pm-prism var(--pm-dur) linear infinite;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="9"] .dsh-persistent-slider-aura {
        background:
          radial-gradient(ellipse 58% 100% at 18% 50%, rgba(255, 77, 141, .36), transparent 72%),
          radial-gradient(ellipse 50% 100% at 42% 50%, rgba(251, 191, 36, .28), transparent 72%),
          radial-gradient(ellipse 50% 100% at 64% 50%, rgba(56, 189, 248, .32), transparent 72%),
          radial-gradient(ellipse 50% 100% at 88% 50%, rgba(168, 85, 247, .34), transparent 72%);
        background-size: 220% 100%;
        animation: dsh-pm-prism 7s linear infinite alternate;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="9"] .dsh-persistent-slider-aura::before {
        left: 0;
        top: 0;
        width: 100%;
        height: 34px;
        border-radius: 0;
        background-image:
          radial-gradient(circle at 8% 30%, rgba(255, 255, 255, .95) 0 1px, transparent 1.6px),
          radial-gradient(circle at 38% 68%, rgba(186, 230, 253, .92) 0 1px, transparent 1.6px),
          radial-gradient(circle at 72% 24%, rgba(251, 207, 232, .9) 0 1px, transparent 1.6px);
        background-size: 53px 100%, 71px 100%, 89px 100%;
        background-repeat: repeat-x;
        opacity: .76;
        animation: dsh-pm-stardust 2.8s ease-in-out infinite alternate;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="9"] .dsh-persistent-slider-aura::after {
        right: 0;
        top: 0;
        width: 100%;
        height: 34px;
        border-radius: 0;
        background-image:
          radial-gradient(circle at 21% 70%, rgba(253, 224, 71, .92) 0 1px, transparent 1.6px),
          radial-gradient(circle at 57% 34%, rgba(134, 239, 172, .92) 0 1px, transparent 1.6px);
        background-size: 61px 100%, 83px 100%;
        background-repeat: repeat-x;
        opacity: .62;
        animation: dsh-pm-stardust 3.6s ease-in-out -1.1s infinite alternate-reverse;
      }
      .dsh-persistent-pane .dsh-persistent-slider-shell[data-level="9"] .dsh-persistent-slider-thumb {
        background:
          radial-gradient(circle at 32% 28%, rgba(255, 255, 255, .98) 0 8%, transparent 32%),
          conic-gradient(from 210deg, #ff4d8d, #ffb347, #ffe66d, #4ade80, #38bdf8, #818cf8, #e879f9, #ff4d8d);
        box-shadow:
          inset 0 1px 1px rgba(255, 255, 255, .65),
          inset 0 -1px 2px rgba(15, 23, 42, .25),
          0 1px 3px rgba(15, 23, 42, .30),
          0 0 12px rgba(232, 121, 249, .45),
          0 0 22px rgba(56, 189, 248, .38),
          0 0 30px rgba(74, 222, 128, .25);
      }

      @media (prefers-color-scheme: light) {
        .dsh-persistent-pane .dsh-persistent-slider-shell {
          --pm-rail: rgba(71, 85, 105, .20);
          --pm-rail-highlight: rgba(255, 255, 255, .76);
          --pm-aura-strength: .72;
        }
      }
      @media (prefers-color-scheme: dark) {
        .dsh-persistent-pane .dsh-persistent-slider-shell {
          --pm-rail: rgba(148, 163, 184, .25);
          --pm-rail-highlight: rgba(255, 255, 255, .18);
          --pm-aura-strength: 1;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .dsh-persistent-pane .dsh-persistent-slider-shell,
        .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-aura,
        .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-aura::before,
        .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-aura::after,
        .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-rail::after,
        .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-fill,
        .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-fill::after,
        .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-thumb,
        .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-thumb::before,
        .dsh-persistent-pane .dsh-persistent-slider-shell .dsh-persistent-slider-dot {
          animation: none !important;
          transition: none !important;
        }
      }
    `;
    const PRIMARY_LABEL = 'var(--dsw-alias-label-primary, #e5e7eb)';
    const SECONDARY_LABEL = 'var(--dsw-alias-label-secondary, #9ca3af)';
    const TERTIARY_LABEL = 'var(--dsw-alias-label-tertiary, #9ca3af)';
    const SUCCESS_COLOR = 'var(--dsw-alias-state-success-primary, #22c55e)';
    const WARNING_COLOR = 'var(--dsw-alias-state-warn-label, #d97706)';

    const PERSISTENT_INPUT_CSS = `
      @property --dsh-pm-border-angle {
        syntax: '<angle>';
        inherits: false;
        initial-value: 0deg;
      }
      @keyframes dsh-pm-input-mint-drift {
        0% { background-position: 0% 50%; }
        50% { background-position: 100% 50%; }
        100% { background-position: 200% 50%; }
      }
      @keyframes dsh-pm-input-flow {
        0% { background-position: 0% 50%; }
        100% { background-position: 220% 50%; }
      }
      @keyframes dsh-pm-input-wave {
        0% { background-position: 120% 50%; }
        50% { background-position: 40% 50%; }
        100% { background-position: -40% 50%; }
      }
      @keyframes dsh-pm-input-orbit {
        to { --dsh-pm-border-angle: 360deg; }
      }
      @keyframes dsh-pm-input-nebula {
        0% { background-position: 0% 50%; filter: hue-rotate(0deg) saturate(1.06); }
        50% { background-position: 100% 50%; filter: hue-rotate(10deg) saturate(1.12); }
        100% { background-position: 200% 50%; filter: hue-rotate(0deg) saturate(1.06); }
      }
      @keyframes dsh-pm-input-shimmer {
        0% { background-position: 200% 50%; }
        100% { background-position: -160% 50%; }
      }
      @keyframes dsh-pm-input-ember {
        0% { background-position: 0% 50%; filter: hue-rotate(0deg) saturate(1.04); }
        50% { background-position: 100% 50%; filter: hue-rotate(-8deg) saturate(1.12); }
        100% { background-position: 200% 50%; filter: hue-rotate(0deg) saturate(1.04); }
      }
      @keyframes dsh-pm-input-solar {
        0% { background-position: 0% 50%; }
        100% { background-position: 200% 50%; }
      }
      @keyframes dsh-pm-input-prism {
        0% { background-position: 0% 50%; filter: hue-rotate(0deg) saturate(1.04); }
        50% { background-position: 130% 50%; filter: hue-rotate(180deg) saturate(1.14); }
        100% { background-position: 260% 50%; filter: hue-rotate(360deg) saturate(1.04); }
      }
      @keyframes dsh-pm-inf-draw {
        from { stroke-dashoffset: 100; }
        to { stroke-dashoffset: 0; }
      }
      @keyframes dsh-pm-inf-color {
        from { stroke: var(--dsh-pm-c2, #38bdf8); }
        to { stroke: var(--dsh-pm-c1, #94a3b8); }
      }

      .dsh-persistent-input-styles { display: none !important; }
      [data-composer-card][data-dsh-persistent-active="true"] {
        position: relative;
        --dsh-pm-c1: #94a3b8;
        --dsh-pm-c2: #64748b;
        --dsh-pm-c3: #e2e8f0;
        --dsh-pm-c-deep: #475569;
        --dsh-pm-border-bg: linear-gradient(120deg, var(--dsh-pm-c1), var(--dsh-pm-c2), var(--dsh-pm-c3), var(--dsh-pm-c1));
        --dsh-pm-border-size: 100% 100%;
        --dsh-pm-border-anim: none;
        --dsh-pm-border-dur: 0s;
        --dsh-pm-border-ease: linear;
      }
      [data-composer-card][data-dsh-persistent-active="true"]:not([class*="cardWorkspaceTrigger"])::before {
        content: '';
        position: absolute;
        inset: -1.5px;
        box-sizing: border-box;
        padding: 1.5px;
        border-radius: calc(var(--dsw-radius-panel, 16px) + 1.5px);
        pointer-events: none;
        z-index: 40;
        background: var(--dsh-pm-border-bg);
        background-size: var(--dsh-pm-border-size, 100% 100%);
        -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
        -webkit-mask-composite: xor;
        mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
        mask-composite: exclude;
        opacity: .92;
        animation: var(--dsh-pm-border-anim, none) var(--dsh-pm-border-dur, 0s) var(--dsh-pm-border-ease, linear) infinite;
      }

      [data-composer-card][data-dsh-persistent-active="true"][data-dsh-persistent-tier="1"],
      .dsh-persistent-corner-badge[data-level="1"] {
        --dsh-pm-c1: #34d399; --dsh-pm-c2: #2dd4bf; --dsh-pm-c3: #d1fae5; --dsh-pm-c-deep: #0f766e;
        --dsh-pm-border-bg: linear-gradient(115deg, var(--dsh-pm-c1), var(--dsh-pm-c2) 38%, var(--dsh-pm-c3) 62%, var(--dsh-pm-c2) 82%, var(--dsh-pm-c1));
        --dsh-pm-border-size: 200% 100%;
        --dsh-pm-border-anim: dsh-pm-input-mint-drift; --dsh-pm-border-dur: 5.6s; --dsh-pm-border-ease: ease-in-out;
      }
      [data-composer-card][data-dsh-persistent-active="true"][data-dsh-persistent-tier="2"],
      .dsh-persistent-corner-badge[data-level="2"] {
        --dsh-pm-c1: #38bdf8; --dsh-pm-c2: #22d3ee; --dsh-pm-c3: #e0f2fe; --dsh-pm-c-deep: #0e7490;
        --dsh-pm-border-bg: linear-gradient(115deg, var(--dsh-pm-c1), var(--dsh-pm-c2) 28%, var(--dsh-pm-c3) 46%, #ecfeff 54%, var(--dsh-pm-c2) 72%, var(--dsh-pm-c1));
        --dsh-pm-border-size: 220% 100%;
        --dsh-pm-border-anim: dsh-pm-input-flow; --dsh-pm-border-dur: 3.2s; --dsh-pm-border-ease: linear;
      }
      [data-composer-card][data-dsh-persistent-active="true"][data-dsh-persistent-tier="3"],
      .dsh-persistent-corner-badge[data-level="3"] {
        --dsh-pm-c1: #60a5fa; --dsh-pm-c2: #3b82f6; --dsh-pm-c3: #dbeafe; --dsh-pm-c-deep: #1d4ed8;
        --dsh-pm-border-bg: linear-gradient(115deg, var(--dsh-pm-c1), var(--dsh-pm-c2) 42%, var(--dsh-pm-c3) 58%, var(--dsh-pm-c2) 78%, var(--dsh-pm-c1));
        --dsh-pm-border-size: 180% 100%;
        --dsh-pm-border-anim: dsh-pm-input-wave; --dsh-pm-border-dur: 4.4s; --dsh-pm-border-ease: ease-in-out;
      }
      [data-composer-card][data-dsh-persistent-active="true"][data-dsh-persistent-tier="4"],
      .dsh-persistent-corner-badge[data-level="4"] {
        --dsh-pm-c1: #a78bfa; --dsh-pm-c2: #818cf8; --dsh-pm-c3: #ede9fe; --dsh-pm-c-deep: #4338ca;
        --dsh-pm-border-bg: conic-gradient(from var(--dsh-pm-border-angle, 0deg) at 50% 50%, var(--dsh-pm-c1), var(--dsh-pm-c2) 18%, var(--dsh-pm-c3) 32%, transparent 42%, var(--dsh-pm-c2) 58%, var(--dsh-pm-c1) 72%, var(--dsh-pm-c3) 84%, var(--dsh-pm-c1));
        --dsh-pm-border-size: 100% 100%;
        --dsh-pm-border-anim: dsh-pm-input-orbit; --dsh-pm-border-dur: 6.4s; --dsh-pm-border-ease: linear;
      }
      [data-composer-card][data-dsh-persistent-active="true"][data-dsh-persistent-tier="5"],
      .dsh-persistent-corner-badge[data-level="5"] {
        --dsh-pm-c1: #c084fc; --dsh-pm-c2: #a855f7; --dsh-pm-c3: #f5d0fe; --dsh-pm-c-deep: #6b21a8;
        --dsh-pm-border-bg: linear-gradient(120deg, var(--dsh-pm-c1), var(--dsh-pm-c2) 25%, var(--dsh-pm-c-deep) 45%, var(--dsh-pm-c3) 62%, var(--dsh-pm-c1) 80%, var(--dsh-pm-c2));
        --dsh-pm-border-size: 240% 100%;
        --dsh-pm-border-anim: dsh-pm-input-nebula; --dsh-pm-border-dur: 8.2s; --dsh-pm-border-ease: ease-in-out;
      }
      [data-composer-card][data-dsh-persistent-active="true"][data-dsh-persistent-tier="6"],
      .dsh-persistent-corner-badge[data-level="6"] {
        --dsh-pm-c1: #f472b6; --dsh-pm-c2: #ec4899; --dsh-pm-c3: #fce7f3; --dsh-pm-c-deep: #be185d;
        --dsh-pm-border-bg: linear-gradient(110deg, var(--dsh-pm-c1) 0%, var(--dsh-pm-c2) 25%, var(--dsh-pm-c3) 42%, #ffffff 48%, var(--dsh-pm-c3) 53%, var(--dsh-pm-c2) 68%, var(--dsh-pm-c1) 100%);
        --dsh-pm-border-size: 260% 100%;
        --dsh-pm-border-anim: dsh-pm-input-shimmer; --dsh-pm-border-dur: 2.8s; --dsh-pm-border-ease: ease-in-out;
      }
      [data-composer-card][data-dsh-persistent-active="true"][data-dsh-persistent-tier="7"],
      .dsh-persistent-corner-badge[data-level="7"] {
        --dsh-pm-c1: #fb923c; --dsh-pm-c2: #f97316; --dsh-pm-c3: #ffedd5; --dsh-pm-c-deep: #9a3412;
        --dsh-pm-border-bg: linear-gradient(115deg, var(--dsh-pm-c1), var(--dsh-pm-c2) 30%, var(--dsh-pm-c3) 52%, #fed7aa 60%, var(--dsh-pm-c2) 78%, var(--dsh-pm-c1));
        --dsh-pm-border-size: 180% 100%;
        --dsh-pm-border-anim: dsh-pm-input-ember; --dsh-pm-border-dur: 4.8s; --dsh-pm-border-ease: ease-in-out;
      }
      [data-composer-card][data-dsh-persistent-active="true"][data-dsh-persistent-tier="8"],
      .dsh-persistent-corner-badge[data-level="8"] {
        --dsh-pm-c1: #facc15; --dsh-pm-c2: #f59e0b; --dsh-pm-c3: #fef9c3; --dsh-pm-c-deep: #b45309;
        --dsh-pm-border-bg: linear-gradient(115deg, #d97706, #f59e0b 14%, #fde68a 28%, #fffbeb 38%, #facc15 48%, #f59e0b 62%, #d97706 76%, #f59e0b 88%, #d97706);
        --dsh-pm-border-size: 200% 100%;
        --dsh-pm-border-anim: dsh-pm-input-solar; --dsh-pm-border-dur: 4.6s; --dsh-pm-border-ease: linear;
      }
      [data-composer-card][data-dsh-persistent-active="true"][data-dsh-persistent-tier="9"],
      .dsh-persistent-corner-badge[data-level="9"] {
        --dsh-pm-c1: #e879f9; --dsh-pm-c2: #38bdf8; --dsh-pm-c3: #fef3c7; --dsh-pm-c-deep: #7c3aed;
        --dsh-pm-border-bg: linear-gradient(90deg, #ff4d8d, #ffb347, #ffe66d, #4ade80, #38bdf8, #818cf8, #e879f9, #ff4d8d);
        --dsh-pm-border-size: 260% 100%;
        --dsh-pm-border-anim: dsh-pm-input-prism; --dsh-pm-border-dur: 5.2s; --dsh-pm-border-ease: linear;
      }

      .dsh-persistent-corner-badge {
        position: relative;
        right: auto;
        bottom: auto;
        flex: none;
        order: -1;
        width: 18px;
        height: 24px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        z-index: auto;
        pointer-events: none;
        user-select: none;
        -webkit-user-select: none;
        padding: 0;
        margin: 0 -6px;
        color: var(--dsh-pm-c2, #38bdf8);
        background: transparent;
        border: 0;
        box-shadow: none;
      }
      @container (max-width: 560px) {
        .dsh-persistent-corner-badge {
          margin-left: -3px;
          margin-right: -3px;
        }
      }
      .dsh-persistent-infinity {
        display: block;
        width: 18px;
        height: 11px;
        overflow: visible;
      }
      .dsh-persistent-infinity-path {
        fill: none;
        stroke: var(--dsh-pm-c2, #38bdf8);
        stroke-width: 2.1;
        stroke-linecap: round;
        stroke-linejoin: round;
        stroke-dasharray: 100;
        stroke-dashoffset: 0;
        animation:
          dsh-pm-inf-draw 1.3s cubic-bezier(.4, 0, .2, 1) both,
          dsh-pm-inf-color 4.6s ease-in-out 1.3s infinite alternate;
      }
      .dsh-persistent-corner-badge[data-paused="true"] {
        opacity: .64;
      }
      .dsh-persistent-corner-badge[data-paused="true"] .dsh-persistent-infinity-path {
        animation-play-state: paused !important;
        stroke-dashoffset: 0 !important;
      }
      @media (prefers-color-scheme: light) {
        [data-composer-card][data-dsh-persistent-active="true"]:not([class*="cardWorkspaceTrigger"])::before {
          opacity: .88;
        }
      }
      @media (prefers-color-scheme: dark) {
        [data-composer-card][data-dsh-persistent-active="true"]:not([class*="cardWorkspaceTrigger"])::before {
          opacity: .95;
        }
      }
      [data-composer-card][data-dsh-persistent-active="true"][data-dsh-persistent-paused="true"]::before {
        animation-play-state: paused !important;
        opacity: .55;
        filter: saturate(.72);
      }
      @media (prefers-reduced-motion: reduce) {
        [data-composer-card][data-dsh-persistent-active="true"]::before,
        .dsh-persistent-infinity-path {
          animation: none !important;
          transition: none !important;
        }
        [data-composer-card][data-dsh-persistent-active="true"]::before {
          opacity: .92 !important;
          filter: none !important;
        }
        .dsh-persistent-infinity-path {
          stroke: var(--dsh-pm-c2, #38bdf8) !important;
          stroke-dashoffset: 0 !important;
        }
      }
    `;

    const PERSISTENT_REMINDER_CSS = `
      @keyframes dsh-pm-reminder-in {
        from { opacity: 0; transform: translate3d(0, -5px, 0); }
        to { opacity: 1; transform: translate3d(0, 0, 0); }
      }
      @keyframes dsh-pm-reminder-fade-in {
        from { opacity: 0; }
        to { opacity: 1; }
      }
      @keyframes dsh-pm-reminder-out {
        from { opacity: 1; }
        to { opacity: 0; }
      }
      .dsh-persistent-reminder-layer {
        position: fixed;
        top: 96px;
        left: 0;
        right: 0;
        z-index: 1090;
        display: flex;
        justify-content: center;
        box-sizing: border-box;
        padding: 0 20px;
        pointer-events: none;
      }
      .dsh-persistent-reminder {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        box-sizing: border-box;
        max-width: min(460px, calc(100vw - 40px));
        padding: 8px 15px 8px 12px;
        border: 1px solid rgba(255, 255, 255, .09);
        border-radius: 999px;
        background: var(--dsw-alias-toast-bg, rgba(31, 41, 55, .96));
        color: var(--dsw-alias-toast-label, #f8fafc);
        box-shadow: var(--dsw-shadow-lv3, 0 10px 30px rgba(2, 6, 23, .24));
        font-family: inherit;
        font-size: 13px;
        font-weight: 500;
        line-height: 20px;
        letter-spacing: .01em;
        white-space: nowrap;
        overflow: hidden;
        pointer-events: auto;
        cursor: pointer;
        user-select: none;
        -webkit-user-select: none;
        -webkit-tap-highlight-color: transparent;
        animation:
          dsh-pm-reminder-in ${REMINDER_FADE_IN_MS}ms cubic-bezier(.2, .8, .2, 1) both,
          dsh-pm-reminder-out ${REMINDER_FADE_OUT_MS}ms ease ${REMINDER_HOLD_MS}ms forwards;
      }
      .dsh-persistent-reminder[data-hovered="true"] {
        animation-play-state: paused;
      }
      .dsh-persistent-reminder-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: none;
        min-width: 20px;
        height: 20px;
        color: var(--dsh-pm-reminder-accent, #94a3b8);
        font-size: 21px;
        font-weight: 600;
        line-height: 1;
      }
      .dsh-persistent-reminder[data-tone="error"] .dsh-persistent-reminder-icon {
        color: #fca5a5;
      }
      .dsh-persistent-reminder-text {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .dsh-persistent-reminder-live {
        position: absolute;
        width: 1px;
        height: 1px;
        margin: -1px;
        padding: 0;
        overflow: hidden;
        clip: rect(0 0 0 0);
        clip-path: inset(50%);
        white-space: nowrap;
        border: 0;
        pointer-events: none;
      }
      @media (prefers-reduced-motion: reduce) {
        .dsh-persistent-reminder {
          animation-name: dsh-pm-reminder-fade-in, dsh-pm-reminder-out;
        }
      }
      @media (forced-colors: active) {
        .dsh-persistent-reminder {
          background: Canvas;
          color: CanvasText;
          border-color: CanvasText;
          box-shadow: none;
          forced-color-adjust: auto;
        }
        .dsh-persistent-reminder-icon,
        .dsh-persistent-reminder[data-tone="error"] .dsh-persistent-reminder-icon {
          color: CanvasText;
        }
      }
    `;

    const MESSAGES = {
      zh: {
        menuTitle: 'Persistent 模式',
        off: 'Off',
        on: 'On',
        paused: 'Paused',
        description: '拖动预算滑块开启或调整预算；激活期间守护当前模型最高可用推理档，关闭或完成后恢复此前档位；可随时暂停或继续；可能显著增加 token 用量。',
        timeLeft: '剩余时间',
        rounds: '轮次',
        budget: '预算',
        budgetSliderAria: '预算滑块',
        pause: '暂停',
        resume: '继续',
        pauseAria: '暂停 Persistent 模式',
        resumeAria: '继续 Persistent 模式',
        updating: '正在更新 Persistent 模式…',
        updateFailed: 'Persistent 模式更新失败',
        permissionUnknown: '未知',
        permissionNote: value => `当前权限：${value} · Persistent 不改变权限与审批设置`,
        reminderOn: label => `Persistent 已开启 · 预算 ${label}`,
        reminderBudget: label => `预算已调整为 ${label}`,
        reminderOff: 'Persistent 已关闭',
        reminderPaused: 'Persistent 已暂停',
        reminderResumed: 'Persistent 已继续',
      },
      en: {
        menuTitle: 'Persistent mode',
        off: 'Off',
        on: 'On',
        paused: 'Paused',
        description: 'Drag the budget slider to start Persistent or adjust the current budget. While active, it guards the highest available reasoning effort for the current model and restores the previous effort when turned off or completed; you can pause or resume at any time. This may significantly increase token usage.',
        timeLeft: 'Time left',
        rounds: 'Rounds',
        budget: 'Budget',
        budgetSliderAria: 'Budget slider',
        pause: 'Pause',
        resume: 'Resume',
        pauseAria: 'Pause Persistent mode',
        resumeAria: 'Resume Persistent mode',
        updating: 'Updating Persistent mode…',
        updateFailed: 'Failed to update Persistent mode',
        permissionUnknown: 'Unknown',
        permissionNote: value => `Current permissions: ${value} · Persistent does not change permissions or approval settings`,
        reminderOn: label => `Persistent on · Budget ${label}`,
        reminderBudget: label => `Budget updated to ${label}`,
        reminderOff: 'Persistent off',
        reminderPaused: 'Persistent paused',
        reminderResumed: 'Persistent resumed',
      },
    };
    let hostContext = null;

    function normalizeLanguage(tag) {
      if (typeof tag !== 'string') return null;
      const value = tag.toLowerCase();
      if (/^zh(?:[-_]|$)/.test(value)) return 'zh';
      if (/^en(?:[-_]|$)/.test(value)) return 'en';
      return null;
    }

    function currentLanguage() {
      let language = null;
      try {
        let localeService;
        if (hostContext && typeof hostContext.get === 'function') {
          localeService = hostContext.get('locale');
        }
        if (localeService === undefined && hostContext) localeService = hostContext.locale;
        if (localeService) {
          const snapshot = typeof localeService.getSnapshot === 'function'
            ? localeService.getSnapshot()
            : localeService.getLocale?.();
          language = normalizeLanguage(snapshot?.active);
        }
      } catch {
        language = null;
      }
      if (language === null) {
        try {
          if (typeof navigator !== 'undefined') {
            const tags = [];
            if (Array.isArray(navigator.languages)) tags.push(...navigator.languages);
            if (typeof navigator.language === 'string') tags.push(navigator.language);
            for (const tag of tags) {
              const detected = normalizeLanguage(tag);
              if (detected !== null) {
                language = detected;
                break;
              }
            }
          }
        } catch {
          language = null;
        }
      }
      return language ?? 'zh';
    }

    function currentStrings() {
      return MESSAGES[currentLanguage()];
    }

    // Runtime mode state for UI-origin controls. Those controls use the
    // owner-only HTTP route and therefore append no session command records;
    // this cache mirrors the Host runtime and falls back to the log-derived
    // projection on runtimes that do not expose the route.
    const hostModes = new Map();
    const hostModeListeners = new Set();
    const hostModeRequests = new Map();
    const hostModeTimers = new Map();
    let hostModeSyncStopped = false;

    function normalizeHostMode(value) {
      if (!value || typeof value !== 'object' || typeof value.active !== 'boolean') return undefined;
      if (!value.active) {
        return { active: false, paused: false, deadlineAt: null, startedAt: null, budgetMs: null };
      }
      const finite = candidate => (typeof candidate === 'number' && Number.isFinite(candidate) ? candidate : null);
      return {
        active: true,
        paused: value.paused === true,
        deadlineAt: finite(value.deadlineAt),
        startedAt: finite(value.startedAt),
        budgetMs: finite(value.budgetMs),
      };
    }

    function projectionSignature(value) {
      if (!value || typeof value !== 'object' || typeof value.active !== 'boolean') return 'undefined';
      return JSON.stringify([
        value.active,
        value.paused === true,
        value.deadlineAt ?? null,
        value.startedAt ?? null,
        value.budgetMs ?? null,
      ]);
    }

    function projectionModeOf(ctx, sessionId) {
      try {
        return ctx?.sessions?.list?.getSnapshot?.()?.projectionsBySession?.[sessionId]?.values?.persistentMode;
      } catch {
        return undefined;
      }
    }

    function publishHostMode(sessionId) {
      for (const listener of [...hostModeListeners]) {
        try {
          listener(sessionId);
        } catch {
          // A subscriber failure must never break status publication.
        }
      }
    }

    function subscribeHostMode(listener) {
      if (typeof listener !== 'function') return () => {};
      hostModeListeners.add(listener);
      return () => {
        hostModeListeners.delete(listener);
      };
    }

    function resolveHostMode(ctx, sessionId, projection) {
      const entry = hostModes.get(sessionId);
      if (!entry) return undefined;
      const currentProjection = arguments.length >= 3 ? projection : projectionModeOf(ctx, sessionId);
      const normalizedProjection = normalizeHostMode(currentProjection);
      if (normalizedProjection !== undefined
        && projectionSignature(currentProjection) !== entry.projectionBaseline) {
        // A newer log-derived value (manual slash command or goal lifecycle)
        // outranks this cache until the next Host poll refreshes it.
        return normalizedProjection;
      }
      return entry.mode;
    }

    function clearHostModeTimer(sessionId) {
      const timer = hostModeTimers.get(sessionId);
      if (timer !== undefined) {
        clearTimeout(timer);
        hostModeTimers.delete(sessionId);
      }
    }

    function scheduleHostModeRefresh(ctx, sessionId, delay = MODE_REFRESH_MS) {
      if (hostModeSyncStopped) return;
      clearHostModeTimer(sessionId);
      const timer = setTimeout(() => {
        hostModeTimers.delete(sessionId);
        void refreshHostMode(ctx, sessionId);
      }, delay);
      if (timer && typeof timer.unref === 'function') timer.unref();
      hostModeTimers.set(sessionId, timer);
    }

    function setHostModeRecord(ctx, sessionId, mode) {
      const normalized = normalizeHostMode(mode);
      if (normalized === undefined) return false;
      hostModes.set(sessionId, {
        mode: normalized,
        projectionBaseline: projectionSignature(projectionModeOf(ctx, sessionId)),
      });
      publishHostMode(sessionId);
      return true;
    }

    function applyHostMode(ctx, sessionId, mode) {
      if (!setHostModeRecord(ctx, sessionId, mode)) return false;
      if (hostModes.get(sessionId)?.mode.active === true) scheduleHostModeRefresh(ctx, sessionId);
      else clearHostModeTimer(sessionId);
      return true;
    }

    function controlFetch(ctx) {
      // Cordis contexts throw on reading a service they did not inject.
      // `fetch` is an optional test seam, never a declared Host service, so
      // probe it defensively and otherwise use the browser's global fetch.
      try {
        const injected = ctx && ctx.fetch;
        if (typeof injected === 'function') return injected.bind(ctx);
      } catch {
        // Expected on real Cordis contexts; fall through to window.fetch.
      }
      try {
        if (typeof window !== 'undefined' && typeof window.fetch === 'function') {
          return window.fetch.bind(window);
        }
      } catch {
        // Fall through to the legacy command transport.
      }
      return null;
    }

    function controlRequestForLine(line) {
      if (line === DISABLE_COMMAND) return { action: 'off' };
      if (line === PAUSE_COMMAND) return { action: 'pause' };
      if (line === RESUME_COMMAND) return { action: 'resume' };
      const budgetMatch = /^\/persistent budget (\S+)$/.exec(line);
      if (budgetMatch) return { action: 'budget', budget: budgetMatch[1] };
      const onMatch = /^\/persistent on(?: (\S+))?$/.exec(line);
      if (onMatch) return onMatch[1] === undefined ? { action: 'on' } : { action: 'on', budget: onMatch[1] };
      return null;
    }

    async function readControlJson(response) {
      if (!response || typeof response.json !== 'function') return undefined;
      try {
        return await response.json();
      } catch {
        return undefined;
      }
    }

    function transportFailure(response, body) {
      const status = response && typeof response.status === 'number' ? response.status : 0;
      const message = body?.error?.message
        || (status ? `Persistent control failed (HTTP ${status})` : 'Persistent control request failed');
      return { ok: false, error: { message } };
    }

    async function refreshHostMode(ctx, sessionId) {
      if (hostModeSyncStopped) return { ok: false, skipped: true };
      const fetchFn = controlFetch(ctx);
      if (!fetchFn) return { ok: false, skipped: true };
      const existing = hostModeRequests.get(sessionId);
      if (existing) return await existing;
      const task = (async () => {
        try {
          const response = await fetchFn(`${CONTROL_ROUTE}?sessionId=${encodeURIComponent(sessionId)}`, {
            method: 'GET',
            headers: { accept: 'application/json' },
          });
          const body = await readControlJson(response);
          if (!response.ok || body?.ok !== true || body.mode === undefined) {
            return transportFailure(response, body);
          }
          applyHostMode(ctx, sessionId, body.mode);
          return { ok: true };
        } catch (error) {
          return { ok: false, error: { message: error instanceof Error ? error.message : String(error) } };
        }
      })();
      hostModeRequests.set(sessionId, task);
      try {
        const result = await task;
        if (!result.ok && !hostModeSyncStopped && hostModes.get(sessionId)?.mode.active === true) {
          scheduleHostModeRefresh(ctx, sessionId);
        }
        return result;
      } finally {
        if (hostModeRequests.get(sessionId) === task) hostModeRequests.delete(sessionId);
      }
    }

    function hydrateHostMode(ctx, sessionId) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return Promise.resolve({ ok: false, skipped: true });
      return refreshHostMode(ctx, sessionId);
    }

    async function fetchPersistentControl(ctx, sessionId, line) {
      const fetchFn = controlFetch(ctx);
      if (!fetchFn) return null;
      const payload = controlRequestForLine(line);
      if (!payload) return null;
      try {
        const response = await fetchFn(CONTROL_ROUTE, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ sessionId, ...payload }),
        });
        const body = await readControlJson(response);
        if (!response.ok || body?.ok !== true) return transportFailure(response, body);
        if (body.mode !== undefined) applyHostMode(ctx, sessionId, body.mode);
        return { ok: true, value: { result: body.result } };
      } catch (error) {
        return { ok: false, error: { message: error instanceof Error ? error.message : String(error) } };
      }
    }

    function stopHostModeSync() {
      hostModeSyncStopped = true;
      for (const timer of hostModeTimers.values()) clearTimeout(timer);
      hostModeTimers.clear();
    }

    function useHostPersistentMode(sessionId, useProjection) {
      const projection = useProjection('persistentMode');
      const [, setVersion] = useState(0);
      useEffect(() => subscribeHostMode((changed) => {
        if (changed === sessionId) setVersion(value => value + 1);
      }), [sessionId]);
      useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId.length === 0) return;
        void hydrateHostMode(hostContext, sessionId);
      }, [sessionId]);
      const resolved = resolveHostMode(hostContext, sessionId, projection);
      return resolved !== undefined ? resolved : projection;
    }

    const reminderListeners = new Set();
    let reminderSequence = 0;
    let reminderEntry = null;
    let activeSessionId = null;

    function publishReminder() {
      for (const listener of [...reminderListeners]) {
        try {
          listener();
        } catch {
          // A subscriber failure must never break a Persistent action.
        }
      }
    }

    const reminderStore = {
      getSnapshot() {
        return reminderEntry;
      },
      subscribe(listener) {
        if (typeof listener !== 'function') return () => {};
        reminderListeners.add(listener);
        return () => {
          reminderListeners.delete(listener);
        };
      },
      show({ text, tier = 0, tone = 'info', sessionId } = {}) {
        if (activeSessionId !== null && typeof sessionId === 'string' && sessionId !== activeSessionId) {
          return null;
        }
        reminderSequence += 1;
        reminderEntry = {
          id: reminderSequence,
          text: typeof text === 'string' ? text : '',
          tier: Number.isInteger(tier) && tier >= 0 && tier <= BUDGET_OPTIONS.length ? tier : 0,
          tone: tone === 'error' ? 'error' : 'info',
          sessionId: typeof sessionId === 'string' ? sessionId : activeSessionId,
        };
        publishReminder();
        return reminderEntry.id;
      },
      dismiss(id) {
        if (id !== undefined && reminderEntry?.id !== id) return false;
        if (reminderEntry === null) return false;
        reminderEntry = null;
        publishReminder();
        return true;
      },
    };

    function noteActiveSession(sessionId) {
      if (typeof sessionId !== 'string' || sessionId.length === 0 || activeSessionId === sessionId) return;
      activeSessionId = sessionId;
      if (reminderEntry !== null && reminderEntry.sessionId !== sessionId) {
        reminderEntry = null;
        publishReminder();
      }
    }

    function showPersistentReminder(action, tier = 0, sessionId = activeSessionId) {
      const language = currentLanguage();
      const strings = MESSAGES[language];
      const validTier = Number.isInteger(tier) && tier >= 1 && tier <= BUDGET_OPTIONS.length ? tier : 0;
      const option = validTier === 0 ? null : BUDGET_OPTIONS[validTier - 1];
      const label = option === null ? '' : (language === 'zh' ? option.zh : option.en);
      let text;
      switch (action) {
        case 'on':
          text = strings.reminderOn(label);
          break;
        case 'budget':
          text = strings.reminderBudget(label);
          break;
        case 'off':
          text = strings.reminderOff;
          break;
        case 'paused':
          text = strings.reminderPaused;
          break;
        case 'resumed':
          text = strings.reminderResumed;
          break;
        default:
          return null;
      }
      const id = reminderStore.show({
        text,
        tier: action === 'off' ? 0 : validTier,
        tone: 'info',
        sessionId,
      });
      if (id === null) return null;
      return { id, text };
    }

    function clearPersistentReminder(sessionId) {
      if (sessionId !== undefined && reminderEntry !== null && reminderEntry.sessionId !== sessionId) return false;
      reminderStore.dismiss();
      return true;
    }

    function reminderAccent(tier, tone) {
      if (tone === 'error') return '#fca5a5';
      return REMINDER_ACCENTS[tier] ?? REMINDER_ACCENTS[0];
    }

    function formatBudgetMs(ms, language) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) {
        return language === 'zh' ? '未知' : 'Unknown';
      }
      let remaining = Math.round(ms / 1000) * 1000;
      const units = [
        { ms: 24 * 60 * 60 * 1000, zh: '天', en: 'd' },
        { ms: 60 * 60 * 1000, zh: '小时', en: 'h' },
        { ms: 60 * 1000, zh: '分钟', en: 'm' },
        { ms: 1000, zh: '秒', en: 's' },
      ];
      const parts = [];
      for (const unit of units) {
        const count = Math.floor(remaining / unit.ms);
        if (count <= 0) continue;
        parts.push(language === 'zh' ? `${count} ${unit.zh}` : `${count}${unit.en}`);
        remaining -= count * unit.ms;
      }
      if (parts.length === 0) return language === 'zh' ? '0 秒' : '0s';
      return parts.join(' ');
    }

    function formatCountdown(remainingMs) {
      const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
      const hours = Math.floor(totalSeconds / 3600);
      const minutes = Math.floor((totalSeconds % 3600) / 60);
      const seconds = totalSeconds % 60;
      const pad = value => String(value).padStart(2, '0');
      return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
    }

    function readGoalRounds(goal) {
      if (goal === undefined || goal === null || typeof goal !== 'object') return null;
      const nested = goal.goal !== null && typeof goal.goal === 'object' ? goal.goal : goal;
      const used = typeof goal.roundsStarted === 'number' ? goal.roundsStarted : nested.roundsStarted;
      const limit = typeof nested.maxGoalRounds === 'number' ? nested.maxGoalRounds : goal.maxGoalRounds;
      if (!Number.isFinite(used) || !Number.isFinite(limit)) return null;
      return { used, limit };
    }

    function nearestBudgetIndex(ms) {
      let nearestIndex = 1;
      let nearestDiff = Number.POSITIVE_INFINITY;
      for (let index = 0; index < BUDGET_OPTIONS.length; index += 1) {
        const diff = Math.abs(BUDGET_OPTIONS[index].ms - ms);
        if (diff === 0) return { index: index + 1, isCustom: false };
        if (diff < nearestDiff) {
          nearestDiff = diff;
          nearestIndex = index + 1;
        }
      }
      return { index: nearestIndex, isCustom: true };
    }

    function budgetStateFromMode(mode, active) {
      if (!active) return { index: 0, isCustom: false, budgetMs: null, key: 'inactive' };
      const ms = mode?.budgetMs;
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) {
        return { index: DEFAULT_BUDGET_INDEX, isCustom: false, budgetMs: null, key: 'active:default' };
      }
      const match = nearestBudgetIndex(ms);
      return {
        index: match.index,
        isCustom: match.isCustom,
        budgetMs: ms,
        key: `active:${ms}`,
      };
    }

    function normalizeBudget(value) {
      return BUDGETS.includes(value) ? value : DEFAULT_BUDGET;
    }

    function enableCommandFor(budget) {
      return `/persistent on ${normalizeBudget(budget)}`;
    }

    const effortBaselines = new Map();
    const enablingSessions = new Set();

    function highestEffortOf(model) {
      const efforts = (model?.reasoning?.efforts ?? []).filter(e => e.id !== 'off');
      return efforts.find(e => e.id === 'max') ?? efforts[efforts.length - 1];
    }

    function modelOf(state, current) {
      for (const group of state?.groups ?? []) {
        if (group.id !== current.provider) continue;
        const model = (group.models ?? []).find(e => e.id === current.model);
        if (model) return model;
      }
      return undefined;
    }

    function baselineOf(current) {
      const baseline = { provider: current.provider, model: current.model };
      if (current.reasoningEffort !== undefined) baseline.reasoningEffort = current.reasoningEffort;
      return baseline;
    }

    function selectionFromBaseline(baseline) {
      const selection = { provider: baseline.provider, model: baseline.model };
      if (baseline.reasoningEffort !== undefined) selection.reasoningEffort = baseline.reasoningEffort;
      return selection;
    }

    function PersistentSummary(props) {
      const { useProjection, locked, openPane, sessionId } = props;
      const mode = useHostPersistentMode(sessionId, useProjection);
      if (mode === undefined || mode === null || typeof mode.active !== 'boolean') return null;
      const strings = currentStrings();
      const active = mode.active;
      const paused = active && mode.paused === true;
      const statusLabel = !active ? strings.off : (paused ? strings.paused : strings.on);
      const disabled = Boolean(locked);

      return h('button', {
        type: 'button',
        role: 'menuitem',
        className: 'dsh-persistent-summary',
        'data-model-menu-pane': PANE_KEY,
        disabled,
        'aria-label': `${strings.menuTitle} ${statusLabel}`,
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          boxSizing: 'border-box',
          width: '100%',
          height: '34px',
          padding: '0 8px',
          border: '0',
          borderRadius: 'var(--dsw-radius-md, 8px)',
          background: 'transparent',
          color: PRIMARY_LABEL,
          fontFamily: 'inherit',
          fontSize: '13px',
          fontWeight: 400,
          lineHeight: '20px',
          textAlign: 'start',
          cursor: disabled ? 'default' : 'pointer',
          opacity: disabled ? '0.5' : '1',
        },
        onClick: () => {
          openPane({ key: PANE_KEY, title: strings.menuTitle });
        },
      },
      h('span', {
        className: 'dsh-persistent-summary-label',
        style: {
          flex: '1',
          minWidth: 0,
          overflow: 'hidden',
          whiteSpace: 'nowrap',
          textOverflow: 'ellipsis',
        },
      }, strings.menuTitle),
      h('span', {
        className: 'dsh-persistent-summary-state',
        style: {
          flex: 'none',
          color: TERTIARY_LABEL,
          fontSize: '13px',
          lineHeight: '20px',
        },
      }, statusLabel),
      h('span', {
        className: 'dsh-persistent-summary-chevron',
        'aria-hidden': true,
        style: {
          flex: 'none',
          color: TERTIARY_LABEL,
          fontSize: '12px',
          lineHeight: '12px',
        },
      }, '›'));
    }

    function PersistentInputBadge(props) {
      const { useProjection, sessionId } = props;
      const mode = useHostPersistentMode(sessionId, useProjection);
      const badgeRef = useRef(null);
      const active = mode !== undefined && mode !== null && mode.active === true;
      const paused = active && mode.paused === true;
      const budget = active ? budgetStateFromMode(mode, true) : null;
      const tier = active ? budget.index : 0;
      const language = currentLanguage();
      const strings = MESSAGES[language];
      let budgetLabel = '';
      if (active) {
        const ms = typeof mode.budgetMs === 'number' && Number.isFinite(mode.budgetMs) && mode.budgetMs > 0
          ? mode.budgetMs
          : null;
        if (ms !== null) {
          const exact = !budget.isCustom ? BUDGET_OPTIONS[tier - 1] : null;
          budgetLabel = exact ? (language === 'zh' ? exact.zh : exact.en) : formatBudgetMs(ms, language);
        } else {
          const fallback = BUDGET_OPTIONS[Math.max(0, tier - 1)] ?? BUDGET_OPTIONS[DEFAULT_BUDGET_INDEX - 1];
          budgetLabel = language === 'zh' ? fallback.zh : fallback.en;
        }
      }
      const stateLabel = paused ? strings.paused : strings.on;
      const ariaLabel = active ? `${strings.menuTitle} ${stateLabel} · ${strings.budget} ${budgetLabel}` : '';

      useEffect(() => {
        const node = badgeRef.current;
        const card = node && typeof node.closest === 'function' ? node.closest('[data-composer-card]') : null;
        if (!active || !card) return undefined;
        card.setAttribute('data-dsh-persistent-active', 'true');
        card.setAttribute('data-dsh-persistent-tier', String(tier));
        if (paused) card.setAttribute('data-dsh-persistent-paused', 'true');
        else card.removeAttribute('data-dsh-persistent-paused');
        return () => {
          card.removeAttribute('data-dsh-persistent-active');
          card.removeAttribute('data-dsh-persistent-tier');
          card.removeAttribute('data-dsh-persistent-paused');
        };
      }, [active, tier, paused, sessionId]);

      useEffect(() => {
        noteActiveSession(sessionId);
      }, [sessionId]);

      if (!active) return null;

      return h(React.Fragment, null,
        h('style', {
          className: 'dsh-persistent-input-styles',
        }, PERSISTENT_INPUT_CSS),
        h('span', {
          ref: badgeRef,
          className: 'dsh-persistent-corner-badge',
          'data-level': String(tier),
          'data-paused': paused ? 'true' : 'false',
          role: 'img',
          'aria-label': ariaLabel,
          title: ariaLabel,
        },
        h('svg', {
          key: tier,
          className: 'dsh-persistent-infinity',
          viewBox: '2 6 20 12',
          width: 18,
          height: 11,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 2.1,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          focusable: 'false',
        },
        h('path', {
          key: tier,
          className: 'dsh-persistent-infinity-path',
          d: INFINITY_PATH,
          pathLength: 100,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 2.1,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }))));
    }

    function PersistentReminderOverlay() {
      const [entry, setEntry] = useState(() => reminderStore.getSnapshot());
      const [hovered, setHovered] = useState(false);
      const remainingRef = useRef(REMINDER_LIFETIME_MS);
      useEffect(() => reminderStore.subscribe(() => {
        setEntry(reminderStore.getSnapshot());
      }), []);
      const entryId = entry?.id ?? null;
      useEffect(() => {
        remainingRef.current = REMINDER_LIFETIME_MS;
        setHovered(false);
      }, [entryId]);
      useEffect(() => {
        if (entryId === null || hovered) return undefined;
        const startedAt = Date.now();
        const timer = setTimeout(() => {
          reminderStore.dismiss(entryId);
        }, remainingRef.current);
        return () => {
          clearTimeout(timer);
          const elapsed = Math.max(0, Date.now() - startedAt);
          remainingRef.current = Math.max(0, remainingRef.current - elapsed);
        };
      }, [entryId, hovered]);
      const liveText = entry === null ? '' : entry.text;
      const alert = entry?.tone === 'error';
      const live = h('div', {
        className: 'dsh-persistent-reminder-live',
        role: alert ? 'alert' : 'status',
        'aria-live': alert ? 'assertive' : 'polite',
        'aria-atomic': 'true',
      }, liveText);
      if (entry === null) {
        return h(React.Fragment, null,
          h('style', { className: 'dsh-persistent-reminder-styles' }, PERSISTENT_REMINDER_CSS),
          live);
      }
      const accent = reminderAccent(entry.tier, entry.tone);
      return h(React.Fragment, null,
        h('style', {
          className: 'dsh-persistent-reminder-styles',
        }, PERSISTENT_REMINDER_CSS),
        live,
        h('div', {
          key: entry.id,
          className: 'dsh-persistent-reminder-layer',
          'data-tier': String(entry.tier),
          'data-tone': entry.tone,
          style: {
            '--dsh-pm-reminder-accent': accent,
          },
        },
        h('div', {
          className: 'dsh-persistent-reminder',
          'data-tone': entry.tone,
          'data-hovered': hovered ? 'true' : 'false',
          'aria-hidden': 'true',
          onClick: () => {
            reminderStore.dismiss(entry.id);
          },
          onMouseEnter: () => {
            setHovered(true);
          },
          onMouseLeave: () => {
            setHovered(false);
          },
        },
        h('span', {
          className: 'dsh-persistent-reminder-icon',
          'aria-hidden': true,
        }, alert ? '!' : '∞'),
        h('span', {
          className: 'dsh-persistent-reminder-text',
        }, entry.text))));
    }

    function PersistentPane(props) {
      const {
        useProjection,
        sessionId,
        locked,
        dismiss,
        reportFailure,
        setPersistent,
        pausePersistent,
        resumePersistent,
        updatePersistentBudget,
      } = props;
      const mode = useHostPersistentMode(sessionId, useProjection);
      const permissions = useProjection('permissions');
      const goal = useProjection('goal');
      const modeReady = mode !== undefined && mode !== null && typeof mode.active === 'boolean';
      const active = modeReady ? mode.active : false;
      const paused = active && mode.paused === true;
      const language = currentLanguage();
      const strings = MESSAGES[language];
      const fallbackError = strings.updateFailed;
      const modeBudgetMs = modeReady && typeof mode.budgetMs === 'number' && Number.isFinite(mode.budgetMs)
        ? mode.budgetMs
        : null;
      const currentBudget = budgetStateFromMode(modeReady ? mode : null, active);
      const [pending, setPending] = useState(false);
      const [error, setError] = useState(null);
      const [draftRaw, setDraftRaw] = useState(currentBudget.index);
      const [isCustom, setIsCustom] = useState(currentBudget.isCustom);
      const [now, setNow] = useState(() => Date.now());
      const inFlightRef = useRef(false);
      const rawRef = useRef(currentBudget.index);
      const lastInputRawRef = useRef(null);
      const latestIndexRef = useRef(currentBudget.index);
      const dirtyRef = useRef(false);
      const draggingRef = useRef(false);
      const snapTimerRef = useRef(null);
      const lastSyncedKeyRef = useRef(currentBudget.key);
      const currentBudgetRef = useRef(currentBudget);
      currentBudgetRef.current = currentBudget;
      const commitRef = useRef(null);
      const descriptionId = useId();
      const errorId = useId();
      const deadlineAt = modeReady && typeof mode.deadlineAt === 'number' && Number.isFinite(mode.deadlineAt)
        ? mode.deadlineAt
        : null;
      const running = active && !paused;
      const disabled = pending || Boolean(locked);

      const clearSnapTimer = useCallback(() => {
        if (snapTimerRef.current !== null) {
          clearTimeout(snapTimerRef.current);
          snapTimerRef.current = null;
        }
      }, [snapTimerRef]);

      const scheduleSnap = useCallback(() => {
        snapTimerRef.current = setTimeout(() => {
          snapTimerRef.current = null;
          if (!draggingRef.current || !dirtyRef.current) return;
          const snapped = Math.round(rawRef.current);
          rawRef.current = snapped;
          latestIndexRef.current = snapped;
          setDraftRaw(snapped);
        }, SNAP_DELAY_MS);
      }, [draggingRef, dirtyRef, latestIndexRef, rawRef, snapTimerRef]);

      useEffect(() => {
        if (!running || deadlineAt === null) return undefined;
        setNow(Date.now());
        const timer = setInterval(() => {
          setNow(Date.now());
        }, 1000);
        return () => {
          clearInterval(timer);
        };
      }, [running, deadlineAt]);

      useEffect(() => {
        if (!modeReady) return;
        if (draggingRef.current || pending || inFlightRef.current) return;
        if (lastSyncedKeyRef.current === currentBudget.key) return;
        clearSnapTimer();
        lastSyncedKeyRef.current = currentBudget.key;
        dirtyRef.current = false;
        draggingRef.current = false;
        rawRef.current = currentBudget.index;
        lastInputRawRef.current = null;
        latestIndexRef.current = currentBudget.index;
        setDraftRaw(currentBudget.index);
        setIsCustom(currentBudget.isCustom);
      }, [clearSnapTimer, modeReady, active, modeBudgetMs, pending]);

      useEffect(() => () => {
        clearSnapTimer();
      }, [clearSnapTimer]);

      const performAction = useCallback((action, options = {}) => {
        if (!modeReady || pending || locked || inFlightRef.current) return;
        inFlightRef.current = true;
        setPending(true);
        setError(null);
        void (async () => {
          try {
            const result = await action();
            if (result?.ok) {
              if (options.onSuccess) options.onSuccess();
              if (options.closeOnSuccess) dismiss();
              return;
            }
            const message = result?.error || fallbackError;
            if (options.onFailure) options.onFailure();
            clearPersistentReminder(sessionId);
            setError(message);
            reportFailure(message);
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            if (options.onFailure) options.onFailure();
            clearPersistentReminder(sessionId);
            setError(message);
            reportFailure(message);
          } finally {
            inFlightRef.current = false;
            setPending(false);
          }
        })();
      }, [fallbackError, dismiss, inFlightRef, locked, modeReady, pending, reportFailure]);

      const restoreDraft = useCallback(() => {
        clearSnapTimer();
        const current = currentBudgetRef.current;
        dirtyRef.current = false;
        draggingRef.current = false;
        rawRef.current = current.index;
        lastInputRawRef.current = null;
        latestIndexRef.current = current.index;
        lastSyncedKeyRef.current = current.key;
        setDraftRaw(current.index);
        setIsCustom(current.isCustom);
      }, [
        clearSnapTimer,
        currentBudgetRef,
        dirtyRef,
        draggingRef,
        lastInputRawRef,
        lastSyncedKeyRef,
        latestIndexRef,
        rawRef,
      ]);

      const cancelBudget = useCallback(() => {
        clearSnapTimer();
        draggingRef.current = false;
        restoreDraft();
      }, [clearSnapTimer, draggingRef, restoreDraft]);

      const runControlAction = useCallback((action, options = {}) => {
        clearSnapTimer();
        if (dirtyRef.current || draggingRef.current) restoreDraft();
        performAction(action, options);
      }, [clearSnapTimer, dirtyRef, draggingRef, performAction, restoreDraft]);

      const commitBudget = useCallback((rawIndex) => {
        if (!modeReady || pending || locked || inFlightRef.current) return;
        const nextIndex = Number(rawIndex);
        if (!Number.isInteger(nextIndex) || nextIndex < 0 || nextIndex > BUDGET_OPTIONS.length) return;
        draggingRef.current = false;
        dirtyRef.current = false;
        const current = currentBudgetRef.current;
        if (nextIndex === 0) {
          if (!active) {
            restoreDraft();
            return;
          }
          performAction(() => setPersistent(false), {
            onFailure: restoreDraft,
            onSuccess: () => showPersistentReminder('off', 0, sessionId),
          });
          return;
        }
        if (active && !current.isCustom && nextIndex === current.index) {
          restoreDraft();
          return;
        }
        const token = BUDGET_OPTIONS[nextIndex - 1].token;
        if (active) {
          performAction(() => updatePersistentBudget(token), {
            onFailure: restoreDraft,
            onSuccess: () => showPersistentReminder('budget', nextIndex, sessionId),
          });
        } else {
          performAction(() => setPersistent(true, token), {
            onFailure: restoreDraft,
            onSuccess: () => showPersistentReminder('on', nextIndex, sessionId),
          });
        }
      }, [
        active,
        currentBudgetRef,
        dirtyRef,
        draggingRef,
        inFlightRef,
        locked,
        modeReady,
        pending,
        performAction,
        restoreDraft,
        setPersistent,
        updatePersistentBudget,
      ]);
      commitRef.current = commitBudget;

      const handleBudgetChange = useCallback((event) => {
        if (!modeReady || pending || locked || inFlightRef.current) return;
        const raw = Number(event?.target?.value);
        if (!Number.isFinite(raw) || raw < 0 || raw > BUDGET_OPTIONS.length) return;
        const nearest = Math.round(raw);
        const isDragging = draggingRef.current;
        if (!isDragging) {
          clearSnapTimer();
          rawRef.current = nearest;
          latestIndexRef.current = nearest;
          lastInputRawRef.current = null;
          dirtyRef.current = true;
          setDraftRaw(nearest);
          setIsCustom(false);
          commitRef.current?.(nearest);
          return;
        }
        if (dirtyRef.current && raw === lastInputRawRef.current) return;
        lastInputRawRef.current = raw;
        rawRef.current = raw;
        latestIndexRef.current = nearest;
        dirtyRef.current = true;
        setDraftRaw(raw);
        setIsCustom(false);
        clearSnapTimer();
        if (raw !== nearest) scheduleSnap();
      }, [
        clearSnapTimer,
        dirtyRef,
        draggingRef,
        inFlightRef,
        lastInputRawRef,
        latestIndexRef,
        locked,
        modeReady,
        pending,
        rawRef,
        scheduleSnap,
      ]);

      const flushBudget = useCallback(() => {
        clearSnapTimer();
        draggingRef.current = false;
        if (!dirtyRef.current) return;
        const snapped = Math.round(rawRef.current);
        rawRef.current = snapped;
        latestIndexRef.current = snapped;
        lastInputRawRef.current = null;
        setDraftRaw(snapped);
        commitRef.current?.(snapped);
      }, [
        clearSnapTimer,
        dirtyRef,
        draggingRef,
        lastInputRawRef,
        latestIndexRef,
        rawRef,
      ]);

      const handleBudgetKeyDown = useCallback((event) => {
        if (!modeReady || pending || locked || inFlightRef.current) return;
        const key = event?.key;
        const current = Math.round(rawRef.current);
        let next;
        if (key === 'ArrowLeft' || key === 'ArrowDown') {
          next = Math.max(0, current - 1);
        } else if (key === 'ArrowRight' || key === 'ArrowUp') {
          next = Math.min(BUDGET_OPTIONS.length, current + 1);
        } else if (key === 'Home') {
          next = 0;
        } else if (key === 'End') {
          next = BUDGET_OPTIONS.length;
        } else {
          return;
        }
        event.preventDefault?.();
        clearSnapTimer();
        draggingRef.current = true;
        lastInputRawRef.current = next;
        rawRef.current = next;
        latestIndexRef.current = next;
        dirtyRef.current = true;
        setDraftRaw(next);
        setIsCustom(false);
      }, [
        clearSnapTimer,
        dirtyRef,
        draggingRef,
        inFlightRef,
        lastInputRawRef,
        latestIndexRef,
        locked,
        modeReady,
        pending,
        rawRef,
      ]);

      if (!modeReady) return null;

      const projectionNeedsSync = !draggingRef.current
        && !pending
        && !inFlightRef.current
        && lastSyncedKeyRef.current !== currentBudget.key;
      const shownRaw = projectionNeedsSync ? currentBudget.index : draftRaw;
      const shownIndex = Math.round(shownRaw);
      const shownIsCustom = projectionNeedsSync ? currentBudget.isCustom : isCustom;
      const statusText = !active ? strings.off : (paused ? strings.paused : strings.on);
      const countdownText = running && deadlineAt !== null
        ? `${strings.timeLeft} ${formatCountdown(deadlineAt - now)}`
        : null;
      const rounds = readGoalRounds(goal);
      const roundsText = rounds === null ? null : `${strings.rounds} ${rounds.used}/${rounds.limit}`;
      const showMeta = active && (countdownText !== null || roundsText !== null);
      let budgetValueText;
      if (shownIndex === 0) {
        budgetValueText = strings.off;
      } else if (active && shownIsCustom && currentBudget.budgetMs !== null) {
        budgetValueText = formatBudgetMs(currentBudget.budgetMs, language);
      } else {
        const option = BUDGET_OPTIONS[shownIndex - 1];
        budgetValueText = language === 'zh' ? option.zh : option.en;
      }
      const describedBy = error ? `${descriptionId} ${errorId}` : descriptionId;
      const permissionNote = strings.permissionNote(permissions?.currentValue ?? strings.permissionUnknown);
      const actionIsPause = active && !paused;
      const actionLabel = actionIsPause ? strings.pause : strings.resume;
      const actionAria = actionIsPause ? strings.pauseAria : strings.resumeAria;
      const actionClass = actionIsPause ? 'dsh-persistent-pause' : 'dsh-persistent-resume';
      const actionButtonStyle = {
        boxSizing: 'border-box',
        maxWidth: '100%',
        minHeight: '30px',
        padding: '4px 12px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(148, 163, 184, 0.35))',
        borderRadius: 'var(--dsw-radius-md, 8px)',
        background: 'transparent',
        color: PRIMARY_LABEL,
        fontFamily: 'inherit',
        fontSize: '12px',
        lineHeight: '18px',
        whiteSpace: 'normal',
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? '0.5' : '1',
      };
      // Tick labels follow the active display language. Chinese uses compact
      // localized units (30分钟 … 7天) instead of leaking raw command tokens.
      const tickItems = [
        { label: strings.off, index: 0 },
        ...BUDGET_OPTIONS.map((option, index) => ({
          label: language === 'zh' ? option.zh.replaceAll(' ', '') : option.en,
          index: index + 1,
        })),
      ];

      return h('div', {
        className: 'dsh-persistent-pane',
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          boxSizing: 'border-box',
          minWidth: 0,
          maxWidth: '100%',
          padding: '4px 8px 8px',
          color: PRIMARY_LABEL,
          fontFamily: 'inherit',
          overflowWrap: 'anywhere',
        },
      },
      h('style', {
        className: 'dsh-persistent-slider-styles',
      }, BUDGET_SLIDER_CSS),
      h('div', {
        className: 'dsh-persistent-row',
        style: {
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px 12px',
          minWidth: 0,
          maxWidth: '100%',
          minHeight: '34px',
        },
      },
      h('span', {
        className: 'dsh-persistent-title',
        style: {
          flex: '1 1 auto',
          minWidth: 0,
          maxWidth: '100%',
          color: PRIMARY_LABEL,
          fontSize: '13px',
          fontWeight: 600,
          lineHeight: '20px',
          overflowWrap: 'anywhere',
        },
      }, strings.menuTitle),
      h('span', {
        className: 'dsh-persistent-status-label',
        style: {
          flex: 'none',
          color: TERTIARY_LABEL,
          fontSize: '12px',
          lineHeight: '18px',
        },
      }, statusText)),
      showMeta
        ? h('div', {
          className: 'dsh-persistent-status',
          style: {
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '4px 10px',
            minWidth: 0,
            maxWidth: '100%',
            color: SECONDARY_LABEL,
            fontSize: '12px',
            lineHeight: '18px',
            overflowWrap: 'anywhere',
          },
        },
        countdownText === null
          ? null
          : h('span', {
            className: 'dsh-persistent-countdown',
            style: {
              flex: 'none',
              maxWidth: '100%',
              fontVariantNumeric: 'tabular-nums',
            },
          }, countdownText),
        roundsText === null
          ? null
          : h('span', {
            className: 'dsh-persistent-rounds',
            style: {
              minWidth: 0,
              maxWidth: '100%',
              overflowWrap: 'anywhere',
            },
          }, roundsText))
        : null,
      h('p', {
        id: descriptionId,
        className: 'dsh-persistent-description',
        style: {
          margin: 0,
          maxWidth: '100%',
          color: SECONDARY_LABEL,
          fontSize: '12px',
          lineHeight: '18px',
          overflowWrap: 'anywhere',
        },
      }, strings.description),
      h('div', {
        className: 'dsh-persistent-budget',
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          minWidth: 0,
          maxWidth: '100%',
        },
      },
      h('div', {
        className: 'dsh-persistent-budget-row',
        style: {
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '4px 8px',
          minWidth: 0,
          maxWidth: '100%',
        },
      },
      h('span', {
        className: 'dsh-persistent-budget-label',
        style: {
          flex: 'none',
          color: SECONDARY_LABEL,
          fontSize: '12px',
          lineHeight: '18px',
        },
      }, strings.budget),
      h('span', {
        className: 'dsh-persistent-budget-value',
        style: {
          minWidth: 0,
          maxWidth: '100%',
          color: PRIMARY_LABEL,
          fontSize: '12px',
          lineHeight: '18px',
          fontWeight: 500,
          textAlign: 'end',
          overflowWrap: 'anywhere',
        },
      }, budgetValueText)),
      h('div', {
        className: 'dsh-persistent-slider-shell',
        'data-level': String(shownIndex),
        'data-disabled': disabled ? 'true' : 'false',
        style: {
          '--pos': String(shownRaw / BUDGET_OPTIONS.length),
        },
      },
      h('div', {
        className: 'dsh-persistent-slider-aura',
        'aria-hidden': true,
      }),
      h('div', {
        className: 'dsh-persistent-slider-rail',
        'aria-hidden': true,
      }),
      h('div', {
        className: 'dsh-persistent-slider-fill',
        'aria-hidden': true,
      }),
      h('div', {
        className: 'dsh-persistent-slider-ticks',
        'aria-hidden': true,
      }, tickItems.map((item) => h('span', {
        key: `dot-${item.index}`,
        className: `dsh-persistent-slider-dot${item.index <= shownIndex ? ' is-reached' : ''}${item.index === shownIndex ? ' is-current' : ''}`,
      }))),
      h('div', {
        className: 'dsh-persistent-slider-thumb',
        'aria-hidden': true,
      }),
      h('input', {
        type: 'range',
        className: 'dsh-persistent-budget-slider',
        min: 0,
        max: BUDGET_OPTIONS.length,
        step: '0.01',
        value: shownRaw,
        disabled,
        'aria-label': strings.budgetSliderAria,
        'aria-valuetext': budgetValueText,
        onChange: handleBudgetChange,
        onInput: handleBudgetChange,
        onPointerDown: (event) => {
          if (disabled) return;
          clearSnapTimer();
          draggingRef.current = true;
          lastInputRawRef.current = null;
          try {
            event?.currentTarget?.setPointerCapture?.(event.pointerId);
          } catch {
            // Pointer capture is an optional delivery guarantee.
          }
        },
        onTouchStart: () => {
          if (disabled) return;
          clearSnapTimer();
          draggingRef.current = true;
          lastInputRawRef.current = null;
        },
        onPointerUp: flushBudget,
        onTouchEnd: flushBudget,
        onPointerCancel: cancelBudget,
        onTouchCancel: cancelBudget,
        onKeyDown: handleBudgetKeyDown,
        onKeyUp: flushBudget,
        onBlur: flushBudget,
        style: {
          width: '100%',
          maxWidth: '100%',
          margin: 0,
          boxSizing: 'border-box',
          accentColor: 'var(--dsw-alias-brand-primary, #6366f1)',
          cursor: disabled ? 'default' : 'pointer',
          opacity: disabled ? '0.5' : '1',
        },
      }),
      h('div', {
        className: 'dsh-persistent-budget-ticks',
        'aria-hidden': true,
        style: {
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          gap: '2px 6px',
          minWidth: 0,
          maxWidth: '100%',
        },
      }, tickItems.map((item) => {
        const selected = shownIndex === item.index;
        return h('span', {
          key: item.label,
          className: 'dsh-persistent-budget-tick',
          'data-current': selected ? 'true' : 'false',
          style: {
            flex: 'none',
            color: selected ? PRIMARY_LABEL : TERTIARY_LABEL,
            fontWeight: selected ? 600 : 400,
            fontSize: '10px',
            lineHeight: '14px',
          },
        }, item.label);
      })))),
      active
        ? h('div', {
          className: 'dsh-persistent-actions',
          style: {
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '8px',
            minWidth: 0,
            maxWidth: '100%',
          },
        },
        h('button', {
          type: 'button',
          className: actionClass,
          'aria-label': actionAria,
          disabled,
          onClick: () => {
            if (disabled) return;
            if (actionIsPause) {
              runControlAction(() => pausePersistent(), {
                onSuccess: () => showPersistentReminder('paused', currentBudget.isCustom ? 0 : shownIndex, sessionId),
              });
            } else {
              runControlAction(() => resumePersistent(), {
                onSuccess: () => showPersistentReminder('resumed', currentBudget.isCustom ? 0 : shownIndex, sessionId),
              });
            }
          },
          style: actionButtonStyle,
        }, actionLabel))
        : null,
      pending
        ? h('p', {
          className: 'dsh-persistent-pending',
          'aria-live': 'polite',
          style: {
            margin: 0,
            maxWidth: '100%',
            color: TERTIARY_LABEL,
            fontSize: '12px',
            lineHeight: '18px',
            overflowWrap: 'anywhere',
          },
        }, strings.updating)
        : null,
      error
        ? h('p', {
          id: errorId,
          role: 'alert',
          className: 'dsh-persistent-error',
          style: {
            margin: 0,
            maxWidth: '100%',
            color: 'var(--dsw-alias-state-error-primary, #dc2626)',
            fontSize: '12px',
            lineHeight: '18px',
            overflowWrap: 'anywhere',
          },
        }, error)
        : null,
      h('p', {
        className: 'dsh-persistent-permission-note',
        style: {
          margin: 0,
          maxWidth: '100%',
          paddingTop: '4px',
          borderTop: '1px solid var(--dsw-alias-border-l1, rgba(148, 163, 184, 0.25))',
          color: TERTIARY_LABEL,
          fontSize: '11px',
          lineHeight: '16px',
          overflowWrap: 'anywhere',
        },
      }, permissionNote));
    }
    function commandFailure(cmd, line) {
      if (!cmd?.ok) {
        return cmd?.error?.message ?? `failed to execute ${line}`;
      }
      const result = cmd.value?.result;
      if (result?.kind === 'error') {
        return result.text || `failed to execute ${line}`;
      }
      if (result === undefined) return `unknown or malformed command: ${line}`;
      return null;
    }

    async function restoreEffort(directory, baseline) {
      try {
        await directory.select(selectionFromBaseline(baseline));
      } catch {
        // Best-effort restoration: keep the original enable failure.
      }
    }

    async function executePersistentCommand(ctx, sessionId, line) {
      try {
        const command = (await fetchPersistentControl(ctx, sessionId, line))
          ?? await ctx.remote.commands.execute(sessionId, line, []);
        const failure = commandFailure(command, line);
        return failure ? { ok: false, error: failure } : { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    async function togglePersistent(ctx, sessionId, enabled, budget = DEFAULT_BUDGET) {
      if (enabled) enablingSessions.add(sessionId);
      try {
        if (!enabled) {
          const command = (await fetchPersistentControl(ctx, sessionId, DISABLE_COMMAND))
            ?? await ctx.remote.commands.execute(sessionId, DISABLE_COMMAND, []);
          const failure = commandFailure(command, DISABLE_COMMAND);
          return failure ? { ok: false, error: failure } : { ok: true };
        }

        if (!ctx.modelDirectories) {
          return { ok: false, error: 'model selection service is unavailable' };
        }
        const directory = ctx.modelDirectories.directoryFor(sessionId);
        const state = directory.store.getSnapshot();
        const current = state.current;
        if (!current) return { ok: false, error: '当前会话尚未选择模型' };

        const model = modelOf(state, current);
        if (!model) return { ok: false, error: '当前模型不在可用模型目录中' };

        const highest = highestEffortOf(model);
        if (!highest) return { ok: false, error: '当前模型没有可用的推理档' };

        const baseline = baselineOf(current);
        effortBaselines.set(sessionId, baseline);
        let res;
        try {
          res = await directory.select({
            provider: current.provider,
            model: current.model,
            reasoningEffort: highest.id,
          });
        } catch (err) {
          if (effortBaselines.get(sessionId) === baseline) effortBaselines.delete(sessionId);
          throw err;
        }
        if (!res?.ok) {
          if (effortBaselines.get(sessionId) === baseline) effortBaselines.delete(sessionId);
          return { ok: false, error: res?.error?.message ?? 'failed to select reasoning effort' };
        }

        const enableLine = enableCommandFor(budget);
        let cmd;
        try {
          cmd = (await fetchPersistentControl(ctx, sessionId, enableLine))
            ?? await ctx.remote.commands.execute(sessionId, enableLine, []);
        } catch (err) {
          if (effortBaselines.get(sessionId) === baseline) effortBaselines.delete(sessionId);
          await restoreEffort(directory, baseline);
          throw err;
        }
        const failure = commandFailure(cmd, enableLine);
        if (failure) {
          if (effortBaselines.get(sessionId) === baseline) effortBaselines.delete(sessionId);
          await restoreEffort(directory, baseline);
          return { ok: false, error: failure };
        }
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      } finally {
        if (enabled) enablingSessions.delete(sessionId);
      }
    }

    function createEffortGuard(ctx) {
      let disposed = false;
      let unsubscribeList;
      let unsubscribeModes;
      const subscriptions = new Map();
      const inFlight = new Set();
      const dirty = new Set();

      function warn(message, detail) {
        try {
          if (typeof console !== 'undefined' && typeof console.warn === 'function') {
            console.warn(`[dsh-persistent-mode] ${message}`, detail);
          }
        } catch {
          // Logging must never break the client UI.
        }
      }

      function readActive(sessionId) {
        const local = resolveHostMode(ctx, sessionId);
        if (local !== undefined) return local.active;
        const snapshot = ctx.sessions.list.getSnapshot();
        const mode = snapshot?.projectionsBySession?.[sessionId]?.values?.persistentMode;
        if (mode === undefined || mode === null || typeof mode.active !== 'boolean') return undefined;
        return mode.active;
      }

      function schedule(sessionId) {
        if (disposed || enablingSessions.has(sessionId)) return;
        if (inFlight.has(sessionId)) {
          dirty.add(sessionId);
          return;
        }
        inFlight.add(sessionId);
        void reconcile(sessionId);
      }

      function dropSubscription(sessionId) {
        const subscription = subscriptions.get(sessionId);
        if (!subscription) return;
        subscriptions.delete(sessionId);
        try {
          subscription.unsubscribe();
        } catch (err) {
          warn('failed to stop watching a session model directory', err);
        }
      }

      function syncDirectories() {
        const snapshot = ctx.sessions.list.getSnapshot();
        const projections = snapshot?.projectionsBySession ?? {};
        const sessionIds = new Set([...Object.keys(projections), ...hostModes.keys()]);
        for (const sessionId of [...subscriptions.keys()]) {
          if (!sessionIds.has(sessionId)) dropSubscription(sessionId);
        }
        for (const sessionId of sessionIds) {
          if (disposed) return;
          if (typeof ctx.sessions.binding === 'function') {
            let binding;
            try {
              binding = ctx.sessions.binding(sessionId);
            } catch (err) {
              warn(`failed to read the session binding for ${String(sessionId)}`, err);
              dropSubscription(sessionId);
              continue;
            }
            if (binding === undefined || binding === null) {
              dropSubscription(sessionId);
              continue;
            }
          }
          let directory;
          try {
            directory = ctx.modelDirectories.directoryFor(sessionId);
          } catch (err) {
            warn(`failed to resolve the model directory for session ${String(sessionId)}`, err);
            dropSubscription(sessionId);
            continue;
          }
          if (!directory?.store || typeof directory.store.subscribe !== 'function') {
            dropSubscription(sessionId);
            continue;
          }
          const existing = subscriptions.get(sessionId);
          if (existing && existing.directory === directory && existing.store === directory.store) {
            continue;
          }
          if (existing) dropSubscription(sessionId);
          try {
            const unsubscribe = directory.store.subscribe(() => {
              schedule(sessionId);
            });
            if (typeof unsubscribe !== 'function') continue;
            subscriptions.set(sessionId, { directory, store: directory.store, unsubscribe });
          } catch (err) {
            warn(`failed to watch the model directory for session ${String(sessionId)}`, err);
          }
        }
      }

      function onListChange() {
        if (disposed) return;
        try {
          syncDirectories();
          for (const sessionId of [...subscriptions.keys()]) schedule(sessionId);
        } catch (err) {
          warn('failed to process a session list update', err);
        }
      }

      function onModeChange(sessionId) {
        if (disposed) return;
        schedule(sessionId);
      }

      async function reconcile(sessionId) {
        let failed = false;
        try {
          if (disposed || enablingSessions.has(sessionId)) return;
          const active = readActive(sessionId);
          if (active === undefined) return;
          const subscription = subscriptions.get(sessionId);
          const directory = subscription?.directory;
          if (!directory?.store) return;

          if (active === false) {
            const baseline = effortBaselines.get(sessionId);
            if (!baseline) return;
            if (disposed || enablingSessions.has(sessionId)) return;
            const state = directory.store.getSnapshot();
            const current = state?.current;
            if (!current) return;
            if (current.provider !== baseline.provider || current.model !== baseline.model) {
              if (effortBaselines.get(sessionId) === baseline) effortBaselines.delete(sessionId);
              return;
            }
            if (current.reasoningEffort === baseline.reasoningEffort) {
              if (effortBaselines.get(sessionId) === baseline) effortBaselines.delete(sessionId);
              return;
            }
            let result;
            try {
              result = await directory.select(selectionFromBaseline(baseline));
            } catch (err) {
              failed = true;
              warn(`failed to restore reasoning effort for session ${String(sessionId)}`, err);
              return;
            }
            if (result?.ok === true) {
              if (effortBaselines.get(sessionId) === baseline) effortBaselines.delete(sessionId);
            } else {
              failed = true;
              warn(`failed to restore reasoning effort for session ${String(sessionId)}`, result?.error?.message ?? result?.error);
            }
            return;
          }

          if (disposed || enablingSessions.has(sessionId)) return;
          const state = directory.store.getSnapshot();
          const current = state?.current;
          if (!current) return;
          if (!effortBaselines.has(sessionId)) {
            effortBaselines.set(sessionId, baselineOf(current));
          }
          const model = modelOf(state, current);
          const highest = highestEffortOf(model);
          if (!highest) return;
          if (current.reasoningEffort === highest.id) return;
          if (disposed || enablingSessions.has(sessionId)) return;
          let result;
          try {
            result = await directory.select({
              provider: current.provider,
              model: current.model,
              reasoningEffort: highest.id,
            });
          } catch (err) {
            failed = true;
            warn(`failed to enforce reasoning effort for session ${String(sessionId)}`, err);
            return;
          }
          if (result?.ok === true) return;
          failed = true;
          warn(`failed to enforce reasoning effort for session ${String(sessionId)}`, result?.error?.message ?? result?.error);
        } catch (err) {
          failed = true;
          warn('failed to reconcile persistent reasoning effort', err);
        } finally {
          inFlight.delete(sessionId);
          const hasDirty = dirty.delete(sessionId);
          if (!failed && hasDirty && !disposed && !enablingSessions.has(sessionId)) {
            schedule(sessionId);
          }
        }
      }

      function dispose() {
        if (disposed) return;
        disposed = true;
        if (typeof unsubscribeList === 'function') {
          try {
            unsubscribeList();
          } catch (err) {
            warn('failed to unsubscribe from the session list', err);
          }
          unsubscribeList = undefined;
        }
        if (typeof unsubscribeModes === 'function') {
          try {
            unsubscribeModes();
          } catch (err) {
            warn('failed to unsubscribe from Persistent runtime state', err);
          }
          unsubscribeModes = undefined;
        }
        for (const subscription of subscriptions.values()) {
          try {
            subscription.unsubscribe();
          } catch (err) {
            warn('failed to unsubscribe from a session model directory', err);
          }
        }
        subscriptions.clear();
        inFlight.clear();
        dirty.clear();
        effortBaselines.clear();
      }

      function start() {
        if (disposed) return () => {};
        const list = ctx.sessions?.list;
        if (!ctx.modelDirectories || typeof ctx.modelDirectories.directoryFor !== 'function'
          || !list || typeof list.getSnapshot !== 'function' || typeof list.subscribe !== 'function') {
          return () => {};
        }
        try {
          unsubscribeList = ctx.sessions.list.subscribe(onListChange);
        } catch (err) {
          warn('failed to subscribe to the session list', err);
          return () => {};
        }
        unsubscribeModes = subscribeHostMode(onModeChange);
        onListChange();
        return dispose;
      }

      return { start };
    }

    return {
      inject: ['slots', 'remote', 'remote.commands', 'sessions', 'modelDirectories'],
      BUDGET_SLIDER_CSS,
      PERSISTENT_INPUT_CSS,
      PERSISTENT_REMINDER_CSS,
      MODE_REFRESH_MS,
      apply(ctx) {
        hostContext = ctx;
        hostModeSyncStopped = false;
        if (typeof ctx.effect === 'function') {
          ctx.effect(() => () => stopHostModeSync(), 'dsh-persistent-mode: runtime state and reminder sync');
        }
        const guard = createEffortGuard(ctx);
        if (typeof ctx.effect === 'function') {
          ctx.effect(() => guard.start(), 'dsh-persistent-mode: effort guard');
        } else {
          guard.start();
        }
        ctx.slots.inject(SLOT_OPTIONS, () => ctx.slots.register({
          name: SLOT_OPTIONS,
          id: PANE_KEY,
          order: 20,
        }, PersistentSummary));
        ctx.slots.inject(SLOT_INPUT_RIGHT, () => ctx.slots.register({
          name: SLOT_INPUT_RIGHT,
          id: INPUT_BADGE_KEY,
          order: 20,
        }, PersistentInputBadge));
        ctx.slots.inject(SLOT_PANE, () => ctx.slots.register({
          name: SLOT_PANE,
          key: PANE_KEY,
          inject: (sessionId) => ({
            setPersistent: (enabled, budget) => togglePersistent(ctx, sessionId, enabled, budget),
            pausePersistent: () => executePersistentCommand(ctx, sessionId, PAUSE_COMMAND),
            resumePersistent: () => executePersistentCommand(ctx, sessionId, RESUME_COMMAND),
            updatePersistentBudget: (duration) => executePersistentCommand(ctx, sessionId, '/persistent budget ' + duration),
          }),
        }, PersistentPane));
        ctx.slots.inject(SLOT_SHELL_OVERLAY, () => ctx.slots.register({
          name: SLOT_SHELL_OVERLAY,
          id: REMINDER_OVERLAY_KEY,
          order: 90,
        }, PersistentReminderOverlay));
      },
    };
  },
});
