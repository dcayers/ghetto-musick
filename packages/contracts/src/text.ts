import { z } from "zod";

export const NUL_MESSAGE = "Remove the null character (U+0000), which cannot be stored";

/**
 * Text somebody typed, trimmed, for a field that is kept in the database.
 *
 * Postgres text holds any character but U+0000, and refuses the whole write
 * over one. Refused here it is a 400 that says what is wrong. A pasted one is
 * the likely source, and it is refused and not stripped so that what is saved is
 * always what was sent.
 *
 * Add the field's own limits to it: `storedTextSchema.min(1).max(200)`.
 */
export const storedTextSchema = z
  .string()
  .trim()
  .refine((value) => !value.includes("\u0000"), { message: NUL_MESSAGE });
