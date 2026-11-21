import { BadRequestException } from '@nestjs/common';
import mammoth from 'mammoth';
import { extname } from 'node:path';
import { extractText } from 'unpdf';

const WRONG_TYPE = 'Upload a PDF or Word file.';

/** The stored name (always inside the resume dir) and the text of an uploaded resume; 400 for anything but a readable PDF or DOCX. */
export async function readResume(originalName: string, bytes: Buffer): Promise<{ file: string; text: string }> {
  const base = originalName.split(/[\\/]/).pop() ?? '';
  const ext = extname(base).toLowerCase();
  if (ext !== '.pdf' && ext !== '.docx') throw new BadRequestException(WRONG_TYPE);
  // Only [A-Za-z0-9._-] survives, no leading dot or dash: no separator, no flag, no shell or glob metacharacter.
  const stem = base.slice(0, -ext.length).replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[-.]+/, '').slice(0, 80) || 'resume';
  let text: string;
  try {
    text = ext === '.pdf' ? (await extractText(new Uint8Array(bytes), { mergePages: true })).text : (await mammoth.extractRawText({ buffer: bytes })).value;
  } catch {
    throw new BadRequestException("Couldn't read that file.");
  }
  if (!text.trim()) throw new BadRequestException("Couldn't find any text in that file.");
  return { file: stem + ext, text };
}
