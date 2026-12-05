// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import * as Y from 'yjs';
import { TextSelection } from 'prosemirror-state';
import { createRichEditor, mdOffsetToPos, posToMdOffset, type RichEditor } from './editor';
import { canonical, parseDocument, serializeChecked, serializeDocument, serializeWithRanges } from './markdown';
import { schema } from './schema';
import { SAMPLES } from './markdown.test';

beforeAll(() => {
  // jsdom has no layout; ProseMirror only needs these to exist.
  const rect = {
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: 0,
    height: 0,
    toJSON: () => ({}),
  };
  Range.prototype.getClientRects = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: [][Symbol.iterator],
    }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => rect as DOMRect;
  (document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null;
});

const editors: RichEditor[] = [];
afterEach(() => {
  while (editors.length) editors.pop()!.destroy();
  document.body.innerHTML = '';
});

function make(text: string, ydoc = new Y.Doc()) {
  const ytext = ydoc.getText('content');
  if (text) ydoc.transact(() => ytext.insert(0, text));
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const editor = createRichEditor({
    mount,
    ytext,
    resolveSrc: (s) => s,
    onWiki: () => {},
    onLink: () => {},
    typeset: (el, tex) => {
      el.textContent = tex;
    },
  });
  editors.push(editor);
  return { editor, ytext, ydoc, view: editor.view };
}

const flush = async () => {
  for (let i = 0; i < 3; i++) await Promise.resolve();
};

/** The document as it looks, and as its Markdown would look when opened again. */
function looks(view: RichEditor['view'], md: string, noSpaces = false): { shown: string; saved: string } {
  const shown: string[] = [];
  view.state.doc.forEach((n) => {
    const c = canonical(n, noSpaces);
    if (c) shown.push(c);
  });
  const saved: string[] = [];
  parseDocument(md).doc.forEach((n) => {
    const c = canonical(n, noSpaces);
    if (c) saved.push(c);
  });
  return { shown: shown.join('\n'), saved: saved.join('\n') };
}

function sync(a: Y.Doc, b: Y.Doc) {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)));
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)));
}

function select(view: RichEditor['view'], from: number, to = from) {
  const size = view.state.doc.content.size;
  const a = Math.max(0, Math.min(size, from));
  const b = Math.max(0, Math.min(size, to));
  view.dispatch(view.state.tr.setSelection(TextSelection.between(view.state.doc.resolve(a), view.state.doc.resolve(b))));
}

function posOf(view: RichEditor['view'], text: string): number {
  let found = -1;
  view.state.doc.descendants((n, pos) => {
    if (found >= 0) return false;
    if (n.isText && n.text!.includes(text)) found = pos + n.text!.indexOf(text);
    return true;
  });
  if (found < 0) throw new Error(`"${text}" not in the document`);
  return found;
}

