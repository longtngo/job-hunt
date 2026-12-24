import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { SavedAnswer } from '@jh/shared';
import { eq } from 'drizzle-orm';
import type { DbHandle } from '../db/db';
import { savedAnswers } from '../db/schema';
import { DB } from '../db/tokens';
import { isSecret } from './extract';

/** The lookup key of a form label: lowercase, no `*`, `(required)` or punctuation, single spaces. `+`, `#` and `.` stay inside a word (C++, C#, C and Node.js differ); a dot ending a word goes. */
export const savedKey = (label: string): string =>
  label
    .toLowerCase()
    .replace(/\(required\)/g, '')
    .replace(/[^\p{L}\p{N}\s+#.]/gu, '')
    .replace(/\.+(?=\s|$)/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** A run of 7+ digits once spaces, dashes and dots are gone: an account, card or ID number whatever its question says. */
export const longNumber = (v: string): boolean => /\d{7,}/.test(v.replace(/[\s.-]/g, ''));
/** The profile's phone rule: the one label whose answer may be a long number. */
export const PHONE = /^(your )?(mobile |cell )?phone( number)?$/;

type Row = typeof savedAnswers.$inferSelect;
/** How long a deleted answer can be brought back. */
const KEEP_MS = 10 * 60_000;
const view = (r: Row): SavedAnswer => ({ id: r.id, key: r.key, question: r.question, answer: r.answer, uses: r.uses, lastUsedOn: r.lastUsedOn, secret: isSecret({ name: null, attrs: '', label: r.question }) });

@Injectable()
export class SavedAnswers {
  // ponytail: deleted rows wait in memory, so a restart ends their Undo; a deleted_at column if that ever matters.
  private readonly removed = new Map<number, { row: Row; until: number }>();
  constructor(@Inject(DB) private readonly handle: DbHandle) {}
  private get db() {
    return this.handle.db;
  }
  private keyOf(question: string): string {
    const key = savedKey(question);
    if (!key) throw new BadRequestException('question: Write a question with some words in it.');
    return key;
  }
  private row(id: number): Row {
    const r = this.db.select().from(savedAnswers).where(eq(savedAnswers.id, id)).get();
    if (!r) throw new NotFoundException(`Saved answer ${id} not found`);
    return r;
  }

  list(): SavedAnswer[] {
    return this.db.select().from(savedAnswers).orderBy(savedAnswers.id).all().map(view);
  }

  add(i: { question: string; answer: string }): SavedAnswer {
    const key = this.keyOf(i.question);
    if (this.find(key)) throw new ConflictException('You already saved an answer to that question.');
    return view(this.db.insert(savedAnswers).values({ key, question: i.question, answer: i.answer }).returning().get());
  }

  edit(id: number, i: { question: string; answer: string }): SavedAnswer {
    this.row(id);
    const key = this.keyOf(i.question);
    const clash = this.find(key);
    if (clash && clash.id !== id) throw new ConflictException('You already saved an answer to that question.');
    return view(this.db.update(savedAnswers).set({ key, question: i.question, answer: i.answer }).where(eq(savedAnswers.id, id)).returning().get());
  }

  remove(id: number): void {
    const row = this.row(id);
    this.db.delete(savedAnswers).where(eq(savedAnswers.id, id)).run();
    for (const [k, v] of this.removed) if (v.until < Date.now()) this.removed.delete(k);
    this.removed.set(id, { row, until: Date.now() + KEEP_MS });
  }

  /** Undo of a delete: the same row, with its id (so its place), use count and last use. Ids are never reused (AUTOINCREMENT). */
  restore(id: number): SavedAnswer {
    const gone = this.removed.get(id);
    if (!gone || gone.until < Date.now()) throw new NotFoundException('That answer can no longer be brought back.');
    if (this.find(gone.row.question)) throw new ConflictException('You already saved an answer to that question.');
    const back = view(this.db.insert(savedAnswers).values(gone.row).returning().get());
    this.removed.delete(id);
    return back;
  }

  find(label: string): SavedAnswer | undefined {
    const r = this.db.select().from(savedAnswers).where(eq(savedAnswers.key, savedKey(label))).get();
    return r && view(r);
  }

  /** The user asked to remember this answer. An essay is never kept (I6), nor a long number unless the field is the phone (X1); a label with no words has no key. */
  remember(label: string, answer: string, opts: { essay: boolean }): void {
    const key = savedKey(label);
    if (opts.essay || !key || (longNumber(answer) && !PHONE.test(key))) return;
    this.db.insert(savedAnswers).values({ key, question: label, answer }).onConflictDoUpdate({ target: savedAnswers.key, set: { question: label, answer } }).run();
  }

  used(id: number, company: string): void {
    const r = this.row(id);
    this.db.update(savedAnswers).set({ uses: r.uses + 1, lastUsedOn: company }).where(eq(savedAnswers.id, id)).run();
  }
}
