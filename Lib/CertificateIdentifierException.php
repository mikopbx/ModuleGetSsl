<?php

namespace Modules\ModuleGetSsl\Lib;

use InvalidArgumentException;

/**
 * Describes why the configured certificate identifiers cannot be used
 * and which value caused the problem.
 */
final class CertificateIdentifierException extends InvalidArgumentException
{
    public const EMPTY = 1;
    public const DOMAIN_INVALID = 2;
    public const IP_INVALID = 3;
    public const IP_EMPTY = 4;
    public const MIXED = 5;
    public const PRIMARY_TOO_LONG = 6;
    public const WILDCARD_HTTP = 7;
    public const WILDCARD_OVERLAP = 8;
    public const TOO_MANY = 9;

    private const MESSAGE_KEYS = [
        self::EMPTY => 'module_getssl_DomainNameEmpty',
        self::DOMAIN_INVALID => 'module_getssl_DomainNameInvalid',
        self::IP_INVALID => 'module_getssl_PublicIpAddressInvalid',
        self::IP_EMPTY => 'module_getssl_PublicIpAddressInvalid',
        self::MIXED => 'module_getssl_MixedIdentifiers',
        self::PRIMARY_TOO_LONG => 'module_getssl_PrimaryDomainTooLong',
        self::WILDCARD_HTTP => 'module_getssl_WildcardRequiresDns',
        self::WILDCARD_OVERLAP => 'module_getssl_WildcardOverlap',
        self::TOO_MANY => 'module_getssl_TooManyIdentifiers',
    ];

    private string $value;

    public function __construct(int $code, string $value = '')
    {
        $this->value = $value;
        parent::__construct("Invalid certificate identifiers (error $code): '$value'", $code);
    }

    /**
     * The identifier (or limit) that caused the error; empty when there is none.
     */
    public function getValue(): string
    {
        return $this->value;
    }

    public function getMessageKey(): string
    {
        return self::MESSAGE_KEYS[$this->getCode()];
    }
}