describe('rich editor', () => {
  it('opens a note without changing it', async () => {
    for (const text of Object.values(SAMPLES)) {
      const { editor, ytext } = make(text);
      await flush();
      expect(ytext.toString()).toBe(text);
      expect(editor.markdown()).toBe(text);
    }
  });

  it('rewrites only the paragraph that was edited', async () => {
    const { editor, ytext, view } = make(SAMPLES.dla);
    const at = posOf(view, 'Megapixels') + 'Megapixels'.length;
    view.dispatch(view.state.tr.insertText(' (MP)', at));
    await flush();
    expect(ytext.toString()).toBe(SAMPLES.dla.replace('Mp = Megapixels', 'Mp = Megapixels (MP)'));
    expect(editor.markdown()).toBe(ytext.toString());
  });

  it('keeps an empty line and a trailing space while someone else edits elsewhere', async () => {
    const remote = new Y.Doc();
    const { editor, ydoc, ytext, view } = make('One\n\nTwo\n');
    sync(ydoc, remote);
    // Type "Two " (with the space) and start a new, still empty paragraph after "One".
    view.dispatch(view.state.tr.insertText(' ', posOf(view, 'Two') + 3));
    select(view, posOf(view, 'One') + 3);
    view.someProp('handleKeyDown', (f) => f(view, new KeyboardEvent('keydown', { key: 'Enter' })));
    view.someProp('handleKeyDown', (f) => f(view, new KeyboardEvent('keydown', { key: 'Enter' })));
    const caret = view.state.selection.head;
    sync(ydoc, remote);
    const rt = remote.getText('content');
    rt.insert(rt.length, '\nThree\n');
    sync(remote, ydoc);
    await flush();
    expect(view.state.selection.head).toBe(caret);
    expect(view.state.selection.$head.parent.content.size).toBe(0);
    view.dispatch(view.state.tr.insertText('New'));
    view.dispatch(view.state.tr.insertText('2', posOf(view, 'Two ') + 4));
    expect(ytext.toString()).toBe('One\n\nNew\n\nTwo 2\n\nThree\n');
    expect(editor.markdown()).toBe(ytext.toString());
  });

  it('does not lose an edit that arrives while typing', async () => {
    const remote = new Y.Doc();
    const { editor, ydoc, ytext, view } = make('Alpha\n\nBeta\n');
    sync(ydoc, remote);
    remote.getText('content').insert(0, 'Zero\n\n');
    sync(remote, ydoc); // the change is in the shared text, not yet in the editor
    view.dispatch(view.state.tr.insertText('!', posOf(view, 'Beta') + 4));
    await flush();
    expect(ytext.toString()).toBe('Zero\n\nAlpha\n\nBeta!\n');
    expect(editor.markdown()).toBe(ytext.toString());
    expect(view.state.doc.textContent).toBe('ZeroAlphaBeta!');
  });

  it('waits for the word being composed before changing its line', async () => {
    const remote = new Y.Doc();
    const { editor, ydoc, ytext, view } = make('Alpha\n\nBeta\n');
    sync(ydoc, remote);
    select(view, posOf(view, 'Beta') + 2);
    const input = (view as unknown as { input: { composing: boolean } }).input;
    input.composing = true;
    const rt = remote.getText('content');
    rt.insert(rt.toString().indexOf('Beta') + 4, ' gamma');
    rt.insert(0, 'Top ');
    sync(remote, ydoc);
    await flush();
    expect(view.state.doc.textContent).toBe('AlphaBeta'); // not yet
    view.dispatch(view.state.tr.insertText('x', posOf(view, 'Beta') + 2));
    input.composing = false;
    await new Promise((r) => setTimeout(r, 200));
    expect(ytext.toString()).toBe('Top Alpha\n\nBexta gamma\n');
    expect(editor.markdown()).toBe(ytext.toString());
  });

  it('links web addresses as they are typed', async () => {
    const { ytext, view } = make('See\n');
    view.dispatch(view.state.tr.insertText(' https://example.com and more', posOf(view, 'See') + 3));
    expect(ytext.toString()).toBe('See https://example.com and more\n');
    const marks = view.state.doc.resolve(posOf(view, 'example')).marks();
    expect(marks.map((m) => m.type.name)).toEqual(['link']);
    const { shown, saved } = looks(view, ytext.toString());
    expect(shown).toBe(saved);
  });

  it('formats with the toolbar commands', async () => {
    const { editor, ytext, view } = make('Plain words here\n');
    const p = posOf(view, 'words');
    select(view, p, p + 5);
    editor.exec('bold');
    expect(ytext.toString()).toBe('Plain **words** here\n');
    select(view, p + 1);
    editor.exec('h2');
    expect(ytext.toString()).toBe('## Plain **words** here\n');
    editor.exec('task');
    expect(ytext.toString()).toBe('- [ ] Plain **words** here\n');

    editor.exec('toggleDone');
    expect(ytext.toString()).toBe('- [x] Plain **words** here\n');
    // A paragraph after a list joins the list when it becomes a list item.
    select(view, view.state.doc.content.size - 2);
    view.someProp('handleKeyDown', (f) => f(view, new KeyboardEvent('keydown', { key: 'Enter' })));
    view.someProp('handleKeyDown', (f) => f(view, new KeyboardEvent('keydown', { key: 'Enter' })));
    view.dispatch(view.state.tr.insertText('Next'));
    expect(ytext.toString()).toBe('- [x] Plain **words** here\n\nNext\n');
    editor.exec('task');
    expect(ytext.toString()).toBe('- [x] Plain **words** here\n- [ ] Next\n');
    expect(view.state.doc.childCount).toBe(1);
  });

  it('makes lines into list items one by one, like Evernote', async () => {
    const { editor, ytext, view } = make('Milk\nEggs\nBread\n\nAfter\n');
    select(view, posOf(view, 'Eggs'), posOf(view, 'Bread') + 2);
    editor.exec('bullet');
    expect(ytext.toString()).toBe('Milk\n\n- Eggs\n- Bread\n\nAfter\n');
  });

  it('turns Enter into a line break, and a second Enter into a new paragraph', async () => {
    const { ytext, view } = make('First\n');
    select(view, posOf(view, 'First') + 5);
    const enter = (view.someProp('handleKeyDown', (f) => f(view, new KeyboardEvent('keydown', { key: 'Enter' }))) ?? false) as boolean;
    expect(enter).toBe(true);
    view.dispatch(view.state.tr.insertText('Second'));
    expect(ytext.toString()).toBe('First\nSecond\n');
    view.someProp('handleKeyDown', (f) => f(view, new KeyboardEvent('keydown', { key: 'Enter' })));
    view.someProp('handleKeyDown', (f) => f(view, new KeyboardEvent('keydown', { key: 'Enter' })));
    view.dispatch(view.state.tr.insertText('Third'));
    expect(ytext.toString()).toBe('First\nSecond\n\nThird\n');
  });

  it('inserts math, tables and links', async () => {
    const { editor, ytext, view } = make('Start\n');
    select(view, view.state.doc.content.size - 1);
    editor.exec('mathBlock', { tex: 'E = mc^2' });
    expect(ytext.toString()).toBe('Start\n\n$$ E = mc^2 $$\n');
    editor.exec('table', { rows: 2, cols: 2 });
    expect(ytext.toString()).toContain('|  |  |\n| --- | --- |\n|  |  |');
    const p = posOf(view, 'Start');
    select(view, p, p + 5);
    editor.exec('link', { href: 'https://example.com/a b' });
    expect(ytext.toString().startsWith('[Start](<https://example.com/a b>)')).toBe(true);
  });

  it('applies a collaborator’s edits without moving the cursor', async () => {
    const remote = new Y.Doc();
    const { editor, ydoc, ytext, view } = make(SAMPLES.dla);
    sync(ydoc, remote);
    const caret = posOf(view, 'Actual DLA');
    select(view, caret + 3);
    const rt = remote.getText('content');
    rt.insert(0, 'Note from the web\n\n');
    rt.insert(rt.toString().indexOf('Megapixels') + 10, ' (MP)');
    sync(remote, ydoc);
    await flush();
    expect(editor.markdown()).toBe(ytext.toString());
    expect(view.state.selection.head).toBe(posOf(view, 'Actual DLA') + 3);
    expect(parseDocument(ytext.toString()).doc.eq(view.state.doc)).toBe(true);
  });

  it('keeps the raw text of blocks it cannot show', async () => {
    const raw = '<details>\n<summary>More</summary>\nHidden\n</details>\n\nText\n';
    const { ytext, view } = make(raw);
    view.dispatch(view.state.tr.insertText('!', posOf(view, 'Text') + 4));
    expect(ytext.toString()).toBe('<details>\n<summary>More</summary>\nHidden\n</details>\n\nText!\n');
  });

  // Found by the fuzz tests below.
  it('does not let a new divider turn the top of a note into front matter', async () => {
    const { editor, ytext, view } = make('---\ntags: [a, ---\n');
    select(view, view.state.doc.content.size);
    editor.exec('rule');
    await flush();
    const doc = parseDocument(ytext.toString()).doc;
    expect(doc.firstChild!.type).toBe(schema.nodes.horizontal_rule);
    expect(looks(view, ytext.toString()).saved).toBe(looks(view, ytext.toString()).shown);
  });

  it('keeps the text after bold that covers only spaces and a line break', async () => {
    const strong = schema.marks.strong.create();
    const p = schema.nodes.paragraph.create(null, [
      schema.text('Total 2.'),
      schema.text(' ', [strong]),
      schema.nodes.hard_break.create(null, null, [strong]),
      schema.text(' ', [strong]),
      schema.text(' $10 more'),
    ]);
    expect(serializeChecked(p)).toContain('$10 more');
  });

  it('maps cursors between the Markdown and the editor to the character', () => {
    const md = '# Shopping\n\n- [ ] Coffee beans\n- [ ] Parmesan, the **good** one\n- [ ] Bread\n\n| A | B |\n| --- | --- |\n| left | right |\n';
    const model = parseDocument(md);
    const { text, ranges } = serializeWithRanges(model);
    expect(text).toBe(md);
    const view = { state: { doc: model.doc } } as unknown as RichEditor['view'];
    // The end of each of these in the Markdown is the end of it in the editor, and back.
    for (const word of ['Shopping', 'Coffee beans', 'Parmesan', ' one', 'Bread', 'left', 'right']) {
      const offset = md.indexOf(word) + word.length;
      const pos = posOf(view, word) + word.length;
      expect(mdOffsetToPos(model.doc, ranges, offset, text), word).toBe(pos);
      expect(posToMdOffset(model.doc, ranges, pos, text), word).toBe(offset);
    }
  });

  it('closes a code block that was never closed once something follows it', async () => {
    const { editor, ytext, view } = make('~~~ js\nlet a = 1\n');
    select(view, view.state.doc.content.size);
    editor.exec('rule');
    await flush();
    const now = looks(view, ytext.toString());
    expect(now.saved).toBe(now.shown);
    expect(ytext.toString()).toBe('~~~ js\nlet a = 1\n~~~\n\n---\n');
  });

  it('writes italic that starts inside bold and goes on after it', () => {
    const strong = schema.marks.strong.create();
    const em = schema.marks.em.create();
    const p = schema.nodes.paragraph.create(null, [schema.text('x '), schema.text('bold ', [strong]), schema.text('both', [em, strong]), schema.text('italic', [em])]);
    const out = serializeChecked(p);
    expect(out).toBe('x **bold *both***_italic_');
    expect(canonical(parseDocument(out).doc.firstChild!)).toBe(canonical(p));
  });

  it('edits the link the cursor is in instead of adding another', async () => {
    const { editor, ytext, view } = make('See [the docs](https://a.example) here\n');
    select(view, posOf(view, 'docs') + 2);
    editor.exec('link', { href: 'https://b.example', text: 'the manual' });
    await flush();
    expect(ytext.toString()).toBe('See [the manual](https://b.example) here\n');
  });

  it('does not put bold inside an <address> link', () => {
    const link = schema.marks.link.create({ href: 'https://x.example', auto: 'autolink' });
    const strong = schema.marks.strong.create();
    const p = schema.nodes.paragraph.create(null, [schema.text('see '), schema.text('https://x.example', [link, strong]), schema.text('.')]);
    const out = serializeChecked(p);
    expect(out).not.toContain('<**');
    expect(canonical(parseDocument(out).doc.firstChild!)).toBe(canonical(p));
  });

  it('keeps a line break after a formula that is still empty', () => {
    const p = schema.nodes.paragraph.create(null, [schema.nodes.math_inline.create({ tex: '' }), schema.nodes.hard_break.create(), schema.text('x')]);
    expect(serializeChecked(p)).toBe('\\\nx');
  });
});

