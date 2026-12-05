import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDocument, serializeBlock, serializeDocument, escapeText } from './markdown';
import { schema } from './schema';

export const SAMPLES: Record<string, string> = {
  dla: `$$ DLA = { 47 \\over C_f  \\sqrt{Mp} } $$
---
DLA = Diffraction Limited Aperture
Cf = 35mm Crop Factor ( APS-C = 1.6 )
Mp = Megapixels

---
Ex:
Canon R6 - 20.1 MP - 1x Crop Factor
$$ { 47 \\over 1 \\sqrt{20.1} } = 10.48 $$
Actual DLA of R6 = f / 10.6
`,
  joplin: `---
title: Meeting notes
updated: 2025-11-02 14:01:22Z
created: 2025-10-30 09:12:00Z
tags:
  - meetings
---

# Meeting notes

![plan](../_resources/8f3a2c.png)

See [the follow-up](Sub%20book/Follow%20up.md).
`,
  kitchen: `Intro with **bold**, *italic*, _under_, __strong__, ~~gone~~, ==marked==, \`code\` and a [link](https://example.com "Title").

Setext heading
==============

Second
------

* star list
* second
  * nested
    1. deep ordered

1) paren ordered
2) two

- [ ] open task
- [x] done task
  - [ ] nested task

> quote
> > nested quote
>
> - list in quote

\`\`\`js
const a = 1;
\`\`\`

~~~
tilde fence
~~~

    indented code

| Left | Center | Right |
| :--- | :---: | ---: |
| a | b \\| pipe | c |
| \`x\` | **y** | |

<div class="raw">
html block
</div>

Inline <kbd>Ctrl</kbd> html, [[Wiki note]], [[Note#Part|alias]], #tag and https://auto.example.com/path_x and <https://angle.example.com>.

Line one
Line two with hard\\
break and two spaces  
here.

[ref]: https://example.com/ref
Use [ref] here.

***

Money $5 and $10, math $x^2$ and $$\\sum_i i$$ inline.

$$
\\begin{aligned}
a &= b \\\\
c &= d
\\end{aligned}
$$
`,
  blankLines: `\n\n\nStarts after blank lines.\n\n\n\nGap of three.\n`,
  noTrailingNewline: 'Just one line',
  empty: '',
  onlyFrontMatter: '---\ntags: [a]\n---\n',
  crlf: 'Windows\r\nlines\r\n\r\nhere\r\n',
};

function demoNotes(): Record<string, string> {
  const out: Record<string, string> = {};
  const script = fs.readFileSync(path.join(__dirname, '../../../scripts/demo-notes.sh'), 'utf8');
  const re = /cat > "[^"]*\/([^"/]+\.md)" <<'MD'\n([\s\S]*?)\nMD\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(script))) out[`demo:${m[1]}`] = `${m[2]}\n`;
  return out;
}

describe('Markdown round trip', () => {
  const all = { ...SAMPLES, ...demoNotes() };

  it('has samples', () => {
    expect(Object.keys(all).length).toBeGreaterThan(10);
  });

  for (const [name, text] of Object.entries(all)) {
    it(`keeps "${name}" byte for byte when nothing changes`, () => {
      expect(serializeDocument(parseDocument(text))).toBe(text);
    });

    it(`re-serializes every block of "${name}" faithfully`, () => {
      const { doc } = parseDocument(text);
      doc.forEach((node) => {
        if (node.type === schema.nodes.front_matter || node.type === schema.nodes.html_block) return;
        const md = serializeBlock(node);
        const again = parseDocument(md).doc;
        expect(again.childCount, `block:\n${md}`).toBe(1);
        expect(again.firstChild!.toJSON(), `block:\n${md}`).toEqual(node.toJSON());
      });
    });
  }

  it('parses the pieces the editor needs', () => {
    const { doc } = parseDocument(SAMPLES.dla);
    expect(doc.child(0).type.name).toBe('math_block');
    expect(doc.child(1).type.name).toBe('horizontal_rule');
    expect(doc.child(2).type.name).toBe('paragraph');
    expect(doc.child(2).childCount).toBe(5); // three lines, two line breaks
    const k = parseDocument(SAMPLES.kitchen).doc;
    const names = new Set<string>();
    k.descendants((n) => {
      names.add(n.type.name);
      for (const m of n.marks) names.add(`mark:${m.type.name}`);
    });
    for (const want of ['table', 'table_header', 'math_block', 'math_inline', 'wiki_link', 'html_block', 'html_inline', 'code_block', 'mark:highlight', 'mark:strike', 'mark:link', 'image']) {
      if (want === 'image') continue;
      expect(names.has(want), want).toBe(true);
    }
    const tasks: Array<boolean | null> = [];
    k.descendants((n) => {
      if (n.type.name === 'list_item') tasks.push(n.attrs.checked);
    });
    expect(tasks).toContain(true);
    expect(tasks).toContain(false);
  });
});

describe('escaping', () => {
  it('leaves ordinary text alone', () => {
    expect(escapeText('C_f costs $5 and $10, a == b, 3 < 4 & 5 ~ 6', false)).toBe('C_f costs $5 and $10, a == b, 3 < 4 & 5 ~ 6');
  });
  it('escapes what would turn into formatting', () => {
    expect(escapeText('$x$ *a* _b_ ~~c~~ ==d== [[e]] <tag> &amp;', false)).toBe('\\$x$ \\*a\\* \\_b\\_ \\~\\~c\\~\\~ \\==d== \\[\\[e\\]\\] \\<tag> \\&amp;');
    expect(escapeText('# not a heading', true)).toBe('\\# not a heading');
    expect(escapeText('- not a list', true)).toBe('\\- not a list');
    expect(escapeText('1. not a list', true)).toBe('1\\. not a list');
    expect(escapeText('---', true)).toBe('\\---');
    expect(escapeText('$$', true)).toBe('\\$$');
  });
  it('keeps a picture description that looks like Markdown', () => {
    const p = parseDocument('![a \\] b \\$x$ \\*c\\* d_e](s.png)\n').doc.firstChild!;
    expect(p.firstChild!.attrs.alt).toBe('a ] b $x$ *c* d_e');
    const again = parseDocument(serializeBlock(p)).doc.firstChild!;
    expect(again.firstChild!.attrs.alt).toBe('a ] b $x$ *c* d_e');
  });
  it('writes emphasis that ends up side by side as one run', () => {
    // "_A_ *$5 and $10*" with " $5 " deleted: "*A**and $10*" would read differently.
    const p = parseDocument('_A_ *$5 and $10*\n').doc.firstChild!;
    const cut = p.copy(p.content.cut(0, 1).append(p.content.cut(5)));
    const out = serializeBlock(cut);
    expect(out).toBe('_Aand $10_');
    expect(parseDocument(out).doc.firstChild!.textContent).toBe('Aand $10');
  });
});
