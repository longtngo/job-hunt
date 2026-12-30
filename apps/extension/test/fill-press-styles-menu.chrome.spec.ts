// What a page can put on <html> neither cuts the menu item nor gets a press on it taken unseen (real Chrome).
import { describe } from 'vitest';
import { TARGETS, stylesAgainst, setup } from './fill-press';

describe('a press that is the person\'s (real Chrome)', () => {
  setup();
  stylesAgainst(TARGETS[1]);
});
