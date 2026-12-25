<?php
return [
    /**
 * Copyright (C) MIKO LLC - All Rights Reserved
 * Unauthorized copying of this file, via any medium is strictly prohibited
 * Proprietary and confidential
 * Written by Nikolay Beketov, 6 2018
 *
 */
    'repModuleGetSsl' => 'Auto SSL - %repesent%',
    'mo_ModuleModuleGetSsl' => 'Auto SSL',
    'BreadcrumbModuleGetSsl' => 'Auto SSL',
    'SubHeaderModuleGetSsl' => 'Automatic SSL certificate issuance and renewal',
    'module_getssl_DomainNameLabel' => 'Domain name or public IP address (without http and https)',
    'module_getssl_autoUpdateLabel' => 'Renew certificate automatically',
    'module_getssl_getUpdateSSLButton' => 'Get/Renew SSL Certificate',
    'module_getssl_DomainNameEmpty' => 'Enter the domain value to generate the certificate',
    'module_getssl_IpAddressCertificateWarning' => 'Let’s Encrypt certificates for IP addresses are valid for about 6 days. The module will renew this certificate more frequently.',
    'module_getssl_IncludeIpAddressLabel' => 'Add public IP address to the certificate',
    'module_getssl_PublicIpAddressLabel' => 'Public IP address',
    'module_getssl_PublicIpAddressInvalid' => 'Enter a valid public IPv4 or IPv6 address',
    'module_getssl_DomainAndIpCertificateWarning' => 'The certificate will cover the domain and the specified IP address. It will be valid for about 6 days, so automatic renewal will run more frequently.',
    'module_getssl_getUpdateLogHeader' => 'Lets Encrypt Certificate Request Result',
    'module_getssl_ConfigStartsGenerating' => 'Generating configuration files...',
    'module_getssl_ConfigGenerated' => 'Configuration files created...',
    'module_getssl_GetSSLProcessing' => 'Requesting data from Lets Encrypt...',
    'module_getssl_GetSSLProcessingTimeout' => 'Error, Lets Encrypt service did not return a response within 2 minutes',
    'module_getssl_ViewFullLogLink' => 'View full log in system diagnostic',
    'module_getssl_ChallengeTypeLabel' => 'Verification method',
    'module_getssl_HttpChallengeInfo' => 'HTTP-01: the server must be accessible from the internet on port 80. The port will be opened temporarily during verification.',
    'module_getssl_DnsProviderLabel' => 'DNS provider',
    'module_getssl_DnsProviderEmpty' => 'Select a DNS provider for DNS-01 verification',
    'module_getssl_DnsCredentialsEmpty' => 'Fill in all required DNS provider credentials',
    'module_getssl_DnsChallengeInfo' => 'DNS-01: the certificate is issued via your DNS provider API. Port 80 is not required. Supports wildcard certificates (*.domain.com).',
    'module_getssl_DomainNameListHint' => 'You can enter several domains separated by commas, for example: voip.domain.com, voip.corp.domain.com. The first one is the primary.',
    'module_getssl_DomainNameInvalid' => 'Invalid domain name (use only the name; enter international domains in the xn-- form)',
    'module_getssl_PublicIpAddressListHint' => 'You can enter several IPv4 and IPv6 addresses separated by commas. Every address must lead to this PBX on port 80.',
    'module_getssl_MixedIdentifiers' => 'Enter either domains or IP addresses in this field. To combine them, enter the domains here and add the IP addresses in the separate field',
    'module_getssl_PrimaryDomainTooLong' => 'The first domain is longer than 64 characters. Put a shorter domain first',
    'module_getssl_WildcardRequiresDns' => 'A wildcard domain requires DNS-01 verification and cannot be combined with IP addresses',
    'module_getssl_WildcardOverlap' => 'This domain is already covered by the wildcard domain, remove one of them',
    'module_getssl_TooManyIdentifiers' => 'Too many domains and IP addresses in one certificate, the maximum is',
    'module_getssl_MultipleDomainsHttpWarning' => 'With HTTP-01 every domain must point to this PBX from the internet, otherwise no certificate will be issued. If some of the names are used only in the local network, choose DNS-01.',
    'module_getssl_RequestContinuesInBackground' => 'DNS verification is taking longer than usual. The request continues in the background, and the certificate will be installed automatically. See the log for the result.',
    'module_getssl_Port80OpenFailed' => 'Could not open port 80 for verification. See the module log for details.',
];
