<?php

/*
 * MikoPBX - free phone system for small business
 * Copyright © 2017-2024 Alexey Portnov and Nikolay Beketov
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation; either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License along with this program.
 * If not, see <https://www.gnu.org/licenses/>.
 */


namespace Modules\ModuleGetSsl\Lib;

use MikoPBX\Common\Models\LanInterfaces;
use MikoPBX\Common\Models\PbxSettings;
use MikoPBX\Common\Providers\PBXCoreRESTClientProvider;
use MikoPBX\Core\System\Directories;
use MikoPBX\Core\System\Processes;
use MikoPBX\Core\System\Util;
use MikoPBX\Modules\PbxExtensionUtils;
use MikoPBX\PBXCoreREST\Lib\PBXApiResult;
use Modules\ModuleGetSsl\Models\ModuleGetSsl;
use Phalcon\Di\Injectable;

/**
 * Main class for managing SSL certificates via the GetSSL module.
 *
 * Supports both acme.sh (primary) and legacy getssl ACME clients.
 * Supports HTTP-01 and DNS-01 challenge types.
 *
 * @property \MikoPBX\Common\Providers\TranslationProvider translation
 */
class GetSslMain extends Injectable
{
    public const ACME_SH_BIN = '/usr/bin/acme.sh';
    public const GET_SSL_BIN = '/usr/bin/getssl';
    public const NS_LOOKUP_BIN = '/usr/bin/nslookup';
    private const ACME_HUNG_SECONDS = 3600;
    // USER_HZ, the unit of process times in /proc, is 100 on all supported platforms
    private const CLOCK_TICKS = 100;
    private const STAGE_1_GENERATE_CONFIG = 'STAGE_1_GENERATE_CONFIG';
    private const STAGE_2_REQUEST_CERT = 'STAGE_2_REQUEST_CERT';
    private const STAGE_3_PARSE_RESPONSE = 'STAGE_3_PARSE_RESPONSE';
    private const STAGE_4_FINAL_RESULT = 'STAGE_4_FINAL_RESULT';

    /**
     * @var array Directories used by the module
     */
    public array $dirs;
    /**
     * @var array Module settings
     */
    public array $module_settings = [];
    protected string $asyncChannelId;
    /**
     * @var string Unique identifier for the module
     */
    private string $moduleUniqueID = 'ModuleGetSsl';
    /**
     * @var string Log file path for the module
     */
    private string $logFile;
    private CertificateStore $certificateStore;

    /**
     * Initializes module directories, checks module status and loads settings.
     */
    public function __construct(string $asyncChannelId = '')
    {
        // Initialize directories used by the module
        $this->dirs = $this->getModuleDirs();
        $this->certificateStore = new CertificateStore($this->dirs['acmeConfigHome']);

        // Initialize Pub/sub nchan channel id to send a response to frontend
        $this->asyncChannelId = $asyncChannelId;

        // Load module settings if the module is enabled
        if (PbxExtensionUtils::isEnabled($this->moduleUniqueID)) {
            // Retrieve the module settings from the database
            $module_settings = ModuleGetSsl::findFirst();
            if ($module_settings !== null) {
                $this->module_settings = $module_settings->toArray();
            }else{
                $this->module_settings = (new ModuleGetSsl())->toArray();
            }
            if(empty($this->module_settings['domainName'])){
                $res = LanInterfaces::findFirst("internet = '1'")->toArray();
                $this->module_settings['domainName'] = $res['exthostname'] ?? '';
            }
        }

        // Set the log file path
        $this->logFile = $this->dirs['logDir'] . '/last-result.log';
    }

