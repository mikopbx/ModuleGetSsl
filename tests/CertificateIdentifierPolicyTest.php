<?php

use Modules\ModuleGetSsl\Lib\CertificateIdentifierException as IdentifierError;
use Modules\ModuleGetSsl\Lib\CertificateIdentifierPolicy;

require_once __DIR__ . '/../Lib/CertificateIdentifierException.php';
require_once __DIR__ . '/../Lib/CertificateIdentifierPolicy.php';

function assertSameValue($expected, $actual, string $message): void
{
    if ($expected !== $actual) {
        fwrite(STDERR, "$message\nExpected: " . var_export($expected, true)
            . "\nActual: " . var_export($actual, true) . "\n");
        exit(1);
    }
}

$domainOnly = ['domainName' => 'pbx.example.com', 'includeIpAddress' => 0, 'publicIpAddress' => ''];
assertSameValue(['pbx.example.com'], CertificateIdentifierPolicy::getIdentifiers($domainOnly), 'Domain-only identifiers');
assertSameValue(false, CertificateIdentifierPolicy::containsIpAddress($domainOnly), 'Domain-only has no IP');
assertSameValue('0 1 1,15 * *', CertificateIdentifierPolicy::getCronSchedule($domainOnly), 'Domain cron');

$ipOnly = ['domainName' => '8.8.8.8', 'includeIpAddress' => 0, 'publicIpAddress' => ''];
assertSameValue(['8.8.8.8'], CertificateIdentifierPolicy::getIdentifiers($ipOnly), 'IP-only identifiers');
assertSameValue(true, CertificateIdentifierPolicy::requiresHttp01($ipOnly), 'IP-only requires HTTP');
assertSameValue(true, CertificateIdentifierPolicy::requiresAutoUpdate($ipOnly), 'IP-only requires auto-update');
assertSameValue('17 * * * *', CertificateIdentifierPolicy::getCronSchedule($ipOnly), 'IP cron');

$mixedV4 = ['domainName' => 'pbx.example.com', 'includeIpAddress' => 1, 'publicIpAddress' => '8.8.4.4'];
assertSameValue(['pbx.example.com', '8.8.4.4'], CertificateIdentifierPolicy::getIdentifiers($mixedV4), 'Mixed IPv4 identifiers');
assertSameValue(true, CertificateIdentifierPolicy::containsIpAddress($mixedV4), 'Mixed order has IP');
assertSameValue(true, CertificateIdentifierPolicy::requiresAutoUpdate($mixedV4), 'Mixed order requires auto-update');

$mixedV6 = ['domainName' => 'pbx.example.com', 'includeIpAddress' => 1, 'publicIpAddress' => '2606:4700:4700::1111'];
assertSameValue(['pbx.example.com', '2606:4700:4700::1111'], CertificateIdentifierPolicy::getIdentifiers($mixedV6), 'Mixed IPv6 identifiers');

$disabled = ['domainName' => 'pbx.example.com', 'includeIpAddress' => 0, 'publicIpAddress' => '8.8.4.4'];
assertSameValue(['pbx.example.com'], CertificateIdentifierPolicy::getIdentifiers($disabled), 'Disabled additional IP is ignored');

foreach (['192.168.1.10', '127.0.0.1', '999.1.1.1', 'pbx.example.com', '2001:db8::1'] as $invalidPublicIp) {
    assertSameValue(false, CertificateIdentifierPolicy::isPublicIpAddress($invalidPublicIp), "Reject $invalidPublicIp");
}

foreach (['8.8.8.8', '2606:4700:4700::1111'] as $publicIp) {
    assertSameValue(true, CertificateIdentifierPolicy::isPublicIpAddress($publicIp), "Accept $publicIp");
}

$thrown = false;
try {
    CertificateIdentifierPolicy::getIdentifiers([
        'domainName' => 'pbx.example.com',
        'includeIpAddress' => 1,
        'publicIpAddress' => '192.168.1.10',
    ]);
} catch (InvalidArgumentException $e) {
    $thrown = true;
}
assertSameValue(true, $thrown, 'Enabled invalid public IP must throw');

$thrown = false;
try {
    CertificateIdentifierPolicy::getIdentifiers([
        'domainName' => '192.168.1.10',
        'includeIpAddress' => 0,
        'publicIpAddress' => '',
    ]);
} catch (InvalidArgumentException $e) {
    $thrown = true;
}
assertSameValue(true, $thrown, 'Primary IP address must be public');

