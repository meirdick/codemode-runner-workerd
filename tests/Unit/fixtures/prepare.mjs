// Runs prepare() of worker/forms.js in node on each source of a JSON list
// (argv[2]) and prints the error rows, or { form }, as one JSON list. Used by
// tests/Unit/FormsSyntaxTest.php.

const { prepare } = await import(new URL("../../../worker/forms.js", import.meta.url).href);

const rows = JSON.parse(process.argv[2]).map((source) => {
  const r = prepare(source);
  return r.error ?? { form: r.form };
});
process.stdout.write(JSON.stringify(rows));
