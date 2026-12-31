export type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string };
export const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
export const decline = <T = never>(reason: string): Parsed<T> => ({ ok: false, reason });
