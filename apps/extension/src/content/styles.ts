// The plus badge's stylesheet, adopted into every closed shadow root from one CSSStyleSheet per document (a
// `<style>` element per root would mean one parse per plus). Colours and geometry are ui-spec v3: grey badge,
// darker on hover, visible focus ring, solid green check, solid red X, and the OS theme via prefers-color-scheme.
// The dark check/X glyph uses the spec's own dark on-colour rather than white: white on #7ccf9a is unreadable.
import { registerSheet } from './look';

const CSS = `
:host{display:inline-block;width:18px;height:18px;box-sizing:border-box;margin-left:8px;vertical-align:middle;
  line-height:1;position:relative}
@media print{:host{display:none!important}}
.badge{display:inline-grid;place-items:center;box-sizing:border-box;width:100%;height:100%;padding:0;margin:0;
  font:inherit;border:1px solid #c9d1ce;border-radius:8px;background:#e6eae8;color:#5f6d73;cursor:pointer;
  transition:background .12s,transform .12s}
.badge:hover{background:#d3dad7}
.badge:focus-visible{outline:2px solid #2f6b5e;outline-offset:3px}
/* Never in a selection: copied or dragged HTML holds the closed root's elements, and the page reads it (measured). */
.badge{user-select:none}
.badge svg{display:block;width:11px;height:11px}
.badge.ok{background:#2d774b;border-color:#2d774b;color:#fff;cursor:default}
.badge.known,.badge.known:hover{background:none;border-color:transparent;cursor:default}
.badge.err{background:#ab4137;border-color:#ab4137;color:#fff}
.badge.busy{border-color:transparent;color:#2f6b5e;cursor:progress}
.badge.busy svg{display:none}
.badge.busy::after{content:"";width:10px;height:10px;box-sizing:border-box;border-radius:50%;
  border:2px solid color-mix(in srgb,currentColor 25%,transparent);border-top-color:currentColor;
  animation:jh-spin .8s linear infinite}
@keyframes jh-spin{to{transform:rotate(1turn)}}
.bub{display:none;position:absolute;top:calc(100% + 8px);left:-8px;z-index:30;width:max-content;max-width:230px;
  padding:5px 9px;border:1px solid #ab4137;border-radius:8px;background:#f7e1de;color:#ab4137;
  font:500 12px/1.3 system-ui,sans-serif;text-align:left}
.bub.show{display:block}
@media (prefers-color-scheme:dark){
  .badge{background:#2c3533;color:#93a19d;border-color:#44524e}
  .badge:hover{background:#3a4643}
  .badge:focus-visible{outline-color:#5fa693}
  .badge.ok{background:#7ccf9a;border-color:#7ccf9a;color:#0f1a17}
  .badge.err{background:#f0948b;border-color:#f0948b;color:#0f1a17}
  .badge.busy{color:#5fa693}
  .bub{background:#3b2321;color:#f0948b;border-color:#f0948b}
}
`;

export function makeStyleSheet(): CSSStyleSheet {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(CSS);
  registerSheet(sheet);
  return sheet;
}