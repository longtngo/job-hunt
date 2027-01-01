// The write layer's own rule, apart from it so that the engine can ask without loading the page's side.
import type { Field } from '@jh/shared/form-scan';

/** Whether a field can be taken back to `was`. A radio group, a button pair and a list the page draws have no way back to nothing chosen. */
export const canReturn = ({ kind, drawn }: Pick<Field, 'kind' | 'drawn'>, was: string) => was !== '' || (kind !== 'radio' && kind !== 'buttons' && !drawn);

/** Written by opening a list: it takes several tasks, so it waits for a quiet moment in a queue of its own (dropdown.ts). */
export const opens = ({ kind, drawn }: Pick<Field, 'kind' | 'drawn'>) => kind === 'combobox' || drawn === true;
