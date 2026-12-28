// Every user-facing string in one place, so a wording change touches this file and the specs that quote it.
// The four marked [new] were built to the defaults the pause record wrote; they await the user's OK.
const REPLACED = 'This code was replaced by a new one.';
const REPLACED_HOW = 'Copy the new code: Job hunt, Settings, Browser extension.';

export const TEXTS = {
  // Options page (ui-spec "Options page"). `badAddress` is the one string the ui-spec does not name: a refusal
  // has to say what was wrong, and this states the rule normalizeOrigin enforces.
  pageName: 'Options',
  addressLabel: 'App address',
  testButton: 'Test',
  hiddenHeading: 'Hidden sites',
  showAgain: 'Show again',
  badAddress: 'Use an https address, or http on localhost.',
  // The Options connection section (ui-spec B).
  connectionHeading: 'Connection',
  pairingLabel: 'Pairing code',
  pairingPlaceholder: 'jh1-...',
  pairingHelp: 'Copy it in Job hunt: Settings, Browser extension.',
  checking: 'Checking...',
  connectedTitle: (port: number) => `Desktop app on this computer, port ${port}`,
  connectedLines: ['Plus signs now work on job links.', 'Reload job tabs opened before pairing.'],
  moved: 'The app moved. Found it again.',
  repaste: 'Paste a new code',
  tryAgain: 'Try again',
  notACode: 'That is not a pairing code.',
  notACodeHint: 'Copy it in Job hunt: Settings, Browser extension. It starts with jh1-.',
  useWeb: 'Use a web address instead',
  useDesktop: 'Use the desktop app instead',
  // The app's name, also the manifest's. Used as the notification title, which Chrome requires.
  appName: 'Job hunt',
  contextMenu: 'Send link to Job hunt',
  plusLabel: 'Send to Job hunt',
  sent: 'Sent to Job hunt',
  retry: "Couldn't send - click to try again",
  unreachable: "Couldn't reach Job hunt - is it running?",
  refused: (code: number) => `Job hunt refused the link (HTTP ${code})`,
  rulesUnavailable: "Can't load job-link rules - right-click and drop still work",
  lookLabel: 'Plus sign look',
  lookPage: 'Match page',
  lookLight: 'Light',
  lookDark: 'Dark',
  lookHelp: "Match page picks light or dark from the page's background. The drop spot follows it.",
  addressHelp: 'Links are sent to this address. The app does the checks later.',
  answered: 'Job hunt answered',
  reloadAppTab: 'If Job hunt was open before you installed, reload that tab.',
  noHiddenSites: 'No hidden sites',
  hiddenHint: 'Use Hide on this site in the drop spot menu to add one.',
  openingTab: 'Opening Job hunt in a new tab',
  notALink: 'Not a link',
  updated: 'Job hunt was updated - reload this page',
  setAddress: 'Set the app address in Options',
  openDesktop: 'Open the Job hunt desktop app.',
  unconfirmed: "Couldn't confirm - try again",
  // The desktop app made a new pairing code, so the pasted one no longer works.
  replaced: REPLACED,
  replacedHow: REPLACED_HOW,
  replacedSend: `${REPLACED} ${REPLACED_HOW}`,
  // The corner drop button's menu, and the chevron that opens it. `menuOptions` repeats `pageName` on purpose: the
  // menu item and the options page's own heading are two surfaces, and rewording one is not a decision about the other.
  menuOpen: 'Open Job hunt',
  menuOptions: 'Options',
  menuHide: 'Hide on this site',
  menuChevron: 'Drop spot menu',
  showPlusLabel: 'Show a plus beside job links',
  showMenuLabel: 'Show "Send link to Job hunt" when right-clicking a link',
} as const;