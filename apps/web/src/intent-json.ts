// V1 intents have at most nine fields and only lastConfirmed can be nested.
// Check names before JSON.parse collapses duplicate object members.
export function parseIntentJson(raw: string): unknown {
  const stack: Set<string>[] = [];
  try {
    for (let i = 0; i < raw.length; i++) {
      const char = raw[i];
      if (char === "{") {
        if (stack.length === 2) throw new SyntaxError();
        stack.push(new Set());
      } else if (char === "}") {
        if (!stack.pop()) throw new SyntaxError();
      } else if (char === "[" || char === "]") {
        throw new SyntaxError();
      } else if (char === '"') {
        const start = i;
        while (++i < raw.length && raw[i] !== '"') {
          if (raw[i] === "\\") i++;
        }
        if (i >= raw.length) throw new SyntaxError();
        const token: string = JSON.parse(raw.slice(start, i + 1));
        if (/[\uD800-\uDFFF]/u.test(token)) throw new SyntaxError();
        while (/[ \t\r\n]/.test(raw[i + 1])) i++;
        if (raw[i + 1] === ":") {
          const names = stack.at(-1);
          if (!names || names.size === 9 || names.has(token)) throw new SyntaxError();
          names.add(token);
        }
      }
    }
    if (stack.length) throw new SyntaxError();
    return JSON.parse(raw);
  } catch {
    // Native parse errors can include fragments of session evidence.
    throw new SyntaxError("Invalid intent JSON");
  }
}
