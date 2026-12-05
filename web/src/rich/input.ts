import { InputRule, inputRules } from 'prosemirror-inputrules';
import { keymap } from 'prosemirror-keymap';
import { baseKeymap, chainCommands, joinBackward, selectNodeBackward, deleteSelection } from 'prosemirror-commands';
import { redo, undo } from 'prosemirror-history';
import { goToNextCell } from 'prosemirror-tables';
import type { MarkType } from 'prosemirror-model';
import { type Command, type EditorState, NodeSelection, type Plugin, TextSelection, type Transaction } from 'prosemirror-state';
import { schema } from './schema';
import {
  COMMANDS,
  enterInList,
  enterLineBreak,
  exitHeading,
  indent,
  insertHardBreak,
  isolateLines,
  outdent,
  setHeading,
  toggle,
  toggleList,
  toggleQuote,
  toggleTaskDone,
} from './commands';

const N = schema.nodes;
const M = schema.marks;
const OBJ = '￼';

// ---------------------------------------------------------------- typing Markdown

/**
 * A rule that fires when a line starts with some Markdown (after a line break counts as the
 * start of a line). The typed marker is removed and `apply` runs on the isolated line.
 */
function lineStartRule(re: RegExp, apply: (state: EditorState, match: RegExpMatchArray) => Command | null): InputRule {
  return new InputRule(new RegExp(`(?:^|${OBJ})${re.source}$`), (state, match, start, end) => {
    const $start = state.doc.resolve(start);
    if ($start.parent.type !== N.paragraph) return null;
    for (let d = $start.depth; d > 0; d--) if ($start.node(d).type === N.code_block) return null;
    const lineStart = match[0].startsWith(OBJ) ? start + 1 : start;
    const cmd = apply(state, match);
    if (!cmd) return null;
    // Remove the typed marker (but keep the character just typed out of it).
    const tr = state.tr.delete(lineStart, end);
    tr.setSelection(TextSelection.create(tr.doc, lineStart));
    const s1 = state.apply(tr);
    const iso = isolateLines(s1, false);
    let s2 = s1;
    if (iso) {
      for (const step of iso.steps) tr.step(step);
      tr.setSelection(iso.selection.getBookmark().resolve(tr.doc));
      s2 = s1.apply(iso);
    }
    let ok = false;
    cmd(s2, (tr2) => {
      for (const step of tr2.steps) tr.step(step);
      tr.setSelection(tr2.selection.getBookmark().resolve(tr.doc));
      ok = true;
    });
    return ok ? tr : null;
  });
}

function markRule(re: RegExp, type: MarkType): InputRule {
  return new InputRule(re, (state, match, start, end) => {
    const inner = match[2];
    if (!inner || /^\s|\s$/.test(inner)) return null;
    const $start = state.doc.resolve(start);
    if ($start.parent.type.spec.code) return null;
    if (M.code.isInSet($start.marks())) return null;
    const lead = match[1] ?? '';
    const from = start + lead.length;
    const tr = state.tr.replaceWith(from, end, schema.text(inner, [...$start.marks(), type.create()]));
    tr.removeStoredMark(type);
    return tr;
  });
}

function rules(): Plugin {
  return inputRules({
    rules: [
      lineStartRule(/(#{1,3})\s/, (_s, m) => setHeading(m[1].length)),
      lineStartRule(/\[([ xX]?)\]\s/, () => toggleList('task')),
      lineStartRule(/[-+*]\s\[([ xX]?)\]\s/, () => toggleList('task')),
      lineStartRule(/[-+*]\s/, () => toggleList('bullet')),
      lineStartRule(/(\d{1,9})[.)]\s/, () => toggleList('ordered')),
      lineStartRule(/>\s/, () => toggleQuote),
      lineStartRule(/```/, () => COMMANDS.codeBlock({})),
      lineStartRule(/(?:---|\*\*\*|___)\s/, () => COMMANDS.rule({})),
      lineStartRule(/\$\$\s/, () => COMMANDS.mathBlock({})),
      markRule(/(^|[^*\w])\*\*([^*\n]+)\*\*$/, M.strong),
      markRule(/(^|[^_\w])__([^_\n]+)__$/, M.strong),
      markRule(/(^|[^*\w])\*([^*\n]+)\*$/, M.em),
      markRule(/(^|[^_\w])_([^_\n]+)_$/, M.em),
      markRule(/(^|[^~])~~([^~\n]+)~~$/, M.strike),
      markRule(/(^|[^=])==([^=\n]+)==$/, M.highlight),
      markRule(/(^|[^`])`([^`\n]+)`$/, M.code),
      new InputRule(/(^|[^$\\\w])\$([^$\s][^$]*[^$\s]|[^$\s])\$$/, (state, match, start, end) => {
        const $start = state.doc.resolve(start);
        if ($start.parent.type.spec.code || M.code.isInSet($start.marks())) return null;
        const from = start + match[1].length;
        return state.tr.replaceWith(from, end, N.math_inline.create({ tex: match[2] }));
      }),
    ],
  });
}

// ---------------------------------------------------------------- keys

/** Backspace right after a task's checkbox (at the start of its text) turns it back into a plain item. */
const backspaceTask: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset !== 0) return false;
  const item = $from.depth >= 2 ? $from.node($from.depth - 1) : null;
  if (!item || item.type !== N.list_item || item.attrs.checked === null || $from.index($from.depth - 1) !== 0) return false;
  if (dispatch) dispatch(state.tr.setNodeMarkup($from.before($from.depth - 1), undefined, { ...item.attrs, checked: null }));
  return true;
};

/** Backspace at the start of a heading turns it into a paragraph. */
const backspaceHeading: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset !== 0 || $from.parent.type !== N.heading) return false;
  if (dispatch) dispatch(state.tr.setBlockType($from.before(), $from.after(), N.paragraph));
  return true;
};

/** Backspace next to math deletes it as one piece (instead of opening it). */
const backspaceAtom: Command = (state, dispatch) => {
  if (state.selection instanceof NodeSelection) return deleteSelection(state, dispatch);
  return false;
};

export function keys(onSave?: () => void): Plugin[] {
  const mod: Record<string, Command> = {
    'Mod-z': undo,
    'Mod-y': redo,
    'Shift-Mod-z': redo,
    'Mod-b': toggle(M.strong),
    'Mod-i': toggle(M.em),
    'Mod-e': toggle(M.code),
    'Mod-Shift-x': toggle(M.strike),
    'Mod-Shift-h': toggle(M.highlight),
    'Mod-Enter': toggleTaskDone,
    'Mod-Alt-1': COMMANDS.h1({}),
    'Mod-Alt-2': COMMANDS.h2({}),
    'Mod-Alt-3': COMMANDS.h3({}),
    'Mod-Alt-0': COMMANDS.paragraph({}),
    'Mod-Shift-8': COMMANDS.bullet({}),
    'Mod-Shift-7': COMMANDS.ordered({}),
    'Mod-Shift-9': COMMANDS.task({}),
    Enter: chainCommands(enterInList, exitHeading, enterLineBreak),
    'Shift-Enter': insertHardBreak,
    Tab: chainCommands(goToNextCell(1), indent, () => true),
    'Shift-Tab': chainCommands(goToNextCell(-1), outdent, () => true),
    Backspace: chainCommands(backspaceAtom, backspaceTask, backspaceHeading, joinBackward, selectNodeBackward),
  };
  if (onSave) mod['Mod-s'] = () => {
    onSave();
    return true;
  };
  return [rules(), keymap(mod), keymap(baseKeymap)];
}

export type { Transaction };
