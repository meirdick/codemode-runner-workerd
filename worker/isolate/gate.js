// The import() gate of a program (SPEC.md rule 3.8). program.js imports
// importCall under a random name and calls it for each dynamic import();
// the harness sets gate.importCall. A call before that waits forever.
export const gate = { importCall() { return new Promise(() => {}); } };

export function importCall(specifier, options) {
  return gate.importCall(specifier, options);
}
