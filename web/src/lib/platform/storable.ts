/** The value without the characters that Postgres does not store: NUL and a half of a pair. */
export function storable<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_key, item) => {
      if (typeof item === "string") return storableText(item);
      if (item === null || typeof item !== "object" || Array.isArray(item)) return item;
      return Object.fromEntries(
        Object.entries(item).map(([key, entry]) => [storableText(key), entry]),
      );
    }),
  );
}

/**
 * As `storable`, for a row that goes to the driver as it is: a `Date`, a `Buffer` and any other
 * object that is not plain stay the same object, and so does a value that needed no change.
 */
export function storableRow<T>(value: T): T {
  return storableDeep(value) as T;
}

function storableDeep(value: unknown): unknown {
  if (typeof value === "string") return storableText(value);
  if (Array.isArray(value)) {
    let changed = false;
    const items = value.map((item) => {
      const stored = storableDeep(item);
      changed ||= stored !== item;
      return stored;
    });
    return changed ? items : value;
  }
  if (!isPlainObject(value)) return value;
  let changed = false;
  const entries = Object.entries(value).map(([key, item]) => {
    const storedKey = storableText(key);
    const stored = storableDeep(item);
    changed ||= storedKey !== key || stored !== item;
    return [storedKey, stored] as const;
  });
  return changed ? Object.fromEntries(entries) : value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function storableText(text: string): string {
  if (!text.includes("\0") && text.isWellFormed()) return text;
  return text.replaceAll("\0", "").toWellFormed();
}