    /**
     * Prepare and return directories required by the module.
     *
     * @return array Associative array containing paths of directories used by the module.
     */
    private function getModuleDirs(): array
    {
        // moduleDir
        $moduleDir = PbxExtensionUtils::getModuleDir($this->moduleUniqueID);

        // binDir
        $binDir = $moduleDir . '/bin';
        Util::mwMkdir($binDir);

        // logDir
        $logDir = Directories::getDir(Directories::CORE_LOGS_DIR);
        $logDir = "{$logDir}/{$this->moduleUniqueID}";
        Util::mwMkdir($logDir);

        // pid
        $pidDir = "/var/run/custom_modules/{$this->moduleUniqueID}";
        Util::mwMkdir($pidDir);

        // Legacy getssl confDir
        $confDir = $moduleDir . '/db/getssl';
        Util::mwMkdir($confDir);

        // wellKnown dir
        $wellKnownDir = $confDir . '/.well-known';
        Util::mwMkdir($wellKnownDir);

        // Challenge dir
        $challengeDir = $wellKnownDir . '/acme-challenge';
        Util::mwMkdir($challengeDir);

        // acme.sh home (where the script lives)
        $acmeHome = $moduleDir . '/bin/acme';
        Util::mwMkdir($acmeHome);

        // acme.sh config home (where certs/accounts are stored)
        $acmeConfigHome = $moduleDir . '/db/acme';
        Util::mwMkdir($acmeConfigHome);

        return [
            'logDir' => $logDir,
            'getSslPath' => $moduleDir.'/bin/getssl',
            'binDir' => $binDir,
            'moduleDir' => $moduleDir,
            'confDir' => $confDir,
            'wellKnownDir' => $wellKnownDir,
            'challengeDir' => $challengeDir,
            'acmeHome' => $acmeHome,
            'acmeConfigHome' => $acmeConfigHome,
        ];
    }

    /**
     * Checks if current challenge type is DNS-01.
     */
    public function isDns01(): bool
    {
        return ($this->module_settings['challengeType'] ?? 'http') === 'dns'
            && !CertificateIdentifierPolicy::requiresHttp01($this->module_settings);
    }

    /**
     * Decodes DNS credentials from base64 JSON and builds an env command prefix.
     *
     * Uses `env VAR=val` instead of `export VAR=val;` to avoid semicolons
     * that break shell command parsing when passed through mwExecBg/timestampWrapper.
     *
     * @return string env command prefix, e.g. "/usr/bin/env CF_Token='xxx' CF_Account_ID='yyy' "
     */
    public function buildDnsCredentialEnvString(): string
    {
        $encoded = $this->module_settings['dnsCredentials'] ?? '';
        if (empty($encoded)) {
            return '';
        }
        $json = base64_decode($encoded, true);
        if ($json === false) {
            return '';
        }
        $credentials = json_decode($json, true);
        if (!is_array($credentials)) {
            return '';
        }
        $envPath = Util::which('env');
        $parts = [$envPath];
        foreach ($credentials as $varName => $value) {
            // Sanitize: only allow alphanumeric and underscore in var names
            $safeVar = preg_replace('/[^A-Za-z0-9_]/', '', $varName);
            $parts[] = $safeVar . '=' . escapeshellarg($value);
        }
        return implode(' ', $parts) . ' ';
    }

    /**
     * Requests a new certificate: validates settings, opens port 80 when needed and runs acme.sh.
     *
     * The certificate is installed by reloadCmd.php, which acme.sh calls after a successful issue.
     *
     * @param bool $asynchronously run acme.sh in background and report progress to the browser
     */
    public function requestCertificate(bool $asynchronously = true): PBXApiResult
    {
        $error = $this->getSettingsError();
        if ($error !== null) {
            return $error;
        }
        return $this->withHttpChallengePort(function () use ($asynchronously): PBXApiResult {
            $this->prepareAcmeEnvironment();
            $result = $this->startGetCertSsl($asynchronously);
            if ($asynchronously && $this->asyncChannelId !== '') {
                $result = $this->checkResultAsync();
            }
            return $result;
        });
    }

    /**
     * Scheduled renewal. Reissues the certificate when it is missing or does not match the settings.
     */
    public function renewCertificate(): void
    {
        if ($this->getAcmeProcessPid() !== '') {
            if ($this->getAcmeProcessAge() < self::ACME_HUNG_SECONDS) {
                // Do not interfere with a request that is already running or clear its log
                Util::sysLogMsg(__CLASS__, 'Certificate renewal skipped: acme.sh is already running');
                return;
            }
            Util::sysLogMsg(__CLASS__, 'Terminating a hung acme.sh process');
            $this->killAcmeProcess();
        }
        if ($this->getSettingsError() !== null) {
            return;
        }

        $issued = $this->certificateStore->find($this->getPrimaryIdentifier());
        $identifiers = CertificateIdentifierPolicy::getIdentifiers($this->module_settings);
        // acme.sh --renew takes the names from its own config, which may be
        // outdated if the previous request with changed settings has failed.
        if ($issued !== null
            && CertificateStore::coversExactly((string)file_get_contents($issued['certPath']), $identifiers)) {
            $this->withHttpChallengePort(function () use ($issued): PBXApiResult {
                $this->prepareAcmeEnvironment();
                return $this->runAcmeRenew($issued['isEcc']);
            });
        } elseif ($this->certificateStore->canRetryIssue()) {
            $this->requestCertificate(false);
        }
        $this->installPendingCertificate();
    }

