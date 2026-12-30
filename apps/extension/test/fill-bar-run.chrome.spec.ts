// The bar while a run works, and when the AI or the app does not answer.
import { describe, it } from 'vitest';
import { until, doc, input, FORM, app, page, load, press, find, by, sum, click, notOnBody, filled, everywhere, setup } from './fill-bar';

describe('the fill bar (real Chrome)', () => {
  setup();

  it('working, then Stop, then Write them', async () => {
    app.state.answers['Why us'] = 'pending';
    await load(doc(FORM));
    await press();
    await find((d) => d.k === 'sum' && d.data.includes('more on their way'));
    await everywhere('working');
    await click('stop');
    await find((d) => d.k === 'bad' && d.data === 'Stopped. 1 answer not written.');
    await notOnBody();
    await everywhere('stopped');
    app.state.answers['Why us'] = { ai: 'Later.' };
    await click('retry');
    await until(() => page.inputValue('[name=why]'), (v) => v === 'Later.');
  });

  it('the AI not answering has its own line and Try again', async () => {
    app.state.answers['Why us'] = { left: 'ai-failed' };
    await filled();
    await find((d) => d.k === 'bad' && d.data.startsWith("The AI didn't answer."));
    await by('retry');
    await everywhere('ai-failed');
  });

  it('a poll the app fails is a line in the bar, not the AI not answering', async () => {
    app.state.answers['Why us'] = 'pending';
    await load(doc(FORM));
    await press();
    await find((d) => d.k === 'sum' && d.data.includes('more on their way'));
    app.state.status = 500;
    await find((d) => d.k === 'bad' && d.data === "Couldn't reach Job hunt.", 25_000);
    await sum('2 to check, 2 left for you').catch(() => sum('1 to check, 3 left for you'));
    await by('undo');
    await everywhere('app-away');
  }, 90_000);

  it('all checked, and no Looks right in the bar', async () => {
    app.state.answers = { 'Full name': 'Ada Lovelace' };
    await load(doc(input('Full name', 'name')));
    await press();
    await sum('All checked. Submit it yourself when ready.');
    await everywhere('checked');
  });
});
