// Source forms and syntax (SPEC.md rules 3.2 to 3.5, 3.7, 3.8), before any
// isolate exists. A port of detectForm() and usesModuleSyntax() of the
// reference harness (packages/codemode/reference/run-node.mjs) to acorn in
// the loader: workerd allows no code from strings, so the loader cannot ask
// V8 to compile the program first.
//
// prepare(source) returns one of:
//   { error: { type, message, line, column } }
//   { form: 1 | 2, module }   module: the text of program.js
//
// program.js is an ES module (the only kind a Dynamic Worker takes):
//   line 1:  the import() gate, then the wrapper start
//   line 2+: the program, so a stack line N is source line N - 1
// A dynamic import() becomes a call of the gate under a name of 6 characters
// (the length of "import", so lines and columns stay). The gate ends the run
// with unsupported (rule 3.8). The name is random for each run and does not
// occur anywhere in the source, so the program cannot read, replace or
// shadow it (F03). The wrapper has no other name in scope.

import * as acorn from "./vendor/acorn.mjs";

const tt = acorn.tokTypes;
const NAME_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_$";

// "$" and 5 random characters: a valid identifier, never a reserved word.
export function gateName(source) {
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(5));
    let name = "$";
    for (const b of bytes) name += NAME_CHARS[b & 63];
    if (!source.includes(name)) return name;
  }
}

const prelude = (name) => `import { importCall as ${name} } from "./gate.js"; `;

export const SOURCE_BYTES = 262144;

export function utf8Length(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

// Rule 3.4. Returns { form: 1 } or { form: 2, body } where body is the source
// with the removed `;` and parentheses blanked, so that lines and columns stay.
export function detectForm(source) {
  const one = { form: 1 };
  let tokens;
  try {
    tokens = [...acorn.tokenizer(source, { ecmaVersion: "latest", allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true })];
  } catch {
    return one;
  }
  let first = 0;
  let last = tokens.length - 1;
  const blanks = [];
  if (last < 0) return one;
  if (tokens[last].type === tt.semi) {
    blanks.push(tokens[last]);
    last--;
  }
  if (last > first && tokens[first].type === tt.parenL && tokens[last].type === tt.parenR) {
    let depth = 0;
    let wraps = true;
    for (let i = first; i <= last; i++) {
      if (tokens[i].type === tt.parenL) depth++;
      else if (tokens[i].type === tt.parenR && --depth === 0 && i !== last) {
        wraps = false;
        break;
      }
    }
    if (wraps) {
      blanks.push(tokens[first], tokens[last]);
      first++;
      last--;
    }
  }
  if (last < first) return one;
  let node;
  try {
    node = acorn.parseExpressionAt(source, tokens[first].start, { ecmaVersion: "latest" });
  } catch {
    return one;
  }
  if (node.end !== tokens[last].end) return one;
  const isForm2 = (node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression")
    && node.async && !node.generator && !node.id && node.params.length === 0;
  if (!isForm2) return one;
  let body = source;
  for (const t of blanks) body = body.slice(0, t.start) + " ".repeat(t.end - t.start) + body.slice(t.end);
  return { form: 2, body };
}

// Rule 3.8: does a source that does not parse use an import or export
// declaration, or import.meta? `import` or `export` as a property name is not
// module syntax, and neither is `import(`.
export function usesModuleSyntax(source) {
  const tokens = [];
  try {
    for (const t of acorn.tokenizer(source, { ecmaVersion: "latest", sourceType: "module", allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true })) tokens.push(t);
  } catch {
    // The tokens before the fault still count.
  }
  const afterImport = [tt.name, tt.string, tt.braceL, tt.star, tt.dot];
  const afterExport = [tt.name, tt.braceL, tt.star, tt._default, tt._var, tt._const, tt._function, tt._class];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== tt._import && t.type !== tt._export) continue;
    const previous = tokens[i - 1];
    if (previous !== undefined && (previous.type === tt.dot || previous.type === tt.questionDot)) continue;
    const next = tokens[i + 1];
    if (next === undefined) continue;
    if ((t.type === tt._import ? afterImport : afterExport).includes(next.type)) return t.type.keyword;
  }
  return null;
}

function walk(node, visit) {
  if (!node || typeof node.type !== "string") return;
  visit(node);
  for (const key in node) {
    const v = node[key];
    if (key === "loc" || !v || typeof v !== "object") continue;
    if (Array.isArray(v)) { for (const item of v) walk(item, visit); }
    else walk(v, visit);
  }
}

const SCRIPT = { ecmaVersion: "latest", sourceType: "script", locations: true };

function lineCount(source) {
  return source.split(/\r\n|[\n\r\u2028\u2029]/).length;
}

// The text that bodyError() parses: the source on its own, strict, on line 2.
const bodyText = (source) => `'use strict';\n${source}`;