assertSameValue(
    '178.154.243.193',
    CertificateIdentifierPolicy::selectSuggestedPublicIp('178.154.243.193', ['158.160.170.198']),
    'Configured external IP has priority'
);
assertSameValue(
    '178.154.243.193',
    CertificateIdentifierPolicy::selectSuggestedPublicIp('178.154.243.193:5060', ['158.160.170.198']),
    'Configured external IPv4 port is removed'
);
assertSameValue(
    '158.160.170.198',
    CertificateIdentifierPolicy::selectSuggestedPublicIp('10.0.0.24', ['192.168.1.10', '158.160.170.198']),
    'Domain resolution is the fallback'
);
assertSameValue(
    '',
    CertificateIdentifierPolicy::selectSuggestedPublicIp('', ['192.168.1.10']),
    'No public candidate produces no suggestion'
);

$ipFixtures = json_decode(file_get_contents(__DIR__ . '/fixtures/ip-addresses.json'), true);
foreach ($ipFixtures['public'] as $ip) {
    assertSameValue(true, CertificateIdentifierPolicy::isPublicIpAddress($ip), "Shared fixture: accept $ip");
}
foreach ($ipFixtures['nonPublic'] as $ip) {
    assertSameValue(false, CertificateIdentifierPolicy::isPublicIpAddress($ip), "Shared fixture: reject $ip");
}

// Parsing
$parseCases = [
    ['', []],
    [' , ; ', []],
    ['a.com,b.com', ['a.com', 'b.com']],
    ['a.com, b.com', ['a.com', 'b.com']],
    ["a.com;b.com\r\nc.com\td.com", ['a.com', 'b.com', 'c.com', 'd.com']],
    ["a.com,\u{a0}b.com", ['a.com', 'b.com']],
    ["a.com,\xff", ['a.com', "\xff"]],
    ['PBX.a.com,b.com,pbx.A.com', ['PBX.a.com', 'b.com']],
    ['[2606:4700:4700::1111], 2606:4700:4700:0:0:0:0:1111', ['2606:4700:4700::1111']],
];
foreach ($parseCases as [$input, $expected]) {
    assertSameValue($expected, CertificateIdentifierPolicy::parseList($input), 'Parse ' . json_encode($input));
}
assertSameValue('a.com, b.com', CertificateIdentifierPolicy::formatList('a.com;b.com,,a.com'), 'Stored list format');

// The tolerant mode keeps invalid values and never throws
$tolerantCases = [
    [['domainName' => ''], [], ''],
    [[], [], ''],
    [['domainName' => 'https://x, b.com'], ['https://x', 'b.com'], 'https://x'],
    [['domainName' => 'a.com,192.168.1.1'], ['a.com', '192.168.1.1'], 'a.com'],
    [['domainName' => '8.8.8.8', 'includeIpAddress' => 1, 'publicIpAddress' => '8.8.4.4'], ['8.8.8.8'], '8.8.8.8'],
    [['domainName' => 'a.com', 'includeIpAddress' => 1, 'publicIpAddress' => '8.8.4.4 1.1.1.1'], ['a.com', '8.8.4.4', '1.1.1.1'], 'a.com'],
];
foreach ($tolerantCases as [$settings, $expected, $primary]) {
    $label = json_encode($settings);
    assertSameValue($expected, CertificateIdentifierPolicy::resolveIdentifiers($settings), "Resolve $label");
    assertSameValue($primary, CertificateIdentifierPolicy::getPrimaryIdentifier($settings), "Primary of $label");
    CertificateIdentifierPolicy::getCronSchedule($settings);
}

// Valid lists
$numbered = static function (int $count): string {
    return implode(',', array_map(static function (int $i): string {
        return "h$i.example.com";
    }, range(1, $count)));
};
$issue18 = ['domainName' => 'voip.domain.com, voip.corp.domain.com', 'challengeType' => 'dns'];
assertSameValue(['voip.domain.com', 'voip.corp.domain.com'], CertificateIdentifierPolicy::getIdentifiers($issue18), 'Issue 18');
assertSameValue('voip.domain.com', CertificateIdentifierPolicy::getPrimaryIdentifier($issue18), 'Issue 18 primary');
assertSameValue('0 1 1,15 * *', CertificateIdentifierPolicy::getCronSchedule($issue18), 'Issue 18 cron');
assertSameValue(30, CertificateIdentifierPolicy::getRenewalDays($issue18), 'Issue 18 renewal interval');

