import { fireEvent, render, screen } from '@testing-library/react';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Button } from './button';

// A focused button that turns natively disabled loses focus to the page (Chromium), so Button never sets `disabled`: it is
// aria-disabled, looks inert, and refuses the press itself.
describe('Button disabled', () => {
  it('is aria-disabled, never natively disabled, and a click does nothing', () => {
    const onClick = vi.fn();
    render(<Button disabled onClick={onClick}>Save</Button>);
    const b = screen.getByRole('button', { name: 'Save' });
    expect(b.hasAttribute('disabled')).toBe(false);
    expect(b.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(b);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('a disabled submit button does not submit its form', () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(<form onSubmit={onSubmit}><Button type="submit" disabled>Save</Button></form>);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('an enabled one still clicks and submits', () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const onClick = vi.fn();
    render(<form onSubmit={onSubmit}><Button type="submit" onClick={onClick}>Save</Button></form>);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('passes a caller aria-disabled through and refuses nothing for it', () => {
    render(<Button aria-disabled="true">Save</Button>);
    expect(screen.getByRole('button', { name: 'Save' }).getAttribute('aria-disabled')).toBe('true');
  });

  it('asChild keeps aria-disabled and refuses the press', () => {
    const onClick = vi.fn();
    render(<Button asChild disabled onClick={onClick}><a href="#x">Go</a></Button>);
    const a = screen.getByText('Go');
    expect(a.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(a);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('a disabled one does not let its click reach a clickable parent', () => {
    const onParent = vi.fn();
    render(<article onClick={onParent}><Button disabled onClick={(e) => e.stopPropagation()}>Score it</Button></article>);
    fireEvent.click(screen.getByRole('button', { name: 'Score it' }));
    expect(onParent).not.toHaveBeenCalled();
  });

  it('keeps focus when it turns disabled', () => {
    const { rerender } = render(<Button>Save</Button>);
    const b = screen.getByRole('button', { name: 'Save' });
    b.focus();
    rerender(<Button disabled>Save</Button>);
    expect(document.activeElement).toBe(b);
    expect((b as HTMLButtonElement).disabled).toBe(false);
  });
});

/** Every raw `<button ...>` and `<input ...>` tag in a source file, braces and quotes inside the tag skipped, so a multi-line tag is one string. */
function rawTags(src: string): string[] {
  const out: string[] = [];
  for (const { index: i } of src.matchAll(/<(?:button|input)\b/g)) {
    let depth = 0, j = i;
    for (; j < src.length; j++) {
      const c = src[j];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) break;
    }
    out.push(src.slice(i, j + 1));
  }
  return out;
}
const DISABLED = /(?<![-\w.])disabled(?=[=\s/>])/;
/** The tag names the `disabled` attribute: a variable of that name inside braces does not count. */
const isDisabled = (tag: string): boolean => {
  const bare = tag.replace(/\{[^{}]*\}/g, '');
  return bare === tag ? DISABLED.test(tag) : isDisabled(bare);
};

describe('no raw <button> or <input> in the features is natively disabled', () => {
  it('finds a multi-line tag that is, and passes one that is aria-disabled', () => {
    const tags = rawTags('<button\n  type="button"\n  onClick={() => { go(); }}\n  disabled={saving}\n>x</button><button aria-disabled={i.disabled || busy}>y</button>'
      + '<input\n  type="checkbox"\n  onChange={(e) => { go(e); }}\n  disabled={saving}\n/><input aria-disabled={disabled || undefined} className="aria-disabled:opacity-50" />');
    expect(tags.map(isDisabled)).toEqual([true, false, true, false]);
  });

  it('holds for every file', () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx$/.test(e.name) && !/\.spec\.tsx$/.test(e.name) ? [join(dir, e.name)] : []));
    const root = join(import.meta.dirname, '../../features');
    const hits = files(root).flatMap((f) => rawTags(readFileSync(f, 'utf8')).filter(isDisabled).map((t) => `${f.slice(root.length + 1)}: ${t.replace(/\s+/g, ' ').slice(0, 90)}`));
    expect(hits).toEqual([]);
  });
});
