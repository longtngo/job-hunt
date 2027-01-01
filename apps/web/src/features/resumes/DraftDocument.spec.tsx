import { fireEvent, render, screen } from '@testing-library/react';
import type { Block, ResumeDoc } from '@jh/shared';
import { describe, expect, it, vi } from 'vitest';
import { Head } from './DraftDocument';
import { sideRows, type Row } from './side-rows';

// Backlog 298: a certification prints in the review as the PDF prints it, and takes no press of its own.
const CERT: Block = { kind: 'certification', id: 'x1', head: { title: 'AWS Certified Solutions Architect', employer: 'Amazon Web Services', place: '', dates: '2023' }, lines: ['AWS Certified Solutions Architect, Amazon Web Services'] };
const JOB: Block = { kind: 'job', id: 'j1', head: { title: 'Engineer', employer: 'Acme', place: '', dates: '2024' }, lines: ['Engineer', 'Acme • 2024'] };
const press = { open: true, toggle: vi.fn(), career: vi.fn() };

describe('Head and a certification (backlog 298)', () => {
  it('prints the year, the bold name and the issuer, with no button and nothing under it', () => {
    const { container } = render(<Head block={CERT} press={press} />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(container.textContent).toBe('2023AWS Certified Solutions Architect, Amazon Web Services');
    expect(container.querySelector('b')?.textContent).toBe('AWS Certified Solutions Architect');
    expect(screen.queryByText('Change it in My career.')).toBeNull();
    expect(press.toggle).not.toHaveBeenCalled();
  });

  it('one with no issuer keeps its year and its name alone', () => {
    const bare: Block = { ...CERT, head: { ...CERT.head, employer: '' }, lines: ['AWS Certified Solutions Architect'] };
    const { container } = render(<Head block={bare} press={press} />);
    expect(container.textContent).toBe('2023AWS Certified Solutions Architect');
    expect(container.querySelector('b')?.textContent).toBe('AWS Certified Solutions Architect');
  });

  // The arm that proves the test can report a hit: a job head under the same press is a button with a line under it.
  it('a job head under the same press is still a button with a line under it', () => {
    render(<Head block={JOB} press={press} />);
    expect(screen.getAllByRole('button').length).toBeGreaterThan(0);
    expect(screen.getByText('Change it in My career.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open My career' }));
    expect(press.career).toHaveBeenCalledTimes(1);
  });
});

const said = (x: Row) => (!x.left ? null : 'title' in x.left ? x.left.title : 'head' in x.left ? x.left.head.id : x.left.line.text);
const right = (x: Row) => (!x.right ? null : 'title' in x.right ? x.right.title : 'head' in x.right ? x.right.head.id : x.right.line.text);

describe('side-by-side and a certification (backlog 298)', () => {
  const GENERAL: ResumeDoc = { v: 1, sections: [{ title: 'SUMMARY', blocks: [{ kind: 'plain', text: 'I build web services.', runs: [], ids: ['s1'] }] }] };
  const withCert = (doc: ResumeDoc): ResumeDoc => ({ v: 1, sections: [...doc.sections, { title: 'CERTIFICATIONS', blocks: [CERT] }] });
  const rows = (general: ResumeDoc, doc: ResumeDoc) => sideRows({ general, doc, draft: { changes: [] }, gaps: [], ids: {} });

  it('stands on both sides like any other head', () => {
    const r = rows(withCert(GENERAL), withCert(GENERAL));
    expect(r.filter((x) => said(x) === 'x1').map(right)).toEqual(['x1']);
  });

  it('added since the approval stands on the right only, as an added job does', () => {
    const r = rows(GENERAL, withCert(GENERAL));
    expect(r.filter((x) => said(x) === 'x1')).toHaveLength(0);
    expect(r.filter((x) => right(x) === 'x1').map(said)).toEqual([null]);
  });
});