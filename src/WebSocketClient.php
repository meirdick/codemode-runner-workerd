<?php

declare(strict_types=1);

namespace CodeMode\Workerd;

use RuntimeException;

/**
 * A small RFC 6455 client on PHP streams, for one exchange of text messages.
 * Enough for the WebSocket bridge: no extensions, no compression.
 */
final class WebSocketClient
{
    private const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

    /** @var resource */
    private $stream;

    private string $buffer = '';

    private string $message = '';

    private bool $closed = false;

    /** @param resource $stream */
    private function __construct($stream)
    {
        $this->stream = $stream;
    }

    /**
     * @param  array<string, string>  $headers
     *
     * @throws RuntimeException when the connection or the handshake fails
     */
    public static function connect(Endpoint $endpoint, string $path, array $headers, float $deadline): self
    {
        $timeout = max(0.001, $deadline - microtime(true));
        // tcp_nodelay also applies to tls:// streams, where socket_import_stream() cannot reach the socket.
        $context = stream_context_create([
            'ssl' => ['peer_name' => $endpoint->host, 'SNI_enabled' => true],
            'socket' => ['tcp_nodelay' => $endpoint->unixSocket === null],
        ]);
        $errno = 0;
        $errstr = '';
        $stream = self::quietly(fn () => stream_socket_client($endpoint->socketAddress(), $errno, $errstr, $timeout, STREAM_CLIENT_CONNECT, $context));
        if ($stream === false) {
            throw new RuntimeException("Cannot connect to {$endpoint->socketAddress()}: {$errstr} ({$errno})");
        }
        stream_set_blocking($stream, true);
        if (function_exists('socket_import_stream') && $endpoint->unixSocket === null && ! $endpoint->tls) {
            $socket = socket_import_stream($stream);
            if ($socket !== false) {
                socket_set_option($socket, SOL_TCP, TCP_NODELAY, 1);
            }
        }

        $client = new self($stream);
        $key = base64_encode(random_bytes(16));
        $lines = [
            "GET {$endpoint->basePath}{$path} HTTP/1.1",
            "Host: {$endpoint->hostHeader()}",
            'Upgrade: websocket',
            'Connection: Upgrade',
            "Sec-WebSocket-Key: {$key}",
            'Sec-WebSocket-Version: 13',
        ];
        foreach ($headers as $name => $value) {
            $lines[] = "{$name}: {$value}";
        }
        $client->write(implode("\r\n", $lines)."\r\n\r\n");

        $head = $client->readUntil("\r\n\r\n", $deadline);
        $status = strtok($head, "\r\n");
        if (! is_string($status) || ! preg_match('#^HTTP/1\.1 101 #', $status)) {
            fclose($stream);
            throw new RuntimeException('WebSocket handshake failed: '.trim((string) $status));
        }
        $expected = base64_encode(sha1($key.self::GUID, true));
        if (! preg_match('/^sec-websocket-accept:\s*(\S+)/mi', $head, $m) || $m[1] !== $expected) {
            fclose($stream);
            throw new RuntimeException('WebSocket handshake failed: bad Sec-WebSocket-Accept.');
        }

        return $client;
    }

    public function send(string $text): void
    {
        $this->sendFrame(0x1, $text);
    }

    /**
     * The next text message, or null when the server closed the connection.
     * A timeout keeps the bytes read so far, so the caller can call again.
     *
     * @throws WebSocketTimeout when the deadline passes
     * @throws RuntimeException when a message is larger than $maxBytes
     */
    public function receive(float $deadline, int $maxBytes = PHP_INT_MAX): ?string
    {
        while (true) {
            $frame = $this->takeFrame($maxBytes);
            if ($frame === null) {
                $this->fill($deadline);

                continue;
            }
            [$fin, $opcode, $payload] = $frame;
            switch ($opcode) {
                case 0x0: // continuation
                case 0x1: // text
                case 0x2: // binary
                    $this->message .= $payload;
                    if (strlen($this->message) > $maxBytes) {
                        throw new RuntimeException("The loader sent a message larger than {$maxBytes} bytes.");
                    }
                    if ($fin) {
                        $message = $this->message;
                        $this->message = '';

                        return $message;
                    }
                    break;
                case 0x8: // close
                    if (! $this->closed) {
                        $this->closed = true;
                        self::quietly(fn () => $this->sendFrame(0x8, substr($payload, 0, 2)));
                    }

                    return null;
                case 0x9: // ping
                    $this->sendFrame(0xA, $payload);
                    break;
                default: // pong and others
                    break;
            }
        }
    }

