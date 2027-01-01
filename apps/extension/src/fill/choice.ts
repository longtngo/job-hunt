// The write layer's own rule, apart from it so that the engine can ask without loading the page's side.
import type { Field } from '@jh/shared/form-scan';

/** Whether a field can be taken back to `was`. A radio group or a button pair has no way back to nothing chosen. */
export const canReturn = (kind: Field['kind'], was: string) => was !== '' || (kind !== 'radio' && kind !== 'buttons');
