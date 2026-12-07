const isLowSurrogate = (s, i) => {
  const c = s.charCodeAt(i);
  return c >= 0xdc00 && c <= 0xdfff;
};

/**
 * Describe the change from `before` to `after` as one splice.
 * `caret` (cursor position in `after`) resolves ambiguity such as typing "a" in "aaa".
 */
export function diffText(before, after, caret = after.length) {
  if (before === after) return null;
  const max = Math.min(before.length, after.length);
  let suffix = 0;
  const maxSuffix = Math.min(max, after.length - caret);
  while (suffix < maxSuffix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  let prefix = 0;
  while (prefix < max - suffix && before[prefix] === after[prefix]) prefix++;
  // Never split a surrogate pair (emoji and friends).
  while (prefix > 0 && (isLowSurrogate(before, prefix) || isLowSurrogate(after, prefix))) prefix--;
  while (suffix > 0 && (isLowSurrogate(before, before.length - suffix) || isLowSurrogate(after, after.length - suffix))) suffix--;
  return {
    index: prefix,
    remove: before.length - prefix - suffix,
    insert: after.slice(prefix, after.length - suffix),
  };
}