    /**
     * One whole frame from the buffer, or null when it is not complete yet.
     *
     * @return array{bool, int, string}|null
     */
    private function takeFrame(int $maxBytes): ?array
    {
        $have = strlen($this->buffer);
        if ($have < 2) {
            return null;
        }
        $h0 = ord($this->buffer[0]);
        $h1 = ord($this->buffer[1]);
        if (($h1 & 0x80) !== 0) {
            throw new RuntimeException('The server sent a masked frame.');
        }
        $length = $h1 & 0x7F;
        $offset = 2;
        if ($length === 126) {
            if ($have < 4) {
                return null;
            }
            $length = unpack('n', substr($this->buffer, 2, 2))[1];
            $offset = 4;
        } elseif ($length === 127) {
            if ($have < 10) {
                return null;
            }
            $length = unpack('J', substr($this->buffer, 2, 8))[1];
            $offset = 10;
        }
        if ($length > $maxBytes || $length < 0) {
            throw new RuntimeException("The loader sent a message larger than {$maxBytes} bytes.");
        }
        if ($have < $offset + $length) {
            return null;
        }
        $payload = substr($this->buffer, $offset, $length);
        $this->buffer = substr($this->buffer, $offset + $length);

        return [($h0 & 0x80) !== 0, $h0 & 0x0F, $payload];
    }

    public function close(): void
    {
        if (! $this->closed) {
            $this->closed = true;
            try {
                $this->sendFrame(0x8, pack('n', 1000));
            } catch (RuntimeException) {
                // The peer is gone.
            }
        }
        if (is_resource($this->stream)) {
            fclose($this->stream);
        }
    }

    private function sendFrame(int $opcode, string $payload): void
    {
        $length = strlen($payload);
        $frame = chr(0x80 | $opcode);
        if ($length < 126) {
            $frame .= chr(0x80 | $length);
        } elseif ($length < 65536) {
            $frame .= chr(0x80 | 126).pack('n', $length);
        } else {
            $frame .= chr(0x80 | 127).pack('J', $length);
        }
        $mask = random_bytes(4);
        $frame .= $mask;
        // XOR with the mask repeated. The result has the length of the payload.
        $frame .= $payload ^ str_repeat($mask, intdiv($length, 4) + 1);
        $this->write($frame);
    }

    /**
     * Runs a stream call without PHP warnings. The caller checks the result.
     *
     * @template T
     *
     * @param  callable(): T  $fn
     * @return T
     */
    private static function quietly(callable $fn): mixed
    {
        set_error_handler(fn () => true);
        try {
            return $fn();
        } catch (RuntimeException) {
            return false;
        } finally {
            restore_error_handler();
        }
    }

    private function write(string $data): void
    {
        while ($data !== '') {
            $n = self::quietly(fn () => fwrite($this->stream, $data));
            if ($n === false || $n === 0) {
                throw new RuntimeException('The WebSocket connection is closed.');
            }
            $data = substr($data, $n);
        }
    }

    private function fill(float $deadline): void
    {
        $remaining = $deadline - microtime(true);
        if ($remaining <= 0) {
            throw new WebSocketTimeout('Timed out waiting for the loader.');
        }
        $read = [$this->stream];
        $write = $except = null;
        $sec = (int) floor($remaining);
        $usec = (int) (($remaining - $sec) * 1_000_000);
        $ready = self::quietly(fn () => stream_select($read, $write, $except, $sec, $usec));
        if ($ready === false) {
            throw new RuntimeException('stream_select failed on the WebSocket.');
        }
        if ($ready === 0) {
            throw new WebSocketTimeout('Timed out waiting for the loader.');
        }
        $chunk = fread($this->stream, 65536);
        if ($chunk === false || ($chunk === '' && feof($this->stream))) {
            throw new RuntimeException('The loader closed the WebSocket connection.');
        }
        $this->buffer .= $chunk;
    }

    private function readUntil(string $marker, float $deadline): string
    {
        while (($pos = strpos($this->buffer, $marker)) === false) {
            if (strlen($this->buffer) > 65536) {
                throw new RuntimeException('The WebSocket handshake response is too long.');
            }
            $this->fill($deadline);
        }
        $out = substr($this->buffer, 0, $pos);
        $this->buffer = substr($this->buffer, $pos + strlen($marker));

        return $out;
    }
}
