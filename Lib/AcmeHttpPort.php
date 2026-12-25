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

use MikoPBX\Common\Models\PbxSettings;
use MikoPBX\Core\System\Directories;
use MikoPBX\Core\System\Processes;
use MikoPBX\Core\System\System;
use MikoPBX\Core\System\Util;

/**
 * Manages temporary port 80 opening for ACME HTTP-01 validation.
 *
 * Creates a dedicated nginx server block on port 80 serving only
 * /.well-known/acme-challenge/ and adds iptables rules when firewall is active.
 */
class AcmeHttpPort
{
    private const LOCK_FILE = '/var/run/custom_modules/ModuleGetSsl/acme_port80.lock';
    // Never deleted, unlike LOCK_FILE, so that all processes lock the same file
    private const GUARD_FILE = '/var/run/custom_modules/ModuleGetSsl/acme_port80.guard';
    private const NGINX_ACME_CONF = '/etc/nginx/mikopbx/modules_servers/ModuleGetSsl_acme80.conf';
    private const MIN_OPEN_SECONDS = 300;
    private const FIREWALL_TOOLS = ['iptables', 'ip6tables'];
    private const FIREWALL_RULE = 'INPUT -p tcp --dport 80 -j ACCEPT';

    private string $logFile;

    public function __construct()
    {
        $logDir = Directories::getDir(Directories::CORE_LOGS_DIR);
        $this->logFile = "$logDir/ModuleGetSsl/last-result.log";
    }

    /**
     * Opens port 80 for ACME HTTP-01 validation.
     *
     * Creates a dedicated nginx server block and adds firewall rules if needed.
     * If another process holds the port, its ownership is taken over: the previous owner
     * then leaves the port open, and it is closed when the latest request finishes.
     *
     * @param array $identifiers validated domains and IP addresses
     * @param int $timeout expected duration of the request in seconds
     * @return bool false if nginx cannot serve the challenge
     */
    public function openPort(array $identifiers, int $timeout): bool
    {
        return self::synchronized(function () use ($identifiers, $timeout): bool {
            return $this->takePort($identifiers, $timeout);
        });
    }

    private function takePort(array $identifiers, int $timeout): bool
    {
        $lockData = [
            'pid' => getmypid(),
            'time' => time(),
            'maxSeconds' => max(self::MIN_OPEN_SECONDS, $timeout + 60),
            // Rules added by the previous owner now belong to this request
            'firewallRules' => $this->getOwnFirewallRules(),
        ];
        file_put_contents(self::LOCK_FILE, json_encode($lockData));

        $serverNames = $this->buildServerNames($identifiers);
        $this->createNginxConf($serverNames);
        if (!$this->isNginxConfValid()) {
            unlink(self::NGINX_ACME_CONF);
            // The main web server also serves /.well-known, so it is enough when it listens on port 80
            if (PbxSettings::getValueByKey('WEBPort') !== '80') {
                // Also removes the rules of a previous owner whose port was taken over
                $this->forceClosePort();
                $this->log("Port 80 open failed: nginx rejected the configuration for $serverNames");
                return false;
            }
        }
        $this->reloadNginx();

        $firewallManaged = $this->isFirewallManaged();
        if ($firewallManaged) {
            $lockData['firewallRules'] = $this->addFirewallRules($lockData['firewallRules']);
            file_put_contents(self::LOCK_FILE, json_encode($lockData));
            $this->log("Port 80 opened for $serverNames (nginx + iptables)");
        } else {
            $this->log("Port 80 opened for $serverNames (nginx only, firewall not managed)");
        }

        return true;
    }

    /**
     * Closes port 80 after ACME validation completes.
     *
     * Does nothing when another process has taken the port over.
     */
    public function closePort(): void
    {
        self::synchronized(function (): void {
            $lockData = self::readLock();
            if (($lockData['pid'] ?? 0) === getmypid()) {
                $this->forceClosePort();
            }
        });
    }

    /**
     * Runs the callback while no other process can open, take over or close the port.
     *
     * @return mixed the callback result
     */
    private static function synchronized(callable $callback)
    {
        Util::mwMkdir(dirname(self::GUARD_FILE));
        // "e" keeps the descriptor away from child processes
        $guard = fopen(self::GUARD_FILE, 'ce');
        if ($guard === false) {
            return $callback();
        }
        flock($guard, LOCK_EX);
        try {
            return $callback();
        } finally {
            flock($guard, LOCK_UN);
            fclose($guard);
        }
    }

    /**
     * Removes the nginx config, reloads nginx, removes firewall rules, and cleans up the lock file.
     */
    private function forceClosePort(): void
    {
        if (file_exists(self::NGINX_ACME_CONF)) {
            unlink(self::NGINX_ACME_CONF);
        }
        $this->reloadNginx();
        $this->removeFirewallRules();

        if (file_exists(self::LOCK_FILE)) {
            unlink(self::LOCK_FILE);
        }

        $this->log('Port 80 closed');
    }

    private static function readLock(): ?array
    {
        if (!file_exists(self::LOCK_FILE)) {
            return null;
        }
        $lockData = json_decode((string)file_get_contents(self::LOCK_FILE), true);
        return is_array($lockData) ? $lockData : null;
    }

    /**
     * Cleans up stale port 80 state from a previous crash or timeout.
     */
    public static function cleanupStale(): void
    {
        if (!file_exists(self::LOCK_FILE)) {
            return;
        }
        self::synchronized(static function (): void {
            self::closeStalePort();
        });
    }

