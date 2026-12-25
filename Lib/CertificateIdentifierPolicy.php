<?php

namespace Modules\ModuleGetSsl\Lib;

/**
 * Single place that turns module settings into the list of certificate identifiers.
 *
 * Tolerant methods (parseList, resolveIdentifiers and everything built on them) never throw:
 * they run during cron generation and PBX start. Strict validation is done by getIdentifiers().
 */
final class CertificateIdentifierPolicy
{
    // https://letsencrypt.org/docs/profiles/
    private const MAX_IDENTIFIERS = 100;
    private const MAX_IDENTIFIERS_SHORTLIVED = 25;

    // acme.sh puts the primary domain into the certificate CN, limited by X.509 to 64 characters
    private const MAX_PRIMARY_DOMAIN_LENGTH = 64;

    // acme.sh subtracts one day from these values, so 5 renews after 4 days.
    private const RENEWAL_DAYS_SHORTLIVED = 5;
    private const RENEWAL_DAYS_DEFAULT = 30;

    // Ranges that filter_var() does not treat as private or reserved (depends on the PHP version)
    private const NON_PUBLIC_RANGES = [
        '100.64.0.0/10', '192.0.0.0/24', '192.0.2.0/24', '198.18.0.0/15', '198.51.100.0/24',
        '203.0.113.0/24', '224.0.0.0/4',
        '::ffff:0:0/96', '100::/64', '2001:db8::/32', '3fff::/20', 'fec0::/10', 'ff00::/8',
    ];

    public static function normalizeIpAddress(string $value): string
    {
        $value = trim($value);
        if (strlen($value) >= 2 && $value[0] === '[' && substr($value, -1) === ']') {
            return substr($value, 1, -1);
        }
        return $value;
    }

    public static function isIpAddress(string $value): bool
    {
        return filter_var(self::normalizeIpAddress($value), FILTER_VALIDATE_IP) !== false;
    }

    public static function isPublicIpAddress(string $value): bool
    {
        $value = self::normalizeIpAddress($value);
        $flags = FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE;
        if (filter_var($value, FILTER_VALIDATE_IP, $flags) === false) {
            return false;
        }

        foreach (self::NON_PUBLIC_RANGES as $reservedRange) {
            if (self::isInCidr($value, $reservedRange)) {
                return false;
            }
        }
        return true;
    }

    /**
     * Splits a user-entered list into unique normalized values, keeping their order.
     * Nothing is dropped except duplicates, so an invalid first value never
     * silently promotes the second one to primary.
     */
    public static function parseList(string $value): array
    {
        // The /u modifier also covers non-breaking spaces; it fails on malformed UTF-8.
        $parts = preg_split('/[\s,;]+/u', $value, -1, PREG_SPLIT_NO_EMPTY);
        if ($parts === false) {
            $parts = preg_split('/[\s,;]+/', $value, -1, PREG_SPLIT_NO_EMPTY);
        }

        $result = [];
        foreach ($parts as $part) {
            if (self::isIpAddress($part)) {
                // Let's Encrypt and acme.sh compare IPv6 addresses in the canonical form
                $part = inet_ntop(inet_pton(self::normalizeIpAddress($part)));
            }
            // Domain case is preserved: acme.sh uses the name as a directory name
            $key = strtolower($part);
            if (!isset($result[$key])) {
                $result[$key] = $part;
            }
        }
        return array_values($result);
    }

    public static function formatList(string $value): string
    {
        return implode(', ', self::parseList($value));
    }

    /**
     * Returns all configured identifiers without validating them. Never throws.
     */
    public static function resolveIdentifiers(array $settings): array
    {
        $primary = self::parseList((string)($settings['domainName'] ?? ''));
        if (!self::usesAdditionalIps($settings, $primary)) {
            return $primary;
        }
        return self::parseList(implode(',', $primary) . ',' . ($settings['publicIpAddress'] ?? ''));
    }

