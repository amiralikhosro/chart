import { autocompletion, type Completion, type CompletionContext } from '@codemirror/autocomplete';
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { linter, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import type { Extension, Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import type { Engine } from '../engine';
import type { Diagnostic } from '../scripts';

const KEYWORDS = new Set(['indicator', 'strategy', 'let', 'var', 'if', 'else', 'and', 'or', 'not']);
const ATOMS = new Set(['true', 'false', 'na']);

/** Tokenizer for highlighting (the real parser runs in WASM for diagnostics). */
export const chartscriptLanguage = StreamLanguage.define<{ inString: string | null }>({
  name: 'chartscript',
  startState: () => ({ inString: null }),
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match('//')) {
      stream.skipToEnd();
      return 'comment';
    }
    const ch = stream.peek();
    if (ch === '"' || ch === "'") {
      stream.next();
      while (!stream.eol()) {
        const c = stream.next();
        if (c === '\\') stream.next();
        else if (c === ch) break;
      }
      return 'string';
    }
    if (stream.match(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?/)) return 'atom';
    if (stream.match(/^\d[\d_]*(\.\d+)?([eE][+-]?\d+)?/) || stream.match(/^\.\d+/)) return 'number';
    if (stream.match(/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)?/)) {
      const word = stream.current();
      if (KEYWORDS.has(word)) return 'keyword';
      if (ATOMS.has(word)) return 'atom';
      if (word.includes('.')) return 'variableName.special';
      if (
        [
          'open',
          'high',
          'low',
          'close',
          'volume',
          'time',
          'bar_index',
          'last_bar_index',
          'hl2',
          'hlc3',
          'ohlc4',
        ].includes(word)
      ) {
        return 'variableName.special';
      }
      return stream.peek() === '(' ? 'variableName.function' : 'variableName';
    }
    if (stream.match(/^(:=|==|!=|<=|>=|[-+*/%<>=?:])/)) return 'operator';
    stream.next();
    return null;
  },
  languageData: { commentTokens: { line: '//' } },
});

/** Colors come from the app's CSS tokens so the editor follows light/dark. */
const highlight = HighlightStyle.define([
  { tag: t.keyword, color: 'var(--color-study-3)', fontWeight: '600' },
  { tag: t.comment, color: 'var(--color-fg-muted)', fontStyle: 'italic' },
  { tag: t.string, color: 'var(--color-study-2)' },
  { tag: t.number, color: 'var(--color-study-4)' },
  { tag: t.atom, color: 'var(--color-study-5)' },
  { tag: t.special(t.variableName), color: 'var(--color-accent)' },
  { tag: t.function(t.variableName), color: 'var(--color-accent)' },
  { tag: t.operator, color: 'var(--color-fg-muted)' },
]);

export const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '13px',
    backgroundColor: 'var(--color-bg)',
    color: 'var(--color-fg)',
  },
  '.cm-content': { fontFamily: 'var(--font-mono)', caretColor: 'var(--color-fg)' },
  '.cm-gutters': {
    backgroundColor: 'var(--color-surface)',
    color: 'var(--color-fg-muted)',
    border: 'none',
  },
  '.cm-activeLine': {
    backgroundColor: 'color-mix(in oklch, var(--color-surface-raised) 40%, transparent)',
  },
  '.cm-activeLineGutter': { backgroundColor: 'var(--color-surface-raised)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
    backgroundColor: 'color-mix(in oklch, var(--color-accent) 30%, transparent) !important',
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--color-surface)',
    border: '1px solid var(--color-border)',
    color: 'var(--color-fg)',
  },
  '.cm-tooltip-autocomplete ul li[aria-selected]': {
    backgroundColor: 'var(--color-surface-raised)',
    color: 'var(--color-fg)',
  },
});

/** 1-based line/col (exclusive end) → document offsets. */
export function toRange(doc: Text, d: Pick<Diagnostic, 'line' | 'col' | 'endLine' | 'endCol'>) {
  const clampLine = (n: number) => doc.line(Math.min(Math.max(1, n), doc.lines));
  const a = clampLine(d.line);
  const b = clampLine(d.endLine || d.line);
  const from = Math.min(a.to, a.from + Math.max(0, d.col - 1));
  const to = Math.max(from, Math.min(b.to, b.from + Math.max(0, (d.endCol || d.col) - 1)));
  return { from, to: to === from ? Math.min(from + 1, doc.length) : to };
}

interface Builtins {
  funcs: {
    name: string;
    params: { name: string; ty: string; optional: boolean }[];
    ret: string;
    doc: string;
  }[];
  values: { name: string; ty: string; doc: string }[];
}

function completions(engine: Engine): Completion[] {
  const b = JSON.parse(engine.script_builtins()) as Builtins;
  const kw = [...KEYWORDS, ...ATOMS].map((label) => ({ label, type: 'keyword' }));
  const funcs = b.funcs.map((f) => ({
    label: f.name,
    type: 'function',
    detail: `(${f.params.map((p) => (p.optional ? `${p.name}?` : p.name)).join(', ')})${f.ret === 'void' ? '' : ` → ${f.ret}`}`,
    info: f.doc,
    apply: `${f.name}(`,
  }));
  const values = b.values.map((v) => ({
    label: v.name,
    type: 'variable',
    detail: v.ty,
    info: v.doc,
  }));
  return [...kw, ...funcs, ...values];
}

/** Language support: highlighting, compiler diagnostics, builtin completion. */
export function chartscript(engine: Engine, onDiagnostics: (d: Diagnostic[]) => void): Extension[] {
  const options = completions(engine);
  return [
    chartscriptLanguage,
    syntaxHighlighting(highlight),
    editorTheme,
    linter(
      (view) => {
        const result = JSON.parse(engine.check_script(view.state.doc.toString())) as {
          diagnostics: Diagnostic[];
        };
        onDiagnostics(result.diagnostics);
        return result.diagnostics.map((d): CmDiagnostic => ({
          ...toRange(view.state.doc, d),
          severity: d.severity,
          message: d.message,
        }));
      },
      { delay: 250 },
    ),
    autocompletion({
      override: [
        (ctx: CompletionContext) => {
          const word = ctx.matchBefore(/[A-Za-z_][\w.]*/);
          if (!word || (word.from === word.to && !ctx.explicit)) return null;
          return { from: word.from, options, validFor: /^[\w.]*$/ };
        },
      ],
    }),
  ];
}
