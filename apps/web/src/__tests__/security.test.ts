import { describe, expect, it } from 'vitest';
import { parsePairingUri } from '../lib/api';
import { renderMarkdownToHtml } from '../lib/markdown';

describe('Web security boundaries', () => {
  it('blocks protocol-relative links, data/vbscript URIs, and null-byte placeholder injection', () => {
    const html = renderMarkdownToHtml(
      [
        '[proto-rel](//evil.example.com/phish)',
        '[data-uri](data:text/html,<script>alert(1)</script>)',
        '[vb](vbscript:msgbox(1))',
        '[ok-rel](/docs/guide)',
        '[ok-hash](#section-1)',
        'Fake placeholder \u0000CODE_BLOCK_0\u0000 and \u0000INLINE_CODE_0\u0000',
        '```js\nconsole.log(1)\n```',
      ].join('\n\n'),
    );

    expect(html).not.toContain('href="//evil.example.com');
    expect(html).not.toContain('data:text/html');
    expect(html).not.toContain('vbscript:');
    expect(html).toContain('href="/docs/guide"');
    expect(html).toContain('href="#section-1"');
    // Code block should only appear once (the fake placeholder must NOT expand it twice)
    expect(html.match(/class="pd-code-block"/g)?.length).toBe(1);
  });

  it('preserves underscores, asterisks, and tildes inside link hrefs without corrupting HTML', () => {
    const html = renderMarkdownToHtml(
      'See [python init](https://example.com/a/__init__/b__c?x=*1*&y=~~2~~) and **bold**',
    );
    expect(html).toContain('href="https://example.com/a/__init__/b__c?x=*1*&amp;y=~~2~~"');
    expect(html).not.toContain('href="https://example.com/a/<strong>');
    expect(html).toContain('<strong>bold</strong>');
  });

  it('rejects non-http(s) URLs in JSON and pairing URI formats', () => {
    expect(parsePairingUri('{"url":"javascript:alert(1)","token":"abc"}')).toBeNull();
    expect(parsePairingUri('{"url":"ftp://example.com:21","token":"abc"}')).toBeNull();
    expect(parsePairingUri('pocketdeck://pair?url=javascript%3Aalert(1)&token=abc')).toBeNull();
  });

  it('never turns attributed or dangerous HTML tags into executable markup', () => {
    const html = renderMarkdownToHtml(
      [
        '<br onclick="alert(1)">',
        '<b onmouseover="alert(1)">evil</b>',
        '<sup><script>alert(1)</script></sup>',
        '<img src=x onerror=alert(1)>',
      ].join('\n'),
    );
    const host = document.createElement('div');
    host.innerHTML = html;
    expect(host.querySelector('script')).toBeNull();
    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('b, strong')).toBeNull();
    expect(host.querySelector('[onclick], [onmouseover], [onerror]')).toBeNull();
    expect(host.querySelector('sup')?.textContent).toBe('<script>alert(1)</script>');
  });
});