    /**
     * Runs acme.sh --renew, which itself skips certificates that are not due yet.
     *
     * --cron is not used: it ignores directories without a dot in the name,
     * i.e. certificates with a primary IPv6 address.
     */
    private function runAcmeRenew(bool $isEcc): PBXApiResult
    {
        $cmd = self::ACME_SH_BIN
            . ' --renew'
            . ' -d ' . escapeshellarg($this->getPrimaryIdentifier())
            . ($isEcc ? ' --ecc' : '')
            . ' --days ' . CertificateIdentifierPolicy::getRenewalDays($this->module_settings)
            . ' --home ' . escapeshellarg($this->dirs['acmeHome'])
            . ' --config-home ' . escapeshellarg($this->dirs['acmeConfigHome']);
        if ($this->isDns01()) {
            $cmd = $this->buildDnsCredentialEnvString() . $cmd;
        }
        $shPath = Util::which('sh');
        $tsWrapper = $this->dirs['binDir'] . '/timestampWrapper.sh';
        // The exit code is lost in the wrapper, so it says nothing about the renewal itself
        Processes::mwExec("$shPath $tsWrapper $cmd");

        $result = new PBXApiResult();
        $result->success = true;
        return $result;
    }

    /**
     * Runs the callback with port 80 opened when HTTP-01 is used.
     */
    private function withHttpChallengePort(callable $callback): PBXApiResult
    {
        if ($this->isDns01()) {
            return $callback();
        }
        $portManager = new AcmeHttpPort();
        $opened = $portManager->openPort(
            CertificateIdentifierPolicy::getIdentifiers($this->module_settings),
            $this->getRequestTimeout()
        );
        if (!$opened) {
            return $this->reportError($this->translation->_('module_getssl_Port80OpenFailed'));
        }
        try {
            return $callback();
        } finally {
            $portManager->closePort();
        }
    }

    /**
     * Returns a failed result when the settings cannot produce a certificate, otherwise null.
     */
    private function getSettingsError(): ?PBXApiResult
    {
        try {
            CertificateIdentifierPolicy::getIdentifiers($this->module_settings);
        } catch (CertificateIdentifierException $e) {
            $message = $this->translation->_($e->getMessageKey());
            if ($e->getValue() !== '') {
                $message .= ': ' . $e->getValue();
            }
            return $this->reportError($message);
        }
        return null;
    }

    private function reportError(string $message): PBXApiResult
    {
        $this->appendLog($message);
        $result = new PBXApiResult();
        // The browser renders messages as HTML
        $result->messages['error'][] = htmlspecialchars($message, ENT_QUOTES);
        $this->pushMessageToBrowser(self::STAGE_2_REQUEST_CERT, $result->getResult());
        return $result;
    }

    private function getPrimaryIdentifier(): string
    {
        return CertificateIdentifierPolicy::getPrimaryIdentifier($this->module_settings);
    }

    private function getRequestTimeout(): int
    {
        return CertificateIdentifierPolicy::getRequestTimeout($this->module_settings, $this->isDns01());
    }

    /**
     * Initiates the certificate request process, checks the result, and updates the browser with the final stage.
     *
     * @return PBXApiResult Object containing the result of the certificate request process.
     */
    private function checkResultAsync(): PBXApiResult
    {
        $deadline = time() + $this->getRequestTimeout();
        while ($this->getAcmeProcessPid() !== '') {
            if (time() >= $deadline) {
                $result = new PBXApiResult();
                // acme.sh keeps polling DNS records in background and installs the certificate itself
                $result->messages['error'][] = $this->translation->_(
                    $this->isDns01()
                        ? 'module_getssl_RequestContinuesInBackground'
                        : 'module_getssl_GetSSLProcessingTimeout'
                );
                $this->pushMessageToBrowser(self::STAGE_3_PARSE_RESPONSE, $result->getResult());
                return $result;
            }
            $this->checkResult();
            sleep(1);
        }

        // Read the log once more to include the lines written right before the process exit
        $result = $this->checkResult();
        $this->pushMessageToBrowser(self::STAGE_4_FINAL_RESULT, $result->getResult());
        return $result;
    }

