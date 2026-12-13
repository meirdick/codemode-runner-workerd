<?php

declare(strict_types=1);

namespace CodeMode\Workerd;

use InvalidArgumentException;

/**
 * Where the loader Worker listens: `http://host:port`, `https://host`, or
 * `unix:///path/to/socket` for a local socket.
 */
final readonly class Endpoint
{
    private function __construct(
        public string $baseUrl,
        public ?string $unixSocket,
        public string $host,
        public int $port,
        public bool $tls,
        public string $basePath,
    ) {}

    public static function parse(string $endpoint): self
    {
        if (str_starts_with($endpoint, 'unix://')) {
            $path = substr($endpoint, strlen('unix://'));
            if ($path === '' || $path[0] !== '/') {
                throw new InvalidArgumentException("A unix endpoint needs an absolute path: {$endpoint}");
            }

            return new self('http://localhost', $path, 'localhost', 0, false, '');
        }

        $parts = parse_url($endpoint);
        if ($parts === false || ! isset($parts['scheme'], $parts['host']) || ! in_array($parts['scheme'], ['http', 'https'], true)) {
            throw new InvalidArgumentException("Not an http, https or unix endpoint: {$endpoint}");
        }
        $tls = $parts['scheme'] === 'https';
        $port = $parts['port'] ?? ($tls ? 443 : 80);
        $basePath = rtrim($parts['path'] ?? '', '/');

        return new self(rtrim($endpoint, '/'), null, $parts['host'], $port, $tls, $basePath);
    }

    public function url(string $path): string
    {
        return $this->baseUrl.$path;
    }

    /** The address for stream_socket_client(). */
    public function socketAddress(): string
    {
        if ($this->unixSocket !== null) {
            return 'unix://'.$this->unixSocket;
        }

        return ($this->tls ? 'tls://' : 'tcp://').$this->host.':'.$this->port;
    }

    public function hostHeader(): string
    {
        $default = $this->tls ? 443 : 80;

        return $this->unixSocket !== null || $this->port === $default ? $this->host : "{$this->host}:{$this->port}";
    }
}