    private static function closeStalePort(): void
    {
        // The owner may have closed the port while this process was waiting
        if (!file_exists(self::LOCK_FILE)) {
            return;
        }

        $lockData = self::readLock();
        if ($lockData === null) {
            // Corrupted lock file, clean up
            $instance = new self();
            $instance->forceClosePort();
            Util::sysLogMsg(__CLASS__, 'Cleaned up corrupted ACME port 80 lock file');
            return;
        }

        $pid = $lockData['pid'] ?? 0;
        $lockTime = $lockData['time'] ?? 0;
        $elapsed = time() - $lockTime;
        $pidDead = ($pid > 0) ? !file_exists("/proc/$pid") : true;

        if ($elapsed > ($lockData['maxSeconds'] ?? self::MIN_OPEN_SECONDS) || $pidDead) {
            $instance = new self();
            $instance->forceClosePort();
            Util::sysLogMsg(
                __CLASS__,
                "Cleaned up stale ACME port 80 (elapsed: {$elapsed}s, pid: $pid, dead: " . ($pidDead ? 'yes' : 'no') . ')'
            );
        }
    }

    /**
     * Nginx compares an IPv6 server name with the Host header, where it is enclosed in brackets.
     */
    private function buildServerNames(array $identifiers): string
    {
        $names = [];
        foreach ($identifiers as $identifier) {
            $names[] = strpos($identifier, ':') === false ? $identifier : "[$identifier]";
        }
        return implode(' ', $names);
    }

    private function isNginxConfValid(): bool
    {
        $nginxPath = Util::which('nginx');
        $output = [];
        if (Processes::mwExec("$nginxPath -t", $output) === 0) {
            return true;
        }
        $this->log('nginx -t: ' . implode(PHP_EOL, $output));
        return false;
    }

    /**
     * Creates a dedicated nginx server block for ACME validation on port 80.
     */
    private function createNginxConf(string $serverNames): void
    {
        $confDir = dirname(self::NGINX_ACME_CONF);
        Util::mwMkdir($confDir);

        // Listening on [::] fails when IPv6 is disabled in the kernel
        $listenIpv6 = file_exists('/proc/net/if_inet6') ? 'listen [::]:80;' : '';

        $conf = <<<NGINX
server {
    listen 80;
    $listenIpv6
    server_name $serverNames;

    location /.well-known/acme-challenge/ {
        root /usr/www/sites;
        allow all;
    }

    location / {
        return 444;
    }
}
NGINX;

        file_put_contents(self::NGINX_ACME_CONF, $conf);
    }

    /**
     * Reloads nginx configuration.
     */
    private function reloadNginx(): void
    {
        $nginxPath = Util::which('nginx');
        Processes::mwExec("$nginxPath -s reload");
    }

    /**
     * Returns the tools whose port 80 rule was added by this module.
     */
    private function getOwnFirewallRules(): array
    {
        if (!file_exists(self::LOCK_FILE)) {
            return [];
        }
        // Earlier versions did not record the rules, but always added both of them
        return self::readLock()['firewallRules'] ?? self::FIREWALL_TOOLS;
    }

    /**
     * Adds iptables rules to allow traffic on port 80.
     *
     * An identical rule created by the administrator is left alone: it must survive closing the port.
     *
     * @param array $ownRules tools whose rule already belongs to this module
     * @return array tools whose rule belongs to this module now
     */
    private function addFirewallRules(array $ownRules): array
    {
        foreach (self::FIREWALL_TOOLS as $tool) {
            $path = Util::which($tool);
            if (Processes::mwExec("$path -C " . self::FIREWALL_RULE) === 0) {
                continue;
            }
            Processes::mwExec("$path -I " . self::FIREWALL_RULE);
            $ownRules[] = $tool;
        }
        return array_values(array_unique($ownRules));
    }

    /**
     * Removes the port 80 rules added by this module.
     */
    private function removeFirewallRules(): void
    {
        if (!$this->isFirewallManaged()) {
            return;
        }
        foreach ($this->getOwnFirewallRules() as $tool) {
            Processes::mwExec(Util::which($tool) . ' -D ' . self::FIREWALL_RULE);
        }
    }

    /**
     * Checks whether firewall rules need to be managed.
     *
     * Returns true only when PBX firewall is enabled AND system can manage iptables.
     * Uses method_exists() for backward compatibility with PBX < 2024.2.30
     * where System::canManageFirewall() does not exist.
     */
    private function isFirewallManaged(): bool
    {
        // Use string key for backward compatibility with PBX < 2024.2.30
        // where PbxSettings::PBX_FIREWALL_ENABLED constant does not exist.
        $firewallEnabled = PbxSettings::getValueByKey('PBXFirewallEnabled');
        if ($firewallEnabled !== '1') {
            return false;
        }
        if (method_exists(System::class, 'canManageFirewall')) {
            return System::canManageFirewall();
        }
        // Older PBX without container detection: assume firewall can be managed
        return true;
    }

    /**
     * Appends a timestamped message to the module log file.
     */
    private function log(string $message): void
    {
        $timestamp = date('Y-m-d H:i:s');
        file_put_contents($this->logFile, "[$timestamp] $message" . PHP_EOL, FILE_APPEND);
    }
}
