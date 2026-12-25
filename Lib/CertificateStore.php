<?php

namespace Modules\ModuleGetSsl\Lib;

/**
 * Reads certificates issued by acme.sh and keeps the module's own renewal state next to them.
 */
final class CertificateStore
{
    private const STATE_FILE = 'module-state.json';
    private const STATE_FINGERPRINT = 'installedFingerprint';
    private const STATE_LAST_ISSUE = 'lastIssueAttempt';
    private const ISSUE_RETRY_SECONDS = 86400;

    private string $configHome;

    public function __construct(string $configHome)
    {
        $this->configHome = $configHome;
    }

    /**
     * Finds the certificate acme.sh has successfully issued for the primary identifier.
     *
     * acme.sh creates the .conf file before contacting the CA, so only
     * Le_CertCreateTime proves that a certificate was really issued.
     *
     * @return array|null ['confPath' => string, 'certPath' => string, 'keyPath' => string, 'isEcc' => bool]
     */
    public function find(string $primary): ?array
    {
        if ($primary === '') {
            return null;
        }
        // ECDSA is the acme.sh default
        foreach (['_ecc' => true, '' => false] as $suffix => $isEcc) {
            $dir = "$this->configHome/$primary$suffix";
            $conf = "$dir/$primary.conf";
            $certPath = "$dir/fullchain.cer";
            $keyPath = "$dir/$primary.key";
            if (is_file($conf) && is_file($certPath) && is_file($keyPath)
                && preg_match('/^Le_CertCreateTime=\'?\d+/m', (string)file_get_contents($conf)) === 1) {
                return ['confPath' => $conf, 'certPath' => $certPath, 'keyPath' => $keyPath, 'isEcc' => $isEcc];
            }
        }
        return null;
    }

    /**
     * Checks that acme.sh --renew will produce a certificate for exactly the given identifiers.
     *
     * Both the certificate and the acme.sh config have to match: acme.sh saves the requested
     * names before contacting the CA, so after a failed request they differ from the certificate.
     *
     * @param array $issued result of find()
     */
    public static function isRenewable(array $issued, array $identifiers): bool
    {
        $names = [];
        preg_match_all(
            '/^Le_(?:Domain|Alt)=\'?([^\'\r\n]*)/m',
            (string)file_get_contents($issued['confPath']),
            $matches
        );
        foreach ($matches[1] as $value) {
            // acme.sh writes "no" when there are no additional names
            if ($value !== 'no') {
                $names[] = $value;
            }
        }
        return self::normalizeSet($names) === self::normalizeSet($identifiers)
            && self::coversExactly((string)file_get_contents($issued['certPath']), $identifiers);
    }

    /**
     * Checks that the certificate covers exactly the given identifiers.
     */
    public static function coversExactly(string $certificate, array $identifiers): bool
    {
        $parsed = openssl_x509_parse($certificate);
        $san = is_array($parsed) ? ($parsed['extensions']['subjectAltName'] ?? '') : '';
        $actual = [];
        foreach (explode(',', $san) as $entry) {
            $parts = explode(':', trim($entry), 2);
            if (count($parts) === 2) {
                $actual[] = $parts[1];
            }
        }
        return self::normalizeSet($actual) === self::normalizeSet($identifiers);
    }

    public static function isUsablePair(string $certificate, string $privateKey): bool
    {
        $parsed = openssl_x509_parse($certificate);
        return is_array($parsed)
            && ($parsed['validTo_time_t'] ?? 0) > time()
            && openssl_x509_check_private_key($certificate, $privateKey);
    }

    /**
     * Decides whether an issued certificate still has to be installed.
     *
     * A certificate the module has already installed is never installed again, so one
     * uploaded manually by the administrator survives until the next renewal. Without
     * a recorded fingerprint the caller decides: earlier module versions issued
     * certificates for a list of domains but could not find and install them.
     */
    public function isPending(string $certificate, bool $installUnrecorded): bool
    {
        $installed = $this->readState()[self::STATE_FINGERPRINT] ?? '';
        if ($installed !== '') {
            return $installed !== openssl_x509_fingerprint($certificate, 'sha256');
        }
        return $installUnrecorded;
    }

    public function markInstalled(string $certificate): void
    {
        $this->writeState(self::STATE_FINGERPRINT, (string)openssl_x509_fingerprint($certificate, 'sha256'));
    }

    public function markIssueAttempt(): void
    {
        $this->writeState(self::STATE_LAST_ISSUE, time());
    }

    /**
     * Prevents the hourly cron from hitting Let's Encrypt rate limits after a failed request.
     */
    public function canRetryIssue(): bool
    {
        $elapsed = time() - (int)($this->readState()[self::STATE_LAST_ISSUE] ?? 0);
        // A negative value means the system clock was moved back
        return $elapsed < 0 || $elapsed >= self::ISSUE_RETRY_SECONDS;
    }

    private static function normalizeSet(array $identifiers): array
    {
        $result = array_map('strtolower', CertificateIdentifierPolicy::parseList(implode(',', $identifiers)));
        sort($result);
        return $result;
    }

    private function readState(): array
    {
        $file = "$this->configHome/" . self::STATE_FILE;
        $state = is_file($file) ? json_decode((string)file_get_contents($file), true) : null;
        return is_array($state) ? $state : [];
    }

    /**
     * @param string|int $value
     */
    private function writeState(string $key, $value): void
    {
        $state = $this->readState();
        $state[$key] = $value;
        file_put_contents("$this->configHome/" . self::STATE_FILE, json_encode($state), LOCK_EX);
    }
}
