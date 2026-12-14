import { render, screen } from '@testing-library/react';
import { ScoreTile } from './ScoreTile';

const band = (score: number) => { const { unmount } = render(<ScoreTile score={score} />); const c = screen.getByTestId('score').className; unmount(); return c; };

describe('ScoreTile', () => {
  it('bands: >=7 hi, >=4 mid, else lo', () => {
    expect(band(7)).toContain('bg-hi-soft');
    expect(band(6.9)).toContain('bg-mid-soft');
    expect(band(4)).toContain('bg-mid-soft');
    expect(band(3.9)).toContain('bg-lo-soft');
    expect(band(0)).toContain('bg-lo-soft');
  });
  it('label shows under "-" only for a null score that is not working or failed', () => {
    const r = render(<ScoreTile score={null} label="no score" />);
    expect(screen.getByTestId('score').textContent).toBe('-no score');
    r.rerender(<ScoreTile score={null} label="no score" ingest />);
    expect(screen.getByTestId('score').textContent).toBe('');
    r.rerender(<ScoreTile score={null} label="no score" error />);
    expect(screen.getByTestId('score').textContent).toBe('!');
    r.rerender(<ScoreTile score={7} label="no score" />);
    expect(screen.getByTestId('score').textContent).toBe('7.0');
  });
  it('yours labels the tile "yours"; no word otherwise, never "fit" (ui-spec)', () => {
    const r = render(<ScoreTile score={5.2} />);
    expect(screen.getByTestId('score').textContent).toBe('5.2');
    expect(screen.queryByText('fit')).toBeNull();
    r.rerender(<ScoreTile score={4.8} yours />);
    expect(screen.getByTestId('score').textContent).toBe('4.8yours');
  });
  it('formats one decimal', () => { render(<ScoreTile score={8} />); expect(screen.getByTestId('score').textContent).toContain('8.0'); });
  it('noProfile shows "-" neutral, error shows "!", ingest shows spinner', () => {
    const r = render(<ScoreTile score={null} noProfile />);
    expect(screen.getByTestId('score').textContent).toBe('-');
    expect(screen.getByTestId('score').className).toContain('bg-muted');
    r.rerender(<ScoreTile score={null} error />);
    expect(screen.getByTestId('score').textContent).toBe('!');
    expect(screen.getByTestId('score').className).toContain('bg-lo-soft');
    r.rerender(<ScoreTile score={null} ingest />);
    expect(screen.getByLabelText('Working')).toBeTruthy();
  });
  it('ingest and error win over a score; null score without noProfile is neutral "-"', () => {
    const r = render(<ScoreTile score={9} ingest />);
    expect(screen.getByLabelText('Working')).toBeTruthy();
    r.rerender(<ScoreTile score={9} error />);
    expect(screen.getByTestId('score').textContent).toBe('!');
    r.rerender(<ScoreTile score={null} />);
    expect(screen.getByTestId('score').textContent).toBe('-');
  });
  it('bands from the displayed one-decimal score: 6.96 shows 7.0 in the hi band; 3.96 is mid', () => {
    expect(band(6.96)).toContain('bg-hi-soft');
    expect(band(3.96)).toContain('bg-mid-soft');
    expect(band(6.94)).toContain('bg-mid-soft');
    render(<ScoreTile score={6.96} />);
    expect(screen.getByTestId('score').textContent).toContain('7.0');
  });
  it('No profile yet tooltip only on a plain no-score tile, not ingesting or failed ones', () => {
    const r = render(<ScoreTile score={null} noProfile />);
    expect(screen.getByTestId('score').title).toBe('No profile yet');
    r.rerender(<ScoreTile score={null} noProfile ingest />);
    expect(screen.getByTestId('score').title).toBe('');
    r.rerender(<ScoreTile score={null} noProfile error />);
    expect(screen.getByTestId('score').title).toBe("Couldn't read this post");
  });
});