    /**
     * Returns the identifier acme.sh names the certificate directory after,
     * or an empty string when nothing is configured. Never throws.
     */
    public static function getPrimaryIdentifier(array $settings): string
    {
        return self::resolveIdentifiers($settings)[0] ?? '';
    }

    /**
     * Returns validated identifiers.
     *
     * @throws CertificateIdentifierException when the settings cannot produce a certificate
     */
    public static function getIdentifiers(array $settings): array
    {
        $primary = self::parseList((string)($settings['domainName'] ?? ''));
        if ($primary === []) {
            throw new CertificateIdentifierException(CertificateIdentifierException::EMPTY);
        }

        $ips = array_values(array_filter($primary, [self::class, 'isIpAddress']));
        if ($ips !== [] && count($ips) !== count($primary)) {
            throw new CertificateIdentifierException(CertificateIdentifierException::MIXED, $ips[0]);
        }
        $domains = $ips === [] ? $primary : [];

        if (self::usesAdditionalIps($settings, $primary)) {
            $ips = self::parseList((string)($settings['publicIpAddress'] ?? ''));
            if ($ips === []) {
                throw new CertificateIdentifierException(CertificateIdentifierException::IP_EMPTY);
            }
        }

        foreach ($ips as $ip) {
            if (!self::isPublicIpAddress($ip)) {
                throw new CertificateIdentifierException(CertificateIdentifierException::IP_INVALID, $ip);
            }
        }
        $isDns01 = ($settings['challengeType'] ?? 'http') === 'dns' && $ips === [];
        self::validateDomains($domains, $isDns01);

        $identifiers = array_merge($domains, $ips);
        $limit = $ips === [] ? self::MAX_IDENTIFIERS : self::MAX_IDENTIFIERS_SHORTLIVED;
        if (count($identifiers) > $limit) {
            throw new CertificateIdentifierException(CertificateIdentifierException::TOO_MANY, (string)$limit);
        }
        return $identifiers;
    }

    public static function isValidDomain(string $value): bool
    {
        $domain = strpos($value, '*.') === 0 ? substr($value, 2) : $value;
        if (filter_var($domain, FILTER_VALIDATE_DOMAIN, FILTER_FLAG_HOSTNAME) === false) {
            return false;
        }
        $labels = explode('.', $domain);
        $lastLabel = end($labels);
        return count($labels) > 1 && $lastLabel !== '' && !ctype_digit($lastLabel);
    }

    private static function validateDomains(array $domains, bool $isDns01): void
    {
        foreach ($domains as $domain) {
            if (!self::isValidDomain($domain)) {
                throw new CertificateIdentifierException(CertificateIdentifierException::DOMAIN_INVALID, $domain);
            }
            if (!$isDns01 && $domain[0] === '*') {
                throw new CertificateIdentifierException(CertificateIdentifierException::WILDCARD_HTTP, $domain);
            }
        }
        if ($domains !== [] && strlen($domains[0]) > self::MAX_PRIMARY_DOMAIN_LENGTH) {
            throw new CertificateIdentifierException(CertificateIdentifierException::PRIMARY_TOO_LONG, $domains[0]);
        }

        // Let's Encrypt rejects names already covered by a wildcard of the same order
        $names = array_map('strtolower', $domains);
        foreach ($names as $index => $name) {
            $wildcard = '*' . strstr($name, '.');
            if ($name !== $wildcard && in_array($wildcard, $names, true)) {
                throw new CertificateIdentifierException(
                    CertificateIdentifierException::WILDCARD_OVERLAP,
                    $domains[$index]
                );
            }
        }
    }

    /**
     * The additional IP field only matters when it is enabled and the main field has no IP addresses.
     */
    private static function usesAdditionalIps(array $settings, array $primary): bool
    {
        return (int)($settings['includeIpAddress'] ?? 0) === 1
            && $primary !== []
            && array_filter($primary, [self::class, 'isIpAddress']) === [];
    }

