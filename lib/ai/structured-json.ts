type JsonObject = Record<string, unknown>;
type Roots = { object: JsonObject; array: unknown[]; either: JsonObject | unknown[] };

/** Read complete top-level payloads only. A truncated parent never exposes its children. */
export function extractStructuredJson<K extends keyof Roots>(
  raw: string, root: K, accept?: (value: Roots[K]) => boolean, comments = false,
): Roots[K] {
  // Far above the 600–2400 token response budgets. Never parse a prefix of an oversized response.
  if (raw.length > 65536) throw new Error("Structured response exceeds 64 KiB scan limit");
  const endThink = /<\/think>/ig;
  const stack: string[] = [];
  let quoted = false;
  let start = 0;
  let fragment = "";
  let lastError = "no matching top-level payload";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (comments && !quoted && ch === "/" && (stack.length || i === 0 || /\s/.test(raw[i - 1]))
      && (raw[i + 1] === "/" || raw[i + 1] === "*")) {
      if (stack.length) fragment += raw.slice(start, i) + " ";
      if (raw[i + 1] === "*") {
        const end = raw.indexOf("*/", i + 2);
        if (end < 0) throw new Error("Unterminated JSON comment");
        i = end + 1;
      } else {
        while (i + 1 < raw.length && !/[\r\n]/.test(raw[i + 1])) i++;
      }
      start = i + 1;
      continue;
    }
    if (!stack.length) {
      if (ch === "<" && raw.slice(i, i + 7).toLowerCase() === "<think>") {
        endThink.lastIndex = i + 7;
        if (!endThink.test(raw)) break;
        i = endThink.lastIndex - 1;
        continue;
      }
      if (ch !== "{" && ch !== "[") continue;
      start = i;
      fragment = "";
    } else if (quoted) {
      if (ch === "\\") i++;
      else if (ch === '"') quoted = false;
      continue;
    } else if (ch === '"') {
      quoted = true;
      continue;
    }

    if (ch === "{" || ch === "[") {
      stack.push(ch === "{" ? "}" : "]");
    } else if (ch === "}" || ch === "]") {
      if (stack.pop() !== ch) throw new Error("Mismatched JSON delimiters");
      if (stack.length) continue;
      let value: unknown;
      try {
        value = JSON.parse(fragment + raw.slice(start, i + 1));
      } catch (err) {
        lastError = err instanceof Error ? err.message : "invalid JSON";
        continue;
      }
      if (root !== "either" && Array.isArray(value) !== (root === "array")) continue;
      // Every candidate begins with { or [, and the requested root was checked above.
      const candidate = value as Roots[K];
      if (!accept || accept(candidate)) return candidate;
      lastError = "unexpected payload shape";
    }
  }
  throw new Error(stack.length ? "Truncated top-level JSON payload" : lastError);
}
