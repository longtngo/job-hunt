import { fireEvent, screen } from '@testing-library/react';
import { detail, renderWithClient } from '../../test/fixtures';
import { Rounds } from './Rounds';
import { Why } from './Sections';
import { AddJobsDialog } from '../add-jobs/AddJobsDialog';
import { EMPTY_DRAFT } from '../add-jobs/HandForm';

const asks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

it('Escape shuts a half-filled round form and keeps its words, asked about before a reload; Cancel drops them', () => {
  renderWithClient(<Rounds d={detail(1)} />);
  const open = () => fireEvent.click(screen.getByRole('button', { name: 'Add a round' }));
  const kind = () => screen.getByRole('textbox', { name: 'What kind of round' }) as HTMLInputElement;
  open();
  expect(asks()).toBe(false);
  fireEvent.change(kind(), { target: { value: 'Live coding' } });
  fireEvent.keyDown(kind(), { key: 'Escape' });
  expect(screen.queryByRole('textbox', { name: 'What kind of round' })).toBeNull();
  expect(asks()).toBe(true);
  open();
  expect(kind().value).toBe('Live coding');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(asks()).toBe(false);
  open();
  expect(kind().value).toBe('');
});

it('Escape in a score note keeps the words, asked about before a reload', () => {
  renderWithClient(<Why d={detail(2)} onLearned={() => undefined} />);
  const add = () => fireEvent.click(screen.getByRole('button', { name: 'Add a note on Skills' }));
  const note = () => screen.getByRole('textbox', { name: 'Note on Skills' }) as HTMLTextAreaElement;
  add();
  fireEvent.change(note(), { target: { value: 'too little Go' } });
  fireEvent.keyDown(note(), { key: 'Escape' });
  expect(screen.queryByRole('textbox', { name: 'Note on Skills' })).toBeNull();
  expect(asks()).toBe(true);
  add();
  expect(note().value).toBe('too little Go');
  fireEvent.change(note(), { target: { value: '' } });
  expect(asks()).toBe(false);
});

it('typed links are asked about before a reload, and no longer once taken back out', () => {
  renderWithClient(<AddJobsDialog draft={EMPTY_DRAFT} onDraft={() => undefined} onClose={() => undefined} onOpen={() => undefined} onAdded={() => undefined} />);
  const links = () => screen.getByLabelText('Job links, one on each line');
  fireEvent.change(links(), { target: { value: 'https://example.com/a' } });
  expect(asks()).toBe(true);
  fireEvent.change(links(), { target: { value: '' } });
  expect(asks()).toBe(false);
});