    /**
     * Gets the PID of the running ACME process (acme.sh or legacy getssl).
     */
    private function getAcmeProcessPid(): string
    {
        // Check acme.sh first
        $pid = Processes::getPidOfProcess('acme.sh');
        if (!empty($pid)) {
            return $pid;
        }
        // Fallback: check legacy getssl
        $getSsl = $this->dirs['getSslPath'];
        return Processes::getPidOfProcess($getSsl);
    }

    /**
     * Terminates running ACME clients with their wrappers.
     *
     * killall does not find acme.sh, because the process is named after its interpreter.
     */
    private function killAcmeProcess(): void
    {
        foreach (array_filter(explode(' ', $this->getAcmeProcessPid())) as $pid) {
            posix_kill((int)$pid, 15);
        }
    }

    /**
     * Returns the age in seconds of the oldest running ACME process.
     */
    private function getAcmeProcessAge(): int
    {
        $uptime = (float)@file_get_contents('/proc/uptime');
        $age = 0;
        foreach (array_filter(explode(' ', $this->getAcmeProcessPid())) as $pid) {
            $stat = (string)@file_get_contents("/proc/$pid/stat");
            // The process name may contain spaces, so count the fields after it; starttime is the 22nd one
            $fields = explode(' ', (string)substr($stat, (int)strrpos($stat, ')') + 2));
            if (isset($fields[19])) {
                $age = max($age, (int)($uptime - (int)$fields[19] / self::CLOCK_TICKS));
            }
        }
        return $age;
    }

    /**
     * Prepares the ACME environment: creates symlinks for acme.sh and webroot.
     */
    public function prepareAcmeEnvironment(): void
    {
        $extHostname = $this->module_settings['domainName'];
        if (empty($extHostname)) {
            return;
        }

        $result = new PBXApiResult();
        $result->success = true;
        $result->data['result'] = $this->translation->_('module_getssl_ConfigStartsGenerating');
        $this->pushMessageToBrowser(self::STAGE_1_GENERATE_CONFIG, $result->getResult());

        $binDir = $this->dirs['binDir'];
        $acmeHome = $this->dirs['acmeHome'];
        $wellKnownDir = $this->dirs['wellKnownDir'];

        // Remount /offload as read-write
        $busyBoxPath = Util::which('busybox');
        Processes::mwExec("$busyBoxPath mount -o remount,rw /offload 2> /dev/null");

        // Create symlink for acme.sh
        Util::createUpdateSymlink("$acmeHome/acme.sh", self::ACME_SH_BIN, true);

        // For HTTP-01: create webroot symlink
        if (!$this->isDns01()) {
            Util::createUpdateSymlink($wellKnownDir, '/usr/www/sites/.well-known');
        }

        // Legacy getssl symlinks (keep for transition period)
        Util::createUpdateSymlink("$binDir/utils", '/usr/share/getssl');
        Util::createUpdateSymlink("$binDir/getssl", self::GET_SSL_BIN, true);

        if (!file_exists(self::NS_LOOKUP_BIN)) {
            Util::createUpdateSymlink($busyBoxPath, self::NS_LOOKUP_BIN, true);
        }
        Processes::mwExec("$busyBoxPath mount -o remount,ro /offload 2> /dev/null");

        file_put_contents($this->logFile, '');

        $result = new PBXApiResult();
        $result->success = true;
        $result->data['result'] = $this->translation->_('module_getssl_ConfigGenerated');
        $this->pushMessageToBrowser(self::STAGE_1_GENERATE_CONFIG, $result->getResult());
    }

    /**
     * Pushes messages to the browser
     * @param string $stage current stage
     * @param array $data pushing data
     * @return void
     */
    private const EVENT_BUS_TYPE = 'module-getssl-progress';