// ---------------------------------------------------------------- fuzzing

const word = fc.stringMatching(/^[a-zA-Z]{1,7}$/);
const plain = fc
  .array(fc.oneof(word, word, fc.constantFrom(' $5 and $10', ' C_f', ' a == b', ' #tag', ' 3 < 4', ' x*y', ' [ref]', ' 2. ', ' ~ ', ' \\ ')), {
    minLength: 1,
    maxLength: 6,
  })
  .map((a) => a.join(' ').trim() || 'x');
const inline = fc.oneof(
  { weight: 4, arbitrary: plain },
  plain.map((t) => `**${t}**`),
  plain.map((t) => `*${t}*`),
  plain.map((t) => `_${t}_`),
  plain.map((t) => `~~${t}~~`),
  plain.map((t) => `==${t}==`),
  word.map((t) => `\`${t}\``),
  fc.tuple(plain, word).map(([t, w]) => `[${t}](https://x.example/${w})`),
  word.map((w) => `[[${w} note]]`),
  word.map((w) => `$${w}^2$`),
  word.map((w) => `https://${w}.example.com`),
  word.map((w) => `![${w}](_resources/${w}.png)`),
);
const line = fc.array(inline, { minLength: 1, maxLength: 4 }).map((a) => a.join(' '));
const block = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.array(line, { minLength: 1, maxLength: 3 }).map((ls) => ls.join('\n')),
  },
  fc.tuple(fc.integer({ min: 1, max: 3 }), line).map(([l, t]) => `${'#'.repeat(l)} ${t}`),
  fc.array(line, { minLength: 1, maxLength: 4 }).map((items) => items.map((i) => `- ${i}`).join('\n')),
  fc.array(fc.tuple(fc.boolean(), line), { minLength: 1, maxLength: 4 }).map((items) => items.map(([c, i]) => `- [${c ? 'x' : ' '}] ${i}`).join('\n')),
  fc.array(line, { minLength: 1, maxLength: 3 }).map((items) => items.map((i, n) => `${n + 1}. ${i}`).join('\n')),
  fc.tuple(line, line).map(([a, b]) => `- ${a}\n  - ${b}`),
  line.map((t) => `> ${t}`),
  fc.tuple(fc.constantFrom('', 'js'), fc.array(word, { maxLength: 4 })).map(([lang, ws]) => `\`\`\`${lang}\n${ws.join(' ')}\n\`\`\``),
  fc.constantFrom('$$ x^2 $$', '$$\n\\frac{a}{b}\n$$', '$$ { 47 \\over C_f \\sqrt{Mp} } $$'),
  fc.constantFrom('---', '***'),
  fc.tuple(fc.integer({ min: 1, max: 3 }), fc.integer({ min: 1, max: 3 }), word).map(([r, c, w]) => {
    const row = (x: string) => `| ${Array.from({ length: c }, () => x).join(' | ')} |`;
    return [row('H'), `| ${Array.from({ length: c }, () => '---').join(' | ')} |`, ...Array.from({ length: r }, () => row(w))].join('\n');
  }),
  fc.constantFrom('<div>\nhtml\n</div>'),
);
const markdownDoc = fc
  .tuple(
    fc.array(block, { minLength: 1, maxLength: 7 }),
    fc.array(fc.constantFrom('\n\n', '\n\n', '\n\n\n', '\n'), {
      minLength: 7,
      maxLength: 7,
    }),
    fc.boolean(),
  )
  .map(([blocks, seps, fm]) => (fm ? '---\ntags: [a, b]\n---\n\n' : '') + blocks.map((b, i) => (i ? seps[i] : '') + b).join('') + '\n');