    public static function containsIpAddress(array $settings): bool
    {
        foreach (self::resolveIdentifiers($settings) as $identifier) {
            if (self::isIpAddress($identifier)) {
                return true;
            }
        }
        return false;
    }

    public static function requiresHttp01(array $settings): bool
    {
        return self::containsIpAddress($settings);
    }

    public static function requiresAutoUpdate(array $settings): bool
    {
        return self::containsIpAddress($settings);
    }

    public static function getCronSchedule(array $settings): string
    {
        return self::containsIpAddress($settings) ? '17 * * * *' : '0 1 1,15 * *';
    }

    public static function buildAcmeIdentifierArguments(array $settings): string
    {
        $arguments = '';
        foreach (self::getIdentifiers($settings) as $identifier) {
            $arguments .= ' -d ' . escapeshellarg($identifier);
        }
        if (self::containsIpAddress($settings)) {
            // acme.sh otherwise retains its default ~60-day renewal window,
            // which is longer than Let's Encrypt short-lived certificates.
            $arguments .= ' --cert-profile shortlived --days ' . self::RENEWAL_DAYS_SHORTLIVED;
        }
        return $arguments;
    }

    /**
     * Renewal interval passed to every acme.sh --renew. It must be explicit: after a failed
     * attempt to add or remove an IP the saved profile and interval may not match each other.
     */
    public static function getRenewalDays(array $settings): int
    {
        return self::containsIpAddress($settings) ? self::RENEWAL_DAYS_SHORTLIVED : self::RENEWAL_DAYS_DEFAULT;
    }

    /**
     * How long to wait for a certificate request, in seconds.
     */
    public static function getRequestTimeout(array $settings, bool $isDns01): int
    {
        if ($isDns01) {
            return 300;
        }
        // Waiting occupies one of the few API workers, so it is limited
        return min(600, 120 + 15 * max(0, count(self::resolveIdentifiers($settings)) - 1));
    }

    public static function selectSuggestedPublicIp(string $configuredExternalIp, array $resolvedIps): string
    {
        $configuredExternalIp = self::normalizeIpWithOptionalPort($configuredExternalIp);
        if (self::isPublicIpAddress($configuredExternalIp)) {
            return $configuredExternalIp;
        }
        foreach ($resolvedIps as $resolvedIp) {
            $resolvedIp = self::normalizeIpAddress((string)$resolvedIp);
            if (self::isPublicIpAddress($resolvedIp)) {
                return $resolvedIp;
            }
        }
        return '';
    }

    private static function normalizeIpWithOptionalPort(string $value): string
    {
        $value = trim($value);
        if (preg_match('/^\[([^]]+)](?::\d+)?$/', $value, $matches) === 1) {
            return $matches[1];
        }
        if (substr_count($value, ':') === 1 && preg_match('/^(.+):(\d+)$/', $value, $matches) === 1) {
            return $matches[1];
        }
        return self::normalizeIpAddress($value);
    }

    private static function isInCidr(string $ipAddress, string $cidr): bool
    {
        [$network, $prefixLength] = explode('/', $cidr, 2);
        $ipBytes = inet_pton($ipAddress);
        $networkBytes = inet_pton($network);
        if ($ipBytes === false || $networkBytes === false || strlen($ipBytes) !== strlen($networkBytes)) {
            return false;
        }

        $remainingBits = (int)$prefixLength;
        for ($index = 0, $length = strlen($ipBytes); $index < $length && $remainingBits > 0; $index++) {
            $bits = min(8, $remainingBits);
            $mask = (0xff << (8 - $bits)) & 0xff;
            if ((ord($ipBytes[$index]) & $mask) !== (ord($networkBytes[$index]) & $mask)) {
                return false;
            }
            $remainingBits -= $bits;
        }
        return true;
    }
}
