// The html`` template is what keeps text from the map data, the network and storage from ever becoming markup.
import test from 'node:test';
import assert from 'node:assert';
import { html, setHTML, escapeHTML, SafeHTML, nothing, icon } from '../../web/js/shared/html.js';

test('text is escaped', () => {
  const name = `<script>alert("x")</script> & 'quotes'`;
  assert.strictEqual(
    html`<b>${name}</b>`.value,
    '<b>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;quotes&#39;</b>',
  );
});

test('text cannot break out of an attribute', () => {
  const title = '" onmouseover="alert(1)';
  assert.strictEqual(html`<a title="${title}">x</a>`.value, '<a title="&quot; onmouseover=&quot;alert(1)">x</a>');
  // Prettier formats the HTML inside html``: these lines are left as written so the exact output is tested
  // prettier-ignore
  assert.strictEqual(html`<a title='${"' onclick='x"}'>x</a>`.value, "<a title='&#39; onclick=&#39;x'>x</a>");
});

test('arrays are joined, each item escaped unless it is html`` itself', () => {
  assert.strictEqual(html`<p>${['<i>', '&', 'b']}</p>`.value, '<p>&lt;i&gt;&amp;b</p>');
  const items = ['<a>', 'b'].map(x => html`<li>${x}</li>`);
  // prettier-ignore
  assert.strictEqual(html`<ul>${items}</ul>`.value, '<ul><li>&lt;a&gt;</li><li>b</li></ul>');
  // prettier-ignore
  assert.strictEqual(html`<ul>${[]}</ul>`.value, '<ul></ul>');
});

test('nested html`` is kept as markup, not escaped twice', () => {
  const inner = html`<b>${'<'}</b>`;
  assert.strictEqual(html`<p>${inner}</p>`.value, '<p><b>&lt;</b></p>');
  assert.strictEqual(html`${html`${html`${'&'}`}`}`.value, '&amp;');
});

test('null, undefined and false render nothing; 0 and true are text', () => {
  assert.strictEqual(html`[${null}][${undefined}][${false}]`.value, '[][][]');
  assert.strictEqual(html`[${0}][${true}]`.value, '[0][true]');
  assert.strictEqual(html`${nothing}`.value, '');
  // prettier-ignore
  assert.strictEqual(html`${[null, 'a', false, html`<br>`]}`.value, 'a<br>');
});

test('a plain string that looks like html`` output is still escaped', () => {
  const fake = { value: '<b>not safe</b>', toString: () => '<b>not safe</b>' };
  assert.strictEqual(html`${fake}`.value, '&lt;b&gt;not safe&lt;/b&gt;');
});

test('the result is frozen SafeHTML that prints as its markup', () => {
  const out = html`<i>${'x'}</i>`;
  assert.ok(out instanceof SafeHTML);
  assert.ok(Object.isFrozen(out));
  assert.strictEqual(String(out), '<i>x</i>');
});

test('escapeHTML handles every kind of value', () => {
  assert.strictEqual(escapeHTML(null), '');
  assert.strictEqual(escapeHTML(undefined), '');
  assert.strictEqual(escapeHTML(5), '5');
  assert.strictEqual(escapeHTML(`<>&"'`), '&lt;&gt;&amp;&quot;&#39;');
});

test('setHTML refuses plain strings, so nothing unescaped reaches the page', () => {
  const el = /** @type {any} */ ({ innerHTML: '' });
  assert.throws(() => setHTML(el, '<img src=x onerror=alert(1)>'), TypeError);
  assert.throws(() => setHTML(el, /** @type {any} */ ({ value: '<b>x</b>' })), TypeError);
  assert.strictEqual(el.innerHTML, '');
});

test('setHTML writes html`` output and skips the work when nothing changed', () => {
  const el = /** @type {any} */ ({ innerHTML: '' });
  assert.strictEqual(setHTML(el, html`<b>${'<x>'}</b>`), true);
  assert.strictEqual(el.innerHTML, '<b>&lt;x&gt;</b>');
  assert.strictEqual(setHTML(el, html`<b>${'<x>'}</b>`), false, 'same content: the DOM is left alone');
  assert.strictEqual(setHTML(el, html`<b>${'y'}</b>`), true);
  assert.strictEqual(el.innerHTML, '<b>y</b>');
});

test('icon() points at the sprite and escapes its arguments', () => {
  const ic = icon('taxi', 'big');
  assert.match(ic.value, /href="#i-taxi"/);
  assert.match(ic.value, /aria-hidden="true"/);
  assert.match(ic.value, /class="ic big"/);
  assert.doesNotMatch(icon('"><script>').value, /<script>/);
});