$manyIps = ['domainName' => 'a.com,b.com', 'includeIpAddress' => 1, 'publicIpAddress' => '8.8.8.8, 2606:4700:4700::1111'];
assertSameValue(
    ['a.com', 'b.com', '8.8.8.8', '2606:4700:4700::1111'],
    CertificateIdentifierPolicy::getIdentifiers($manyIps),
    'Several domains and several IPs'
);
assertSameValue(5, CertificateIdentifierPolicy::getRenewalDays($manyIps), 'IP renewal interval');
assertSameValue(165, CertificateIdentifierPolicy::getRequestTimeout($manyIps, false), 'HTTP timeout grows with the list');
foreach ([
    ['domainName' => '8.8.8.8, 8.8.4.4'],
    ['domainName' => 'xn--e1afmkfd.xn--p1ai'],
    ['domainName' => '*.a.com, a.com, x.y.a.com', 'challengeType' => 'dns'],
    ['domainName' => 'a.com', 'includeIpAddress' => 0, 'publicIpAddress' => 'garbage'],
    ['domainName' => $numbered(100)],
    ['domainName' => $numbered(24), 'includeIpAddress' => 1, 'publicIpAddress' => '8.8.8.8'],
] as $settings) {
    CertificateIdentifierPolicy::getIdentifiers($settings);
}

// Errors: settings, code, offending value
$longDomain = str_repeat('a', 61) . '.com';
$errorCases = [
    [['domainName' => ' , '], IdentifierError::EMPTY, ''],
    [['domainName' => 'a.com,https://b.com'], IdentifierError::DOMAIN_INVALID, 'https://b.com'],
    [['domainName' => 'a_b.com'], IdentifierError::DOMAIN_INVALID, 'a_b.com'],
    [['domainName' => 'localhost'], IdentifierError::DOMAIN_INVALID, 'localhost'],
    [['domainName' => 'a.com.'], IdentifierError::DOMAIN_INVALID, 'a.com.'],
    [['domainName' => '999.1.1.1'], IdentifierError::DOMAIN_INVALID, '999.1.1.1'],
    [['domainName' => 'пример.рф'], IdentifierError::DOMAIN_INVALID, 'пример.рф'],
    [['domainName' => '8.8.8.8,192.168.1.1'], IdentifierError::IP_INVALID, '192.168.1.1'],
    [['domainName' => 'a.com', 'includeIpAddress' => 1, 'publicIpAddress' => '8.8.8.8,10.0.0.1'], IdentifierError::IP_INVALID, '10.0.0.1'],
    [['domainName' => 'a.com', 'includeIpAddress' => 1, 'publicIpAddress' => ''], IdentifierError::IP_EMPTY, ''],
    [['domainName' => 'a.com,8.8.8.8'], IdentifierError::MIXED, '8.8.8.8'],
    [['domainName' => $longDomain], IdentifierError::PRIMARY_TOO_LONG, $longDomain],
    [['domainName' => '*.a.com'], IdentifierError::WILDCARD_HTTP, '*.a.com'],
    [['domainName' => '*.a.com', 'challengeType' => 'dns', 'includeIpAddress' => 1, 'publicIpAddress' => '8.8.8.8'], IdentifierError::WILDCARD_HTTP, '*.a.com'],
    [['domainName' => 'b.A.com,*.a.com', 'challengeType' => 'dns'], IdentifierError::WILDCARD_OVERLAP, 'b.A.com'],
    [['domainName' => $numbered(101)], IdentifierError::TOO_MANY, '100'],
    [['domainName' => $numbered(25), 'includeIpAddress' => 1, 'publicIpAddress' => '8.8.8.8'], IdentifierError::TOO_MANY, '25'],
];
$english = require __DIR__ . '/../Messages/en.php';
$russian = require __DIR__ . '/../Messages/ru.php';
foreach ($errorCases as [$settings, $code, $value]) {
    $label = substr(json_encode($settings, JSON_UNESCAPED_UNICODE), 0, 120);
    try {
        CertificateIdentifierPolicy::getIdentifiers($settings);
        assertSameValue($code, null, "Must be rejected: $label");
    } catch (IdentifierError $e) {
        assertSameValue([$code, $value], [$e->getCode(), $e->getValue()], "Error of $label");
        assertSameValue(true, isset($english[$e->getMessageKey()], $russian[$e->getMessageKey()]), 'Translated error');
    }
}

echo "CertificateIdentifierPolicyTest: PASS\n";