// Random everywhere but in CI, where a fixed seed keeps the build reproducible (FUZZ_SEED
// replays a run; FUZZ_RUNS makes it longer).
const SEED = process.env.FUZZ_SEED ? { seed: Number(process.env.FUZZ_SEED) } : process.env.CI ? { seed: 20261205 } : {};

describe('fuzzing', () => {
  it('round-trips random Markdown byte for byte', () => {
    fc.assert(
      fc.property(markdownDoc, (md) => {
        expect(serializeDocument(parseDocument(md))).toBe(md);
      }),
      { numRuns: 500, ...SEED },
    );
  });

  it('re-serializes random blocks faithfully', () => {
    fc.assert(
      fc.property(markdownDoc, (md) => {
        parseDocument(md).doc.forEach((node) => {
          if (node.type === schema.nodes.front_matter || node.type === schema.nodes.html_block) return;
          const out = serializeChecked(node);
          const again = parseDocument(out).doc;
          expect(again.childCount, out).toBe(1);
          expect(canonical(again.firstChild!), out).toBe(canonical(node));
        });
      }),
      { numRuns: 400, ...SEED },
    );
  });

  const COMMAND_NAMES = [
    'bold',
    'italic',
    'strike',
    'highlight',
    'code',
    'h1',
    'h2',
    'h3',
    'paragraph',
    'bullet',
    'ordered',
    'task',
    'toggleDone',
    'indent',
    'outdent',
    'quote',
    'codeBlock',
    'rule',
    'mathInline',
    'undo',
    'redo',
  ];
  const step = fc.oneof(
    fc.record({
      kind: fc.constant('type' as const),
      at: fc.nat(),
      text: fc.oneof(word, fc.constantFrom(' ', '*', '_', '$', '#', '- ', '1. ', '==', '`', '\\', '[', ']', '|')),
    }),
    fc.record({
      kind: fc.constant('delete' as const),
      at: fc.nat(),
      len: fc.integer({ min: 1, max: 8 }),
    }),
    fc.record({
      kind: fc.constant('command' as const),
      at: fc.nat(),
      len: fc.integer({ min: 0, max: 12 }),
      name: fc.constantFrom(...COMMAND_NAMES),
    }),
    fc.record({ kind: fc.constant('enter' as const), at: fc.nat() }),
    fc.record({
      kind: fc.constant('remoteInsert' as const),
      at: fc.nat(),
      text: fc.oneof(word, fc.constantFrom('\n', '\n\n', '- ', '**', '$x$ ', '| a |')),
    }),
    fc.record({
      kind: fc.constant('remoteDelete' as const),
      at: fc.nat(),
      len: fc.integer({ min: 1, max: 6 }),
    }),
    fc.record({ kind: fc.constant('sync' as const) }),
    fc.record({ kind: fc.constant('shiftEnter' as const), at: fc.nat() }),
  );

  it('keeps the editor and the shared text identical through random edits from both sides', async () => {
    await fc.assert(
      fc.asyncProperty(markdownDoc, fc.array(fc.tuple(step, fc.boolean()), { minLength: 1, maxLength: 15 }), async (md, steps) => {
        const remote = new Y.Doc();
        const { editor, ydoc, ytext, view } = make(md);
        editors.splice(editors.indexOf(editor), 1);
        try {
          sync(ydoc, remote);
          const rtext = remote.getText('content');
          for (const [s, wait] of steps) {
            const size = view.state.doc.content.size;
            if (s.kind === 'type') {
              const pos = s.at % (size + 1);
              const $p = view.state.doc.resolve(pos);
              if ($p.parent.inlineContent) view.dispatch(view.state.tr.insertText(s.text, pos));
            } else if (s.kind === 'delete') {
              const from = s.at % (size + 1);
              const to = Math.min(size, from + s.len);
              try {
                view.dispatch(view.state.tr.delete(from, to));
              } catch {
                /* some ranges can't be deleted as-is; ProseMirror refuses them */
              }
            } else if (s.kind === 'command') {
              const from = s.at % (size + 1);
              select(view, from, from + s.len);
              editor.exec(s.name);
            } else if (s.kind === 'enter' || s.kind === 'shiftEnter') {
              select(view, s.at % (size + 1));
              view.someProp('handleKeyDown', (f) =>
                f(
                  view,
                  new KeyboardEvent('keydown', {
                    key: 'Enter',
                    shiftKey: s.kind === 'shiftEnter',
                  }),
                ),
              );
            } else if (s.kind === 'remoteInsert') {
              rtext.insert(s.at % (rtext.length + 1), s.text);
            } else if (s.kind === 'remoteDelete') {
              const at = s.at % (rtext.length + 1);
              rtext.delete(at, Math.min(s.len, rtext.length - at));
            } else sync(ydoc, remote);
            // What the editor shows is what its Markdown says. (Markdown can't close emphasis
            // between punctuation and a letter, "*C_*y"; there a space is added: "*C_* y".)
            const now = looks(view, editor.markdown());
            if (now.shown !== now.saved) {
                const loose = looks(view, editor.markdown(), true);
                expect(loose.shown, editor.markdown()).toBe(loose.saved);
              }
            if (!wait) continue;
            await flush();
            // And once it has caught up, that Markdown is the shared text.
            expect(editor.markdown()).toBe(ytext.toString());
          }
          sync(ydoc, remote);
          await flush();
          expect(rtext.toString()).toBe(ytext.toString());
          expect(editor.markdown()).toBe(ytext.toString());
          // What's in the shared text reads back as the same document.
          const final = ytext.toString();
          expect(serializeDocument(parseDocument(final))).toBe(final);
        } finally {
          editor.destroy();
          view.dom.parentElement?.remove();
        }
      }),
      {
        numRuns: Number(process.env.FUZZ_RUNS) || 150,
        interruptAfterTimeLimit: 240_000,
        markInterruptAsFailure: false,
        ...SEED,
      },
    );
  }, 600_000);
});
