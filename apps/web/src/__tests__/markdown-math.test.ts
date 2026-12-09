import { describe, expect, it } from 'vitest';
import { renderMarkdownToHtml } from '../lib/markdown';

function parseHtml(html: string): HTMLDivElement {
  const div = document.createElement('div');
  div.innerHTML = html;
  return div;
}

describe('markdown LaTeX math rendering', () => {
  it('renders the reported CJK + inline math sentence cleanly via KaTeX', () => {
    const input =
      '第 $\\ell$ 层直接跨注意力读取 VLM 第 $\\ell$ 层的 KV 缓存。Appendix A.4 明确指出：动层数或动。。';
    const html = renderMarkdownToHtml(input);
    const root = parseHtml(html);

    const inlineSpans = root.querySelectorAll('.pd-math-inline');
    expect(inlineSpans).toHaveLength(2);
    expect(root.querySelectorAll('.pd-math-inline .katex')).toHaveLength(2);
    expect(html).not.toContain('$\\ell$');
    expect(html).toContain('第 <span class="pd-math-inline">');
    expect(html).toContain('层直接跨注意力读取 VLM 第');
    expect(html).toContain('层的 KV 缓存。Appendix A.4 明确指出：动层数或动。。');
    // KaTeX annotation preserves original TeX source for accessibility
    expect(Array.from(root.querySelectorAll('annotation')).map((el) => el.textContent)).toEqual([
      '\\ell',
      '\\ell',
    ]);
  });

  it('renders inline math adjacent to CJK characters without spaces', () => {
    const html = renderMarkdownToHtml('第$\\ell$层与第$L$层');
    const root = parseHtml(html);

    expect(root.querySelectorAll('.pd-math-inline .katex')).toHaveLength(2);
    expect(html).not.toContain('$\\ell$');
    expect(html).not.toContain('$L$');
    expect(html).toContain('第<span class="pd-math-inline">');
    expect(html).toContain('</span>层与第<span class="pd-math-inline">');
    expect(html).toContain('</span>层');
  });

  it('protects underscores, asterisks, and angle brackets inside math from markdown emphasis and HTML corruption', () => {
    const html = renderMarkdownToHtml(
      'Formula $x_1 * y_2 + a_{i,j}$ and $a < b > c$, plus **第 $\\ell$ 层** and *where $x_i > 0$*.',
    );
    const root = parseHtml(html);

    expect(root.querySelectorAll('.pd-math-inline .katex')).toHaveLength(4);
    expect(root.querySelector('strong .pd-math-inline .katex')).not.toBeNull();
    expect(root.querySelector('em .pd-math-inline .katex')).not.toBeNull();
    // Only the intentional `*where ...*` produces an <em>; the `*` inside `$x_1 * y_2$` must not
    expect(root.querySelectorAll('em')).toHaveLength(1);
    const annotations = Array.from(root.querySelectorAll('annotation')).map((el) => el.textContent);
    expect(annotations[0]).toBe('x_1 * y_2 + a_{i,j}');
    expect(annotations[1]).toBe('a < b > c');
  });

  it('supports legitimate digit-leading math expressions', () => {
    const cases = [
      '$2\\pi r$',
      '$1 + 1 = 2$',
      '$0.5 \\times N$',
      '$3 \\times 3$',
      '$\\ell$',
      '$x_i$',
      '$O(n \\log n)$',
      '$L = 32$',
      '$10^{-4}$',
      '$1 \\text{ to } n$',
      '第 $1$ 层到第 $L$ 层',
    ];

    for (const md of cases) {
      const html = renderMarkdownToHtml(md);
      const root = parseHtml(html);
      expect(
        root.querySelectorAll('.pd-math-inline .katex').length,
        `failed for: ${md}`,
      ).toBeGreaterThanOrEqual(1);
    }
  });

  it('renders inline \\(...\\), single-line & multi-line $$...$$, and \\[...\\] display math', () => {
    const md = [
      'Inline paren \\(x^2 + y^2 = r^2\\) and \\(\\ell\\).',
      '',
      '$$E = mc^2$$',
      '',
      '$$',
      '\\sum_{i=1}^{n} x_i = \\frac{n(n+1)}{2}',
      '$$',
      '',
      '\\[ \\text{Attn}(Q, K, V) = \\text{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right) V \\]',
      '',
      '\\[',
      '\\begin{aligned}',
      'a &= b + c \\\\',
      'd &= e + f',
      '\\end{aligned}',
      '\\]',
    ].join('\n');

    const html = renderMarkdownToHtml(md);
    const root = parseHtml(html);

    expect(root.querySelectorAll('.pd-math-inline .katex')).toHaveLength(2);
    const blocks = root.querySelectorAll('div.pd-math-block');
    expect(blocks).toHaveLength(4);
    expect(root.querySelectorAll('div.pd-math-block .katex-display')).toHaveLength(4);
    expect(html).not.toContain('$$E = mc^2$$');
    expect(html).not.toContain('\\(x^2');
  });

  it('renders math inside tables, lists, blockquotes, and headings', () => {
    const md = [
      '## Layer $\\ell$ Attention',
      '',
      '- Complexity: $O(n \\log n)$',
      '- Scale: $0.5 \\times N$',
      '',
      '1. Step $k$: $x_k = x_{k-1} + 1$',
      '',
      '> Note: $\\ell \\in \\{1, \\dots, L\\}$',
      '> $$',
      '> y = W x + b',
      '> $$',
      '',
      '| Metric | Formula | Norm |',
      '| --- | --- | --- |',
      '| Layer $\\ell$ | $x_1 * y_2$ | $\\|x\\|_2$ |',
      '| Price | $5 | $10 |',
    ].join('\n');

    const html = renderMarkdownToHtml(md);
    const root = parseHtml(html);

    expect(root.querySelector('h2 .pd-math-inline .katex')).not.toBeNull();
    expect(root.querySelectorAll('ul li .pd-math-inline .katex')).toHaveLength(2);
    expect(root.querySelectorAll('ol li .pd-math-inline .katex')).toHaveLength(2);
    expect(root.querySelector('blockquote .pd-math-inline .katex')).not.toBeNull();
    expect(root.querySelector('blockquote .pd-math-block .katex-display')).not.toBeNull();

    const rows = root.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(2);
    // Row 1: all 3 cells contain rendered math, and `\|x\|_2` did not break table columns
    expect(rows[0]!.querySelectorAll('td')).toHaveLength(3);
    expect(rows[0]!.querySelectorAll('td .pd-math-inline .katex')).toHaveLength(3);
    // Row 2: currency cells stay plain text and columns stay intact
    expect(rows[1]!.querySelectorAll('td')).toHaveLength(3);
    expect(rows[1]!.querySelectorAll('.katex')).toHaveLength(0);
    expect(rows[1]!.textContent).toContain('$5');
    expect(rows[1]!.textContent).toContain('$10');
  });

  it('handles escaped \\$ and strictly preserves currency figures & shell variables', () => {
    const plainCases = [
      '$10',
      '$0.04',
      '$PATH',
      '$HOME',
      '今日花费 $12.40，累计 $98.50',
      'Cost $5.00 to $10.00',
      'Costs $5 and $10',
      '价格$12和$20',
      '花费$12.40和$3.20',
      'Range $5-$10 today',
      'Set $PATH and $HOME',
      'Export $PATH:$HOME and $HOME/$USER',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: intentional shell syntax fixture
      'Interpolate ${HOME}/${USER}',
      'Java class Outer$Inner$Leaf',
      'PID is $$ and parent is $PPID',
    ];

    for (const md of plainCases) {
      const html = renderMarkdownToHtml(md);
      const root = parseHtml(html);
      expect(root.querySelectorAll('.katex'), `false positive math on: ${md}`).toHaveLength(0);
      expect(root.textContent).toBe(md);
    }

    // Escaped `\$` renders as literal `$` and never opens/closes math
    const escaped = renderMarkdownToHtml('Price is \\$5 and \\$10, literal \\$x\\$, plus $\\ell$.');
    const escapedRoot = parseHtml(escaped);
    expect(escapedRoot.querySelectorAll('.pd-math-inline .katex')).toHaveLength(1);
    expect(escapedRoot.textContent).toContain('Price is $5 and $10, literal $x$, plus ');

    // Escaped `\$` inside inline math stays inside KaTeX
    const mathWithDollar = renderMarkdownToHtml('Total $\\$5 + \\$3 = \\$8$');
    const mathDollarRoot = parseHtml(mathWithDollar);
    expect(mathDollarRoot.querySelectorAll('.pd-math-inline .katex')).toHaveLength(1);
  });

  it('keeps currency/env vars plain while still rendering real math on the same line', () => {
    const mixedCases = [
      { md: '预算$100，参数$\\alpha = 0.5$', plain: '$100', tex: '\\alpha = 0.5' },
      { md: 'API costs $0.04 per call, complexity is $O(n \\log n)$', plain: '$0.04', tex: 'O(n \\log n)' },
      { md: '环境变量$PATH和参数$\\ell$的区别', plain: '$PATH', tex: '\\ell' },
    ];

    for (const item of mixedCases) {
      const html = renderMarkdownToHtml(item.md);
      const root = parseHtml(html);
      expect(root.querySelectorAll('.pd-math-inline .katex'), `failed for: ${item.md}`).toHaveLength(1);
      expect(root.textContent).toContain(item.plain);
      expect(root.querySelector('annotation')?.textContent).toBe(item.tex);
    }
  });

  it('leaves fenced code blocks and inline backtick code completely untouched', () => {
    const md = [
      'Inline code `$\\ell$`, `$$E = mc^2$$`, `\\(x + y\\)`, `\\[a + b\\]`, `\\$5`.',
      '',
      'Cost $5 for `echo $HOME` and $x$.',
      '',
      '```latex',
      '$\\ell$ and $$E = mc^2$$',
      '\\[ a + b = c \\]',
      '```',
    ].join('\n');

    const html = renderMarkdownToHtml(md);
    const root = parseHtml(html);

    // Only `$x$` on line 2 should render as math
    expect(root.querySelectorAll('.katex')).toHaveLength(1);
    expect(root.querySelector('annotation')?.textContent).toBe('x');

    const inlineCodes = Array.from(root.querySelectorAll('code.pd-inline-code')).map((c) => c.textContent);
    expect(inlineCodes).toEqual([
      '$\\ell$',
      '$$E = mc^2$$',
      '\\(x + y\\)',
      '\\[a + b\\]',
      '\\$5',
      'echo $HOME',
    ]);

    const codeBlock = root.querySelector('.pd-code-block pre code')?.textContent;
    expect(codeBlock).toBe('$\\ell$ and $$E = mc^2$$\n\\[ a + b = c \\]');
  });

  it('enforces XSS safety (trust: false), handles invalid LaTeX gracefully, and blocks placeholder injection', () => {
    const html = renderMarkdownToHtml(
      [
        '$\\href{javascript:alert(1)}{click}$',
        '$<script>alert(1)</script>$',
        '$\\unknownmacro{$',
        'Fake \u0000MATH_BLOCK_0\u0000 and \u0000INLINE_MATH_0\u0000',
        '$$E = mc^2$$',
        'Unclosed streaming:',
        '$$',
        '\\sum_{i=1}^n x_i',
      ].join('\n\n'),
    );
    const root = parseHtml(html);

    // `trust: false` must never produce clickable links or javascript: hrefs
    expect(root.querySelectorAll('a')).toHaveLength(0);
    expect(html).not.toContain('href="javascript:');
    expect(root.querySelectorAll('script')).toHaveLength(0);
    // Fake null-byte placeholders must NOT duplicate the block math
    expect(root.querySelectorAll('.pd-math-block')).toHaveLength(1);
    // Unclosed `$$` during live streaming must stay plain text without crashing
    expect(root.textContent).toContain('\\sum_{i=1}^n x_i');
  });

  it('never infinite-loops on CJK fullwidth space or NBSP before list markers', () => {
    const md = [
      '\u3000- item',
      '\u00a01. item',
      'Normal paragraph',
      '\u3000- second fullwidth item',
      '\u00a02. second nbsp item',
      '- regular bullet',
      '  1. nested ordered item',
    ].join('\n');

    const html = renderMarkdownToHtml(md);
    const root = parseHtml(html);

    expect(root.textContent).toContain('- item');
    expect(root.textContent).toContain('1. item');
    expect(root.textContent).toContain('second fullwidth item');
    expect(root.textContent).toContain('second nbsp item');
    expect(root.querySelectorAll('ul > li')).toHaveLength(1);
    expect(root.querySelectorAll('ul ol > li')).toHaveLength(1);
  });

  it('renders inline <br> and safe attribute-free HTML tags inside tables and prose while preserving code spans', () => {
    const md = [
      '| 任务 | 指标 |',
      '| --- | --- |',
      '| **HW-04 体系结构**<br>*(截止 12-27)* | **`79.33%`** (`119/150`)<br/>`64.0 / 92.0` |',
      '',
      '第一行<br>第二行<BR />第三行，含 x<sup>2</sup>、H<sub>2</sub>O、<kbd>Esc</kbd> 与 ***粗斜体***，但 `<br>` 和 `<sup>2</sup>` 保持原样。',
      '',
      '##### 五级标题',
    ].join('\n');

    const html = renderMarkdownToHtml(md);
    const root = parseHtml(html);

    expect(root.querySelectorAll('td br').length).toBe(2);
    expect(root.querySelectorAll('p br').length).toBe(2);
    expect(root.querySelector('sup')?.textContent).toBe('2');
    expect(root.querySelector('sub')?.textContent).toBe('2');
    expect(root.querySelector('kbd')?.textContent).toBe('Esc');
    expect(root.querySelector('strong > em')?.textContent).toBe('粗斜体');
    expect(root.querySelector('h4')?.textContent).toBe('五级标题');
    // Code spans must preserve literal tags
    const codes = Array.from(root.querySelectorAll('p code')).map((el) => el.textContent);
    expect(codes).toContain('<br>');
    expect(codes).toContain('<sup>2</sup>');
  });
});
