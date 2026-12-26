import { act, fireEvent, render, screen } from '@testing-library/react';
import { OPENED_FOR, SPOT_FOR } from '@/lib/too-soon';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem } from './dropdown-menu';

const picked = vi.fn();
let now = 0;
beforeEach(() => { now += 60_000; vi.spyOn(performance, 'now').mockImplementation(() => now); picked.mockClear(); });
afterEach(() => vi.restoreAllMocks());

/** The menu drawn just after a press at (x, y), its entries 0..200 x 100..144. */
const open = (x: number, y: number) => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 200, 44));
  act(() => { document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: x, clientY: y })); });
  render(<DropdownMenu open><DropdownMenuContent><DropdownMenuItem onSelect={picked}>Pass</DropdownMenuItem><DropdownMenuRadioGroup><DropdownMenuRadioItem value="a" onSelect={picked}>All</DropdownMenuRadioItem></DropdownMenuRadioGroup></DropdownMenuContent></DropdownMenu>);
};
const press = (name: string) => fireEvent.click(screen.getByText(name), { detail: 1 });

it.each(['Pass', 'All'])('%s takes no pointer press for 800 ms after the menu opened, and one after', (name) => {
  open(500, 500);
  now += OPENED_FOR - 1;
  press(name);
  expect(picked).not.toHaveBeenCalled();
  now += 1;
  press(name);
  expect(picked).toHaveBeenCalledOnce();
});

it('an entry within 24 px of the press that opened the menu takes none for 1500 ms', () => {
  open(100, 76); // 24 px above it
  now += SPOT_FOR - 1;
  press('Pass');
  expect(picked).not.toHaveBeenCalled();
  now += 1;
  press('Pass');
  expect(picked).toHaveBeenCalledOnce();
});

it('a key is never held; the click Radix makes itself from a pointer let go is', () => {
  open(100, 120);
  fireEvent.keyDown(screen.getByText('Pass'), { key: 'Enter' });
  expect(picked).toHaveBeenCalledOnce();
  picked.mockClear();
  fireEvent.pointerUp(screen.getByText('All'), { pointerType: 'mouse' });
  expect(picked).not.toHaveBeenCalled();
});
