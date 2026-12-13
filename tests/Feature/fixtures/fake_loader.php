<?php

// Router for `php -S`: a fake loader for the replay bridge. The env variable
// FAKE_LOADER names a JSON file: { "answers": [answer, ...] }. Request N
// gets answer N (the last one repeats). An answer is { "status": int,
// "lines": [object, ...] } or { "status": int, "text": string }. Each request
// body is appended to <file>.log, one line each.

$file = (string) getenv('FAKE_LOADER');
$scenario = json_decode((string) file_get_contents($file), true);
$body = (string) file_get_contents('php://input');
if (($_SERVER['REQUEST_URI'] ?? '') === '/health') {
    header('Content-Type: application/json');
    echo json_encode(['ok' => true, 'version' => 'loader-4/harness-4', 'lastExit' => null]);

    return true;
}
$h = fopen("{$file}.log", 'a+');
flock($h, LOCK_EX);
fseek($h, 0);
$n = substr_count((string) stream_get_contents($h), "\n");
fwrite($h, str_replace("\n", ' ', $body)."\n");
flock($h, LOCK_UN);
fclose($h);
$answers = $scenario['answers'];
$answer = $answers[min($n, count($answers) - 1)];
http_response_code($answer['status'] ?? 200);
if (isset($answer['text'])) {
    echo $answer['text'];

    return true;
}
header('Content-Type: application/x-ndjson');
foreach ($answer['lines'] as $line) {
    echo json_encode($line), "\n";
}

return true;