    private function pushMessageToBrowser(string $stage, array $data): void
    {
        if (empty($this->asyncChannelId)) {
            return;
        }
        $message = [
            'moduleUniqueId' => $this->moduleUniqueID,
            'stage' => $stage,
            'stageDetails' => $data,
            'pid' => posix_getpid()
        ];

        $di = MikoPBXVersion::getDefaultDi();

        // PBX >= 2024.2.30: use system event-bus WebSocket
        if (class_exists('\MikoPBX\Common\Providers\EventBusProvider')) {
            $di->getShared(\MikoPBX\Common\Providers\EventBusProvider::SERVICE_NAME)
                ->publish(self::EVENT_BUS_TYPE, $message);
            return;
        }

        // Older PBX: fallback to custom nchan channel
        if (empty($this->asyncChannelId)) {
            return;
        }
        $di->get(PBXCoreRESTClientProvider::SERVICE_NAME, [
            '/pbxcore/api/nchan/pub/' . $this->asyncChannelId,
            PBXCoreRESTClientProvider::HTTP_METHOD_POST,
            $message,
            ['Content-Type' => 'application/json']
        ]);
    }

    /**
     * Starts the SSL certificate generation process via acme.sh.
     *
     * @return PBXApiResult The result of the certificate generation process.
     */
    private function startGetCertSsl(bool $asynchronously): PBXApiResult
    {
        $result = new PBXApiResult();
        $this->certificateStore->markIssueAttempt();

        $this->killAcmeProcess();

        $acmeHome = $this->dirs['acmeHome'];
        $acmeConfigHome = $this->dirs['acmeConfigHome'];
        $email = PbxSettings::getValueByKey('SystemNotificationsEmail');
        $binDir = $this->dirs['binDir'];

        // Build acme.sh command
        $cmd = self::ACME_SH_BIN
            . " --issue"
            . CertificateIdentifierPolicy::buildAcmeIdentifierArguments($this->module_settings)
            . " --home " . escapeshellarg($acmeHome)
            . " --config-home " . escapeshellarg($acmeConfigHome)
            . " --server letsencrypt"
            . " --force"
            . " --reloadcmd " . escapeshellarg(Util::which('php') . " -f $binDir/reloadCmd.php");

        if (!empty($email)) {
            $cmd .= " --accountemail " . escapeshellarg($email);
        }

        if ($this->isDns01()) {
            // DNS-01 challenge
            $dnsProvider = $this->module_settings['dnsProvider'] ?? '';
            if ($dnsProvider === 'custom') {
                // For custom provider, the hook name is in credentials
                $encoded = $this->module_settings['dnsCredentials'] ?? '';
                $json = base64_decode($encoded, true);
                $creds = $json !== false ? json_decode($json, true) : [];
                $hookName = $creds['CUSTOM_DNS_HOOK'] ?? 'dns_manual';
                $cmd .= " --dns " . escapeshellarg($hookName);
            } else {
                $cmd .= " --dns " . escapeshellarg($dnsProvider);
            }
            // Prepend env exports for DNS credentials
            $envExports = $this->buildDnsCredentialEnvString();
            $cmd = $envExports . $cmd;
        } else {
            // HTTP-01 challenge via webroot
            // acme.sh appends /.well-known/acme-challenge/<token> to webroot,
            // so pass the document root (confDir), not the challenge dir
            $webroot = $this->dirs['confDir'];
            $cmd .= " --webroot " . escapeshellarg($webroot);
        }

        $shPath = Util::which('sh');
        $tsWrapper = $this->dirs['binDir'] . '/timestampWrapper.sh';

        if ($asynchronously) {
            Processes::mwExecBg("$shPath $tsWrapper $cmd", $this->logFile);
            $pid = $this->getAcmeProcessPid();
        } else {
            echo('starting' . PHP_EOL);
            passthru("$shPath $tsWrapper $cmd", $retCode);
        }

        $result->data['result'] = $this->translation->_('module_getssl_GetSSLProcessing');
        $result->data['pid'] = $pid ?? '';
        $result->success = true;
        $this->pushMessageToBrowser(self::STAGE_2_REQUEST_CERT, $result->getResult());
        return $result;
    }

    /**
     * Checks the result of the ACME process and sends updates to the front-end.
     *
     * @return PBXApiResult The final result of the process or timeout.
     */
    public function checkResult(): PBXApiResult
    {
        $result = new PBXApiResult();
        $result->success = true;
        $result->data['result'] = file_get_contents($this->logFile) ?? '';
        $this->pushMessageToBrowser(self::STAGE_3_PARSE_RESPONSE, $result->getResult());
        return $result;
    }