// The error of the source as a function body on its own, or null when it
// parses. The wrapper can give the token or the position of an error: a
// missing } met the ) of the wrapper, and a stray } closed the wrapper.
function bodyError(source) {
  try {
    acorn.parse(bodyText(source), { ...SCRIPT, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true });
  } catch (e) {
    return e;
  }
  return null;
}

// The V8 texts for acorn's "Unexpected token" (rule 3.7): the end of the
// input, or the closing or separating token at the error.
function v8Text(text, e) {
  if (!(e instanceof SyntaxError) || typeof e.pos !== "number" || !/^Unexpected token \(\d+:\d+\)$/.test(e.message)) return null;
  if (e.pos >= text.length) return "Unexpected end of input";
  const c = text[e.pos];
  return ")]};,:".includes(c) ? `Unexpected token '${c}'` : null;
}

function syntaxError(source, e, lineShift, text = null) {
  const keyword = usesModuleSyntax(source);
  if (keyword !== null) return { error: { type: "unsupported", message: `Modules (${keyword}) are not available in this runtime.`, line: null, column: null } };
  const v8 = text === null ? null : v8Text(text, e);
  const message = v8 ?? String(e && e.message ? e.message : e).replace(/\s*\(\d+:\d+\)$/, "");
  let line = e && e.loc ? e.loc.line - lineShift : null;
  let column = e && e.loc ? e.loc.column + 1 : null;
  // Rule 3.7: an error at the end of the input (in the wrapper) is at the end of the last line.
  const lines = source.split(/\r\n|[\n\r\u2028\u2029]/);
  if (line !== null && (line > lines.length || v8 === "Unexpected end of input")) {
    line = lines.length;
    column = lines[lines.length - 1].length + 1;
  }
  if (line !== null && line < 1) {
    line = 1;
    column = 1;
  }
  return { error: { type: "syntax", message: `SyntaxError: ${message}`, line, column } };
}

export function prepare(source) {
  const size = utf8Length(source);
  if (size > SOURCE_BYTES) {
    return { error: { type: "limit", message: `Source limit exceeded: a program can be at most ${SOURCE_BYTES} bytes.`, line: null, column: null } };
  }
  const shape = detectForm(source);
  // The text that the reference compiles (rule 3.2: strict code).
  const text = shape.form === 2
    ? `'use strict';(function () { return (\n${shape.body}\n); })`
    : `'use strict';(async function () {\n${source}\n})`;
  let ast;
  try {
    ast = acorn.parse(text, SCRIPT);
  } catch (e) {
    const body = shape.form === 1 ? bodyError(source) : null;
    return body === null ? syntaxError(source, e, 1) : syntaxError(source, body, 1, bodyText(source));
  }
  // Form 1: the source must be a function body on its own. A `})` that
  // leaves the wrapper parses, but gives another tree.
  const fn = ast.body.length === 2 && ast.body[1].type === "ExpressionStatement" ? ast.body[1].expression : null;
  if (fn === null || fn.type !== "FunctionExpression" || fn.end !== text.length - 1) {
    const body = bodyError(source);
    if (body !== null) return syntaxError(source, body, 1, bodyText(source));
    const at = lineCount(source);
    return { error: { type: "syntax", message: "SyntaxError: Unexpected token '}'", line: at, column: 1 } };
  }

  // Rule 3.8: import() ends the run when it runs. Rewrite it to the gate.
  const gate = gateName(source);
  const imports = [];
  walk(ast, (node) => {
    if (node.type === "ImportExpression") imports.push(node.start);
  });
  const offset = text.indexOf("\n") + 1; // the program starts after the first line break
  let program = shape.form === 2 ? shape.body : source;
  for (const at of imports) {
    const i = at - offset;
    if (program.slice(i, i + 6) !== "import") {
      return { error: { type: "unsupported", message: "Modules (import()) are not available in this runtime.", line: null, column: null } };
    }
    program = program.slice(0, i) + gate + program.slice(i + 6);
  }

  const module = shape.form === 2
    ? `${prelude(gate)}export default function () { return (\n${program}\n)(); }\n`
    : `${prelude(gate)}export default async function () {\n${program}\n}\n`;
  // A source that is valid strict script code but not module code: await as
  // a name (a variable, a parameter or a function outside an async function),
  // or an HTML-like comment. Module code is strict, as the program is, so
  // nothing else differs (F12: name the cause).
  try {
    acorn.parse(module, { ecmaVersion: "latest", sourceType: "module" });
  } catch (e) {
    const what = /\bawait\b/.test(String(e && e.message)) ? "await as a name" : "HTML-like comments (<!-- and -->)";
    return { error: { type: "unsupported", message: `${what} ${what.startsWith("await") ? "is" : "are"} not available in this runtime.`, line: null, column: null } };
  }
  return { form: shape.form, module };
}
