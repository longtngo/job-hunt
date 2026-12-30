// @vitest-environment jsdom
// What a plus says when its send fails. plus.spec.ts stubs `document`, so this needs a file of its own.
import { expect, it, vi } from 'vitest';
import { TEXTS } from '../texts';

it('a send that nothing receives says to reload the extension', async () => {
  vi.stubGlobal('CSSStyleSheet', class { cssRules = []; replaceSync() { /* jsdom has no constructable sheets */ } });
  const lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
  vi.stubGlobal('chrome', { runtime: { id: 'x', lastError, sendMessage: (_msg: unknown, reply: () => void) => reply() } });
  let root!: ShadowRoot;
  const attach = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element) {
    root = attach.call(this, { mode: 'open' });
    root.adoptedStyleSheets = [];
    return root;
  });
  document.body.innerHTML = '<a href="https://acme.test/jobs/1">Engineer</a>';
  const plus = await import('./plus');
  plus.startPlus(() => true);
  plus.handleFor(document.querySelector('[data-jh-plus]')!)!.activate();
  expect(root.querySelector('.bub')!.textContent).toBe(TEXTS.reloadExtension);
  plus.stopPlus();
});