    /**
     * Installs the acme.sh-issued certificate into PbxSettings.
     * Called by reloadCmd.php (--reloadcmd hook) after a successful issue/renew.
     */
    public function run(): void
    {
        $issued = $this->certificateStore->find($this->getPrimaryIdentifier());
        if ($issued === null) {
            $this->appendLog('Certificate files not found, skipping PbxSettings update');
            return;
        }
        $this->installCertificate(
            (string)file_get_contents($issued['certPath']),
            (string)file_get_contents($issued['keyPath'])
        );
    }

    /**
     * Installs a certificate that was issued earlier but never reached PbxSettings.
     */
    public function installPendingCertificate(): void
    {
        $issued = $this->certificateStore->find($this->getPrimaryIdentifier());
        if ($issued === null) {
            return;
        }
        $certificate = (string)file_get_contents($issued['certPath']);
        $privateKey = (string)file_get_contents($issued['keyPath']);
        $names = CertificateIdentifierPolicy::parseList((string)($this->module_settings['domainName'] ?? ''));
        if (CertificateStore::isUsablePair($certificate, $privateKey)
            && $this->certificateStore->isPending($certificate, count($names) > 1)) {
            $this->installCertificate($certificate, $privateKey);
        }
    }

    private function installCertificate(string $certificate, string $privateKey): void
    {
        if (!CertificateStore::isUsablePair($certificate, $privateKey)) {
            $this->appendLog('Certificate is expired or does not match its private key, skipping PbxSettings update');
            return;
        }
        $certificateSaved = $this->updateKey('WEBHTTPSPublicKey', $certificate);
        $keySaved = $this->updateKey('WEBHTTPSPrivateKey', $privateKey);
        if (!$certificateSaved || !$keySaved) {
            // Not marked as installed, so the next cron run or PBX start tries again
            $this->appendLog('Could not save the SSL certificate into PbxSettings');
            return;
        }
        $this->certificateStore->markInstalled($certificate);
        $this->appendLog('SSL certificate installed into PbxSettings');
    }

    /**
     * Updates SSL key information in the system settings.
     *
     * @param string $name The name of the key setting.
     * @param string $key The PEM content to store.
     * @return bool Whether the database contains the key now.
     */
    private function updateKey(string $name, string $key): bool
    {
        $filter = ['key=:key:', 'bind' => ['key' => $name]];
        // Read the database, not the settings cache, which may be outdated after a failed save
        $dbRec = PbxSettings::findFirst($filter) ?: new PbxSettings();
        if ($dbRec->value === $key) {
            return true;
        }
        $dbRec->key = $name;
        $dbRec->value = $key;
        try {
            $dbRec->save();
        } catch (\Throwable $e) {
            // afterSave triggers an event-bus publish that races nginx reload
            // when called from acme.sh --reloadcmd. The DB write itself has
            // usually succeeded, which is checked below.
            $this->appendLog('updateKey ' . $name . ': ' . $e->getMessage());
        }
        $saved = PbxSettings::findFirst($filter);
        return $saved && $saved->value === $key;
    }

    /**
     * Appends a timestamped message to the module log file.
     */
    private function appendLog(string $message): void
    {
        $timestamp = date('Y-m-d H:i:s');
        file_put_contents($this->logFile, "[$timestamp] $message" . PHP_EOL, FILE_APPEND);
    }

    /**
     * Generates a cron task string for automatically updating SSL certificates.
     *
     * @return string The cron task string if auto-update is enabled, otherwise an empty string.
     */
    public function getCronTask(): string
    {
        if (
            PbxExtensionUtils::isEnabled($this->moduleUniqueID)
            && !empty($this->module_settings['domainName'])
            && (intval($this->module_settings['autoUpdate'] ?? 0) === 1
                || CertificateIdentifierPolicy::requiresAutoUpdate($this->module_settings))
        ) {
            $phpPath = Util::which('php');
            $cronScript = $this->dirs['moduleDir'] . '/bin/cronRenewCert.php';
            $schedule = CertificateIdentifierPolicy::getCronSchedule($this->module_settings);
            return "$schedule $phpPath -f $cronScript > /dev/null 2>&1" . PHP_EOL;
        }
        return '';
    }

    /**
     * Legacy compatibility: creates ACL configuration for getssl.
     * Delegates to prepareAcmeEnvironment().
     */
    public function createAclConf(): void
    {
        $this->prepareAcmeEnvironment();
    }
}
