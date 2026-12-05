import type { ComponentChildren, ComponentType } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { type Person, dismissToast, toasts } from '../lib/state';
import { initials } from '../lib/util';

export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true">
      <path d="M7 3.5h10.2l9.8 7v17a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-22a2 2 0 0 1 2-2Z" fill="var(--paper)" stroke="var(--ink)" stroke-width="1.9" stroke-linejoin="round" />
      <path d="M10 18h11M10 22.5h11M10 27h6" stroke="var(--ink)" stroke-width="1.9" stroke-linecap="round" />
      <path d="M17.2 3.5 27 10.5l-6.6 2.3Z" fill="#c2410c" stroke="var(--ink)" stroke-width="1.9" stroke-linejoin="round" />
    </svg>
  );
}

export function Avatar({ person, large, title }: { person: Pick<Person, 'displayName' | 'color'>; large?: boolean; title?: string }) {
  return (
    <span class={`avatar${large ? ' avatar-l' : ''}`} style={{ '--c': person.color }} title={title ?? person.displayName}>
      {initials(person.displayName)}
    </span>
  );
}

export function Spinner() {
  return <span class="spinner" role="status" aria-label="Loading" />;
}

// ---------------------------------------------------------------- dialogs

export function Modal(props: {
  title: string;
  onClose: () => void;
  children: ComponentChildren;
  footer?: ComponentChildren;
  wide?: boolean;
  class?: string;
  labelledHead?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    const onCancel = (e: Event) => {
      e.preventDefault();
      props.onClose();
    };
    d.addEventListener('cancel', onCancel);
    return () => d.removeEventListener('cancel', onCancel);
  }, []);
  return (
    <dialog
      ref={ref}
      class={`modal${props.wide ? ' modal-wide' : ''}${props.class ? ` ${props.class}` : ''}`}
      aria-label={props.title}
      onMouseDown={(e) => {
        if (e.target === ref.current) props.onClose();
      }}
    >
      {props.labelledHead !== false && (
        <div class="modal-head">
          <h2>{props.title}</h2>
          <button class="icon-btn" onClick={props.onClose} aria-label="Close">
            <XIcon />
          </button>
        </div>
      )}
      <div class="modal-body">{props.children}</div>
      {props.footer && <div class="modal-foot">{props.footer}</div>}
    </dialog>
  );
}

interface AskState {
  kind: 'confirm' | 'prompt';
  title: string;
  message?: string;
  confirm: string;
  danger?: boolean;
  value?: string;
  placeholder?: string;
  resolve: (v: string | boolean | null) => void;
}
const ask = signal<AskState | null>(null);

export function confirmDialog(opts: { title: string; message?: string; confirm: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    ask.value = { kind: 'confirm', ...opts, resolve: (v) => resolve(v === true) };
  });
}

export function promptDialog(opts: { title: string; message?: string; confirm: string; value?: string; placeholder?: string }): Promise<string | null> {
  return new Promise((resolve) => {
    ask.value = { kind: 'prompt', ...opts, resolve: (v) => resolve(typeof v === 'string' ? v : null) };
  });
}

