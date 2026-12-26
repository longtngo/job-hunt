import { fireEvent, render, screen } from '@testing-library/react';
import { onlineManager } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/setup';
import { LiveFrame } from './LiveFrame';

const IN = 'apply/view/input';
const base = { jpeg: 'AAAA', path: '/jobs', host: 'example.com', imgAlt: 'page', inputLabel: 'type here', inputPath: IN, enabled: true };
const record = () => {
  const got: { type: string; [k: string]: unknown }[] = [];
  server.use(http.post(`*/api/${IN}`, async ({ request }) => { got.push((await request.json()) as never); return new HttpResponse(null, { status: 204 }); }));
  return got;
};
const wait = (ms = 50) => new Promise((r) => setTimeout(r, ms));
const rect = { left: 0, top: 0, width: 683, height: 450, right: 683, bottom: 450, x: 0, y: 0, toJSON: () => ({}) };

describe('LiveFrame', () => {
  it('maps a click at the image centre to page pixels and POSTs it to inputPath', async () => {
    const got = record();
    render(<LiveFrame {...base} />);
    const t = screen.getByLabelText('type here');
    t.getBoundingClientRect = () => rect as DOMRect;
    fireEvent.click(t, { clientX: 341.5, clientY: 225 });
    await wait();
    expect(got).toEqual([{ type: 'click', x: 683, y: 450, clickCount: 1 }]);
  });

  it('sends nothing while not enabled', async () => {
    const got = record();
    render(<LiveFrame {...base} enabled={false} toolbar={{ backLabel: 'Back', reloadLabel: 'Reload' }} />);
    const t = screen.getByLabelText('type here');
    fireEvent.click(t);
    fireEvent.keyDown(t, { key: 'Enter' });
    fireEvent.paste(t, { clipboardData: { getData: () => 'hi' } });
    fireEvent.click(screen.getByLabelText('Back'), { bubbles: true });
    await wait();
    expect(got).toEqual([]);
  });

  it('a wheel is prevented (so the app does not scroll) and sent while enabled; neither when not', async () => {
    const got = record();
    const { rerender } = render(<LiveFrame {...base} />);
    const t = screen.getByLabelText('type here');
    t.getBoundingClientRect = () => rect as DOMRect;
    const wheel = () => { const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120, clientX: 341.5, clientY: 225 }); t.dispatchEvent(e); return e; };
    expect(wheel().defaultPrevented).toBe(true);
    await wait();
    expect(got).toEqual([{ type: 'wheel', x: 683, y: 450, dx: 0, dy: 120 }]);
    rerender(<LiveFrame {...base} enabled={false} />);
    expect(wheel().defaultPrevented).toBe(false);
    await wait();
    expect(got).toHaveLength(1);
  });

  it('sends two typed chunks in order', async () => {
    const got = record();
    server.use(http.post(`*/api/${IN}`, async ({ request }) => {
      const b = (await request.json()) as { text: string };
      if (b.text === 'one') await wait(30); // the first answers slowly: a parallel send would land second
      got.push(b as never);
      return new HttpResponse(null, { status: 204 });
    }));
    render(<LiveFrame {...base} />);
    const t = screen.getByLabelText('type here') as HTMLTextAreaElement;
    fireEvent.change(t, { target: { value: 'one' } });
    fireEvent.change(t, { target: { value: 'two' } });
    await wait(150);
    expect(got.map((g) => g.text)).toEqual(['one', 'two']);
  });

  it('adds the ring only for you, shows host+path, and the placeholder without a jpeg', () => {
    const { container, rerender } = render(<LiveFrame {...base} />);
    const ring = () => container.firstElementChild!.classList.contains('ring-2');
    expect(ring()).toBe(false);
    expect(screen.getByText('example.com/jobs')).toBeTruthy();
    rerender(<LiveFrame {...base} you jpeg={null} placeholder={<i>wait</i>} />);
    expect(ring()).toBe(true);
    expect(screen.getByText('wait')).toBeTruthy();
    expect(screen.queryByLabelText('type here')).toBeNull();
  });
});

it('a click made with no connection behind one still out does not reach the page later', async () => {
  let drop = () => undefined as void;
  let hits = 0;
  server.use(http.post(`*/api/${IN}`, async () => { if (++hits === 1) { await new Promise<void>((r) => { drop = r; }); return HttpResponse.error(); } return new HttpResponse(null, { status: 204 }); }));
  render(<LiveFrame {...base} />);
  const t = screen.getByLabelText('type here');
  t.getBoundingClientRect = () => rect as DOMRect;
  fireEvent.click(t, { clientX: 10, clientY: 10 });
  await wait();
  onlineManager.setOnline(false);
  try {
    fireEvent.click(t, { clientX: 20, clientY: 20 });
    onlineManager.setOnline(true);
    drop();
    await wait();
    expect(hits).toBe(1);
  } finally { onlineManager.setOnline(true); }
});
