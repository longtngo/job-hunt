// Pins every user-facing string. The four marked [new] in the plan await the user's OK; if a wording changes,
// this file and texts.ts are the only places it changes.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TEXTS } from './texts';

describe('TEXTS', () => {
  it('holds the agreed strings exactly', () => {
    expect(TEXTS.appName).toBe('Job hunt');
    expect(TEXTS.contextMenu).toBe('Send link to Job hunt');
    expect(TEXTS.plusLabel).toBe('Send to Job hunt');
    expect(TEXTS.sent).toBe('Sent to Job hunt');
    expect(TEXTS.known).toBe('Already in Job hunt');
    expect(TEXTS.retry).toBe("Couldn't send - click to try again");
    expect(TEXTS.unreachable).toBe("Couldn't reach Job hunt - is it running?");
    expect(TEXTS.rulesUnavailable).toBe("Can't load job-link rules - right-click and drop still work");
    expect(TEXTS.addressHelp).toBe('Links are sent to this address. The app does the checks later.');
    expect(TEXTS.answered).toBe('Job hunt answered');
    expect(TEXTS.reloadAppTab).toBe('If Job hunt was open before you installed, reload that tab.');
    expect(TEXTS.noHiddenSites).toBe('No hidden sites');
    expect(TEXTS.hiddenHint).toBe('Use Hide on this site in the Job hunt button\'s menu to add one.');
    expect(TEXTS.openingTab).toBe('Opening Job hunt in a new tab');
    // The four [new] texts, built to the defaults.
    expect(TEXTS.notALink).toBe('Not a link');
    expect(TEXTS.updated).toBe('Job hunt was updated - reload this page');
    expect(TEXTS.reloadExtension).toBe('Reload the Job hunt extension');
    expect(TEXTS.setAddress).toBe('Set the app address in Options');
    expect(TEXTS.unconfirmed).toBe("Couldn't confirm - try again");
  });

  it('holds the replaced-code strings exactly', () => {
    expect(TEXTS.replaced).toBe('This code was replaced by a new one.');
    expect(TEXTS.replacedHow).toBe('Copy the new code: Job hunt, Settings, Browser extension.');
    expect(TEXTS.openDesktop).toBe('Open the Job hunt desktop app.');
    expect(TEXTS.replacedSend).toBe('This code was replaced by a new one. Copy the new code: Job hunt, Settings, Browser extension.');
  });

  it('holds the options page strings exactly', () => {
    expect(TEXTS.pageName).toBe('Options');
    expect(TEXTS.addressLabel).toBe('App address');
    expect(TEXTS.testButton).toBe('Test');
    expect(TEXTS.hiddenHeading).toBe('Hidden sites');
    expect(TEXTS.showAgain).toBe('Show again');
    expect(TEXTS.badAddress).toBe('Use an https address, or http on localhost.');
  });

  it('holds the corner menu strings exactly', () => {
    expect(TEXTS.menuOpen).toBe('Open Job hunt');
    expect(TEXTS.menuOptions).toBe('Options');
    expect(TEXTS.menuHide).toBe('Hide on this site');
    expect(TEXTS.menuShow).toBe('Show on this site');
    expect(TEXTS.menuHideFill).toBe('Hide the Fill button');
    expect(TEXTS.menuShowFill).toBe('Show the Fill button');
    expect(TEXTS.fillHidden).toBe('Hidden on all sites. This menu can show it again.');
    expect(TEXTS.cornerTip).toBe('Job hunt menu. Drag to move.');
  });

  it('holds the saved-answer strings exactly', () => {
    expect(TEXTS.tagSaved).toBe('Your saved answer');
    expect(TEXTS.savedFor).toBe('You saved this answer for:');
    expect(TEXTS.savedNotChecked).toBe('Your saved answer, not checked');
    expect(TEXTS.why.you).toBe('Only you can answer. No saved answer.');
    expect(TEXTS.why.pay).toBe('Pay is never guessed. No saved answer.');
    expect(TEXTS.listWhy).toEqual({ you: 'Only you can answer', pay: 'Pay is never guessed' });
  });

  it('holds the guess, self-ID and next strings exactly', () => {
    expect(TEXTS.tagGuess).toBe('AI guess');
    expect(TEXTS.guessSource).toBe('Nothing you gave says this.');
    expect(TEXTS.guessNotChecked).toBe('AI guess, not checked');
    expect(TEXTS.selfId('No')).toBe('Your self-ID answer: No');
    expect(TEXTS.nextYou).toBe('Next for you');
  });

  it('holds the switch labels exactly', () => {
    expect(TEXTS.showPlusLabel).toBe('Show a plus beside job links');
    expect(TEXTS.showFillLabel).toBe('Show the "Fill the form" button on pages with a form');
    expect(TEXTS.showMenuLabel).toBe('Show "Send link to Job hunt" when right-clicking a link');
  });

  it('holds the Options connection strings exactly', () => {
    expect(TEXTS.connectionHeading).toBe('Connection');
    expect(TEXTS.pairingLabel).toBe('Pairing code');
    expect(TEXTS.pairingPlaceholder).toBe('jh1-...');
    expect(TEXTS.pairingHelp).toBe('Copy it in Job hunt: Settings, Browser extension.');
    expect(TEXTS.checking).toBe('Checking...');
    expect(TEXTS.connectedTitle(27481)).toBe('Desktop app on this computer, port 27481');
    expect(TEXTS.connectedLines).toEqual(['Plus signs now work on job links.', 'Reload job tabs opened before pairing.']);
    expect(TEXTS.moved).toBe('The app moved. Found it again.');
    expect(TEXTS.repaste).toBe('Paste a new code');
    expect(TEXTS.tryAgain).toBe('Try again');
    expect(TEXTS.notACode).toBe('That is not a pairing code.');
    expect(TEXTS.notACodeHint).toBe('Copy it in Job hunt: Settings, Browser extension. It starts with jh1-.');
    expect(TEXTS.useWeb).toBe('Use a web address instead');
    expect(TEXTS.useDesktop).toBe('Use the desktop app instead');
  });

  it('formats the refusal with the status code', () => {
    expect(TEXTS.refused(403)).toBe('Job hunt refused the link (HTTP 403)');
    expect(TEXTS.refused(500)).toBe('Job hunt refused the link (HTTP 500)');
  });

  it('leaves the options page title empty in the html, so options.ts fills it from TEXTS', () => {
    const html = readFileSync(new URL('./options.html', import.meta.url), 'utf8');
    expect(html.match(/<title>([^<]*)<\/title>/)?.[1], 'options.html hardcodes its title').toBe('');
  });
});
