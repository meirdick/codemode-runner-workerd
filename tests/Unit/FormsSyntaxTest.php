<?php

declare(strict_types=1);

// Check finding F7 (trial fault Q5): the loader parses form 1 inside a
// wrapper function. The wrapper gave the position of a stray } or ), and
// every error was "Unexpected token" with no token. The source alone gives
// the error of the source, as the interpreter runner does (rule 3.7).

/**
 * @param  list<string>  $sources
 * @return list<array<string, mixed>>
 */
function prepareRows(array $sources): array
{
    if (trim((string) shell_exec('command -v node')) === '') {
        test()->markTestSkipped('node is not installed.');
    }
    $process = proc_open(['node', __DIR__.'/fixtures/prepare.mjs', json_encode($sources, JSON_THROW_ON_ERROR)], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    $out = (string) stream_get_contents($pipes[1]);
    $err = (string) stream_get_contents($pipes[2]);
    expect(proc_close($process))->toBe(0, $err);

    return json_decode($out, true, flags: JSON_THROW_ON_ERROR);
}

it('reports a source that ends too early as the end of the input', function (string $source, int $line, int $column) {
    expect(prepareRows([$source])[0])->toBe(['type' => 'syntax', 'message' => 'SyntaxError: Unexpected end of input', 'line' => $line, 'column' => $column]);
})->with([
    'missing }' => ['if (true) { return 1;', 1, 22],
    'unclosed call' => ['return f(1', 1, 11],
    'unclosed array' => ['return [1, 2', 1, 13],
    'unfinished expression' => ['return 1 +', 1, 11],
    'missing } before a last-line comment' => ["if (x) {\n  return 1;\n// c", 3, 5],
]);

it('reports a stray closing token where it is in the source', function (string $source, string $token, int $line, int $column) {
    expect(prepareRows([$source])[0])->toBe(['type' => 'syntax', 'message' => "SyntaxError: Unexpected token '{$token}'", 'line' => $line, 'column' => $column]);
})->with([
    'stray }' => ['return 1; }', '}', 1, 11],
    'stray } on its own line' => ["return 1;\n}\nfoo();", '}', 2, 1],
    'wrapper escape' => ['return 1; }) + (function(){', '}', 1, 11],
    'stray )' => ['return 1; )', ')', 1, 11],
    'stray ]' => ['return [1]]', ']', 1, 11],
    'missing ) in a call' => ['return (1;', ';', 1, 10],
]);

it('keeps the rows of other errors and of a valid program', function () {
    expect(prepareRows(['return 1;', "const a = 1;\nconst b = ;", 'return "abc', 'export const a = 1;']))->toBe([
        ['form' => 1],
        ['type' => 'syntax', 'message' => "SyntaxError: Unexpected token ';'", 'line' => 2, 'column' => 11],
        ['type' => 'syntax', 'message' => 'SyntaxError: Unterminated string constant', 'line' => 1, 'column' => 8],
        ['type' => 'unsupported', 'message' => 'Modules (export) are not available in this runtime.', 'line' => null, 'column' => null],
    ]);
});