export function AskHost() {
  const a = ask.value;
  const [value, setValue] = useState('');
  useEffect(() => setValue(a?.value ?? ''), [a]);
  if (!a) return null;
  const close = (v: string | boolean | null) => {
    ask.value = null;
    a.resolve(v);
  };
  const submit = (e: Event) => {
    e.preventDefault();
    if (a.kind === 'prompt') {
      if (value.trim()) close(value.trim());
    } else close(true);
  };
  return (
    <Modal title={a.title} onClose={() => close(null)}>
      <form onSubmit={submit}>
        {a.message && <p>{a.message}</p>}
        {a.kind === 'prompt' && (
          <input
            class="input"
            autoFocus
            value={value}
            placeholder={a.placeholder}
            onInput={(e) => setValue((e.target as HTMLInputElement).value)}
            onFocus={(e) => (e.target as HTMLInputElement).select()}
          />
        )}
        <div class="modal-foot" style={{ padding: '18px 0 14px' }}>
          <button type="button" class="btn" onClick={() => close(null)}>
            Cancel
          </button>
          <button type="submit" class={`btn ${a.danger ? 'btn-danger' : 'btn-primary'}`} autoFocus={a.kind === 'confirm'}>
            {a.confirm}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- menus

export interface MenuItem {
  label: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  icon?: ComponentType<any>;
  run: () => void;
  danger?: boolean;
  hidden?: boolean;
  divider?: boolean;
}

const openMenu = signal<{ items: MenuItem[]; x: number; y: number; anchor?: HTMLElement; alignLeft?: boolean } | null>(null);

/** Opens a menu under the button that was clicked: right-aligned to it, or left-aligned with alignLeft. */
export function showMenu(
  e: MouseEvent | { currentTarget: EventTarget | null; clientX?: number; clientY?: number },
  items: MenuItem[],
  opts: { alignLeft?: boolean } = {},
): void {
  const el = (e.currentTarget as HTMLElement | null) ?? undefined;
  let x = 0;
  let y = 0;
  let alignLeft = false;
  if (el && !('button' in e && (e as MouseEvent).type === 'contextmenu')) {
    const r = el.getBoundingClientRect();
    alignLeft = !!opts.alignLeft;
    x = alignLeft ? r.left : r.right;
    y = r.bottom + 4;
  } else {
    x = (e as MouseEvent).clientX;
    y = (e as MouseEvent).clientY;
  }
  el?.setAttribute('aria-expanded', 'true');
  openMenu.value = { items: items.filter((i) => !i.hidden), x, y, anchor: el, alignLeft };
}

export function MenuHost() {
  const m = openMenu.value;
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!m || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const left = Math.max(8, Math.min(m.alignLeft ? m.x : m.x - r.width, window.innerWidth - r.width - 8));
    const top = m.y + r.height > window.innerHeight - 8 ? Math.max(8, m.y - r.height - 40) : m.y;
    setPos({ left, top });
    (ref.current.querySelector('button') as HTMLButtonElement | null)?.focus();
  }, [m]);
  useEffect(() => {
    if (!m) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      if (e instanceof MouseEvent && ref.current?.contains(e.target as Node)) return;
      m.anchor?.setAttribute('aria-expanded', 'false');
      openMenu.value = null;
      setPos(null);
    };
    window.addEventListener('mousedown', close, true);
    window.addEventListener('keydown', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('mousedown', close, true);
      window.removeEventListener('keydown', close, true);
      window.removeEventListener('resize', close);
    };
  }, [m]);
  if (!m) return null;
  const onKey = (e: KeyboardEvent) => {
    const buttons = [...(ref.current?.querySelectorAll('button') ?? [])] as HTMLButtonElement[];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') buttons[(i + 1) % buttons.length]?.focus();
    else if (e.key === 'ArrowUp') buttons[(i - 1 + buttons.length) % buttons.length]?.focus();
    else return;
    e.preventDefault();
  };
  return (
    <div
      ref={ref}
      class="menu"
      role="menu"
      onKeyDown={onKey}
      style={pos ? { left: `${pos.left}px`, top: `${pos.top}px` } : { left: '-9999px', top: '0' }}
    >
      {m.items.map((item, i) =>
        item.divider ? (
          <hr key={i} />
        ) : (
          <button
            key={i}
            role="menuitem"
            class={item.danger ? 'danger' : undefined}
            onClick={() => {
              m.anchor?.setAttribute('aria-expanded', 'false');
              openMenu.value = null;
              setPos(null);
              item.run();
            }}
          >
            {item.icon && <item.icon />}
            {item.label}
          </button>
        ),
      )}
    </div>
  );
}

export function Toasts() {
  return (
    <div class="toasts" role="status" aria-live="polite">
      {toasts.value.map((t) => (
        <div class="toast" key={t.id} data-tone={t.tone}>
          <span>{t.text}</span>
          {t.action && (
            <button
              onClick={() => {
                t.action!.run();
                dismissToast(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function XIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}
