/* global globalRootUrl, globalTranslate, Form, Config, PbxApi, dnsProvidersMeta, suggestedPublicIp */

// Constants related to the form and module
const idUrl = 'module-get-ssl'; // API endpoint for SSL module
const idForm = 'module-get-ssl-form'; // Form element ID for SSL module
const className = 'ModuleGetSsl'; // Class name for this module

// Main ModuleGetSsl class definition
const ModuleGetSsl = {
  // Cache commonly used jQuery objects
  $formObj: $('#' + idForm),
  $checkBoxes: $('#' + idForm + ' .ui.checkbox'),
  $disabilityFields: $('#' + idForm + ' .disability'),
  $statusToggle: $('#module-status-toggle'),
  $submitButton: $('#submitbutton'),
  $moduleStatus: $('#status'),
  $domainName: $('#domainName'),
  $includeIpAddress: $('#includeIpAddress'),
  $includeIpAddressField: $('#include-ip-address-field'),
  $includeIpAddressCheckbox: $('#include-ip-address-checkbox'),
  $publicIpAddress: $('#publicIpAddress'),
  $publicIpAddressSettings: $('#public-ip-address-settings'),
  $autoUpdate: $('#autoUpdate'),
  $autoUpdateCheckbox: $('#auto-update-checkbox'),
  $challengeType: $('#challengeType'),
  $dnsProvider: $('#dnsProvider'),
  $httpChallengeInfo: $('#http-challenge-info'),
  $dnsSettingsBlock: $('#dns-settings-block'),
  $dnsCredentialsFields: $('#dns-credentials-fields'),
  $dnsCredentialsInput: $('input[name="dnsCredentials"]'),
  $ipAddressWarning: $('#ip-address-certificate-warning'),
  $multipleDomainsWarning: $('#multiple-domains-http-warning'),
  // Validation rules for the form
  validateRules: {
    domainName: {
      identifier: 'domainName',
      rules: [{
        type: 'empty',
        prompt: globalTranslate.module_getssl_DomainNameEmpty
      }]
    }
  },
  /**
   * Initialize the module, bind event listeners, and setup the form.
   */
  initialize() {
    // Initialize Semantic UI checkboxes
    this.$checkBoxes.checkbox();

    // Initialize dropdowns
    this.$challengeType.dropdown({
      onChange: ModuleGetSsl.onChangeChallengeType
    });
    this.$dnsProvider.dropdown({
      fullTextSearch: true,
      onChange: ModuleGetSsl.onChangeDnsProvider
    });

    // Check and set module status on load and when the status changes
    this.checkStatusToggle();
    window.addEventListener('ModuleStatusChanged', this.checkStatusToggle);

    // Initialize form with validation and submit handlers
    this.initializeForm();
    this.bindIpAddressWarning();
    this.bindCertificateIdentifierControls();
    moduleGetSSLStatusLoopWorker.$resultBlock.hide();

    // Restore saved state
    const currentChallenge = this.$challengeType.dropdown('get value') || 'http';
    this.onChangeChallengeType(currentChallenge);
    this.restoreSavedCredentials();
  },
  /**
   * Split a list of domains or IP addresses the same way the server does.
   * @param {string} value
   * @returns {string[]}
   */
  parseIdentifiers(value) {
    return String(value || '').split(/[\s,;]+/).filter(item => item !== '');
  },
  /**
   * Check whether a value is a valid IPv4 or IPv6 address.
   * @param {string} value
   * @returns {boolean}
   */
  isIpAddress(value) {
    const address = String(value || '').trim();
    const ipv4Parts = address.split('.');
    if (ipv4Parts.length === 4) {
      return ipv4Parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255 && (part === '0' || part[0] !== '0'));
    }
    const hasOpeningBracket = address.startsWith('[');
    const hasClosingBracket = address.endsWith(']');
    if (hasOpeningBracket !== hasClosingBracket) return false;
    const ipv6 = hasOpeningBracket ? address.slice(1, -1) : address;
    if (!ipv6.includes(':') || /\s/.test(ipv6)) return false;
    try {
      new URL(`http://[${ipv6}]/`);
      return true;
    } catch (e) {
      return false;
    }
  },
  /** Return true only for a publicly routable IPv4 or IPv6 address. */
  isPublicIpAddress(value) {
    if (!this.isIpAddress(value)) return false;
    const address = String(value || '').trim().replace(/^\[|\]$/g, '');
    const ipv4Parts = address.split('.').map(Number);
    if (ipv4Parts.length === 4 && !address.includes(':')) {
      const [a, b, c] = ipv4Parts;
      return !(a === 0 || a === 10 || a === 127 || a >= 224 || a === 100 && b >= 64 && b <= 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 0 && (c === 0 || c === 2) || a === 192 && b === 168 || a === 198 && (b === 18 || b === 19) || a === 198 && b === 51 && c === 100 || a === 203 && b === 0 && c === 113);
    }

    // URL returns the canonical form, so different notations of one address are treated equally
    const canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
    if (canonical.startsWith('::')) return false;
    const [first, second] = canonical.split(':').map(part => parseInt(part || '0', 16));
    return !(first >= 0xfc00 && first <= 0xfdff // fc00::/7
    || first >= 0xfe80 // fe80::/10, fec0::/10, ff00::/8
    || first === 0x100 && /^100::[^:]*(:[^:]*){0,3}$/.test(canonical) // 100::/64
    || first === 0x2001 && second === 0xdb8 // 2001:db8::/32
    || first === 0x3fff && second <= 0xfff); // 3fff::/20
  },
  /** Update warning visibility when the configured address changes. */
  updateIpAddressWarning() {
    if (this.parseIdentifiers(this.$domainName.val()).some(item => this.isIpAddress(item))) {
      this.$ipAddressWarning.show();
    } else {
      this.$ipAddressWarning.hide();
    }
  },
  /** Bind reactive IP warning behavior and initialize its state. */
  bindIpAddressWarning() {
    this.$domainName.on('input', () => this.updateIpAddressWarning());
    this.updateIpAddressWarning();
  },
  /** Apply visibility and compatibility rules for domain/IP certificate identifiers. */
  updateCertificateIdentifierControls() {
    const primary = this.parseIdentifiers(this.$domainName.val());
    const primaryIsIp = primary.some(item => this.isIpAddress(item));
    const canIncludeIp = primary.length > 0 && !primaryIsIp;
    if (primaryIsIp && this.$includeIpAddress.is(':checked')) {
      this.$includeIpAddress.prop('checked', false);
      this.$includeIpAddressCheckbox.checkbox('uncheck');
    }
    const includeIp = canIncludeIp && this.$includeIpAddress.is(':checked');
    if (includeIp && !String(this.$publicIpAddress.val() || '').trim() && typeof suggestedPublicIp === 'string' && this.isPublicIpAddress(suggestedPublicIp)) {
      this.$publicIpAddress.val(suggestedPublicIp);
    }
    this.$includeIpAddressField.toggle(canIncludeIp);
    this.$publicIpAddressSettings.toggle(includeIp);

    // Semantic UI dropdown has no action to disable it
    this.$challengeType.closest('.ui.dropdown').toggleClass('disabled', primaryIsIp || includeIp);
    if (primaryIsIp || includeIp) {
      this.$challengeType.dropdown('set selected', 'http');
      this.$autoUpdate.prop('checked', true).prop('disabled', true);
      this.$autoUpdateCheckbox.checkbox('check').checkbox('set disabled');
    } else {
      this.$autoUpdate.prop('disabled', false);
      this.$autoUpdateCheckbox.checkbox('set enabled');
    }
    this.updateMultipleDomainsWarning();
  },
  /** Warn that HTTP-01 needs every domain of the list to be reachable from the internet. */
  updateMultipleDomainsWarning() {
    const domains = this.parseIdentifiers(this.$domainName.val()).filter(item => !this.isIpAddress(item));
    const isHttp = this.$challengeType.dropdown('get value') !== 'dns';
    this.$multipleDomainsWarning.toggle(isHttp && domains.length > 1);
  },
  /** Bind changes affecting the requested certificate identifier list. */
  bindCertificateIdentifierControls() {
    this.$domainName.on('input', () => this.updateCertificateIdentifierControls());
    this.$includeIpAddressCheckbox.checkbox({
      onChange: () => this.updateCertificateIdentifierControls()
    });
    this.updateCertificateIdentifierControls();
  },
  /** Validate the optional additional public IP address. */
  validatePublicIpAddress() {
    const primaryIsIp = this.parseIdentifiers(this.$domainName.val()).some(item => this.isIpAddress(item));
    if (primaryIsIp || !this.$includeIpAddress.is(':checked')) return true;
    const addresses = this.parseIdentifiers(this.$publicIpAddress.val());
    if (addresses.length > 0 && addresses.every(item => this.isPublicIpAddress(item))) return true;
    UserMessage.showError(globalTranslate.module_getssl_PublicIpAddressInvalid);
    this.$publicIpAddress.closest('.field').addClass('error');
    return false;
  },
  /**
   * Handle challenge type change: show/hide relevant sections.
   * @param {string} value - 'http' or 'dns'
   */
  onChangeChallengeType(value) {
    if (value === 'dns') {
      ModuleGetSsl.$httpChallengeInfo.hide();
      ModuleGetSsl.$dnsSettingsBlock.show();
      // Trigger provider change to render credential fields
      const currentProvider = ModuleGetSsl.$dnsProvider.dropdown('get value');
      if (currentProvider) {
        ModuleGetSsl.onChangeDnsProvider(currentProvider);
      }
    } else {
      ModuleGetSsl.$httpChallengeInfo.show();
      ModuleGetSsl.$dnsSettingsBlock.hide();
    }
    ModuleGetSsl.updateMultipleDomainsWarning();
  },
  /**
   * Handle DNS provider change: dynamically render credential fields.
   * @param {string} value - provider ID (e.g. 'dns_cf')
   */
  onChangeDnsProvider(value) {
    const $container = ModuleGetSsl.$dnsCredentialsFields;
    $container.empty();
    if (!value || typeof dnsProvidersMeta === 'undefined') {
      return;
    }

    // Find provider metadata
    const provider = dnsProvidersMeta.find(p => p.id === value);
    if (!provider || !provider.fields) {
      return;
    }

    // Decode existing saved credentials for pre-filling
    let savedCreds = {};
    const encodedVal = ModuleGetSsl.$dnsCredentialsInput.val();
    if (encodedVal) {
      try {
        const decoded = atob(encodedVal);
        savedCreds = JSON.parse(decoded);
      } catch (e) {
        // ignore decode errors
      }
    }

    // Render fields
    provider.fields.forEach(field => {
      const hasSaved = Boolean(savedCreds[field.var]);
      const displayValue = hasSaved ? '••••••••' : '';
      const maskedAttr = hasSaved ? 'data-masked="true"' : '';
      const html = `
				<div class="field">
					<label>${field.label}</label>
					<input type="password"
						   class="dns-cred-input"
						   data-var="${field.var}"
						   ${maskedAttr}
						   value="${ModuleGetSsl.escapeHtml(displayValue)}"
						   placeholder="${field.label}">
				</div>`;
      $container.append(html);
    });
    // On focus: clear mask so user can enter new value
    $container.on('focus', '.dns-cred-input[data-masked]', function () {
      $(this).val('').removeAttr('data-masked');
    });
    // Clear error highlight when user starts typing
    $container.on('input', '.dns-cred-input', function () {
      $(this).closest('.field').removeClass('error');
    });
  },
  /**
   * Collect DNS credential field values into base64 JSON and write to hidden input.
   * Masked fields (unchanged) are restored from the previously saved credentials.
   */
  collectDnsCredentials() {
    const challengeType = ModuleGetSsl.$challengeType.dropdown('get value');
    if (challengeType !== 'dns') {
      return;
    }
    // Decode currently stored credentials (source of truth for masked fields)
    let savedCreds = {};
    const encodedVal = ModuleGetSsl.$dnsCredentialsInput.val();
    if (encodedVal) {
      try {
        savedCreds = JSON.parse(atob(encodedVal));
      } catch (e) {
        // ignore
      }
    }
    const creds = {};
    $('.dns-cred-input').each(function () {
      const varName = $(this).data('var');
      if (!varName) return;
      if ($(this).is('[data-masked]')) {
        // User didn't change this field — keep stored value
        if (savedCreds[varName]) {
          creds[varName] = savedCreds[varName];
        }
      } else {
        const val = $(this).val();
        if (val) {
          creds[varName] = val;
        }
      }
    });
    ModuleGetSsl.$dnsCredentialsInput.val(btoa(JSON.stringify(creds)));
  },
  /**
   * Restore saved credentials into the DNS provider fields on page load.
   */
  restoreSavedCredentials() {
    const currentProvider = ModuleGetSsl.$dnsProvider.dropdown('get value');
    if (currentProvider) {
      ModuleGetSsl.onChangeDnsProvider(currentProvider);
    }
  },
  /**
   * Escape HTML special characters for safe insertion into attributes.
   * @param {string} text
   * @returns {string}
   */
  escapeHtml(text) {
    const map = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#039;'
    };
    return String(text).replace(/[&<>"']/g, m => map[m]);
  },
  /**
   * Request an SSL certificate by calling the server-side API.
   */
  getSsl() {
    $.api({
      url: `${Config.pbxUrl}/pbxcore/api/modules/${className}/get-cert`,
      on: 'now',
      method: 'POST',
      beforeXHR(xhr) {
        xhr.setRequestHeader('X-Async-Response-Channel-Id', moduleGetSSLStatusLoopWorker.channelId);
        xhr.setRequestHeader('X-Processor-Timeout', '120');
        return xhr;
      },
      beforeSend(settings) {
        ModuleGetSsl.$submitButton.addClass('loading disabled');
        moduleGetSSLStatusLoopWorker.$resultBlock.show();
        moduleGetSSLStatusLoopWorker.editor.getSession().setValue(globalTranslate.module_getssl_GetSSLProcessing + '\n');
        return settings;
      },
      successTest: PbxApi.successTest,
      onSuccess: function (response) {
        // Keep button in loading state — it will be unlocked
        // by the event timeout or final stage event.
        ModuleGetSsl.scheduleButtonUnlock();
      },
      onFailure: function (response) {
        ModuleGetSsl.$submitButton.removeClass('loading disabled');
        UserMessage.showMultiString(response.message);
      }
    });
  },
  /**
   * Timer handle for the button unlock delay.
   * @type {number}
   */
  buttonUnlockTimer: 0,
  /**
   * Schedules button unlock after 30 seconds of inactivity.
   * Each call resets the timer so the button stays locked while events arrive.
   */
  scheduleButtonUnlock() {
    window.clearTimeout(ModuleGetSsl.buttonUnlockTimer);
    ModuleGetSsl.buttonUnlockTimer = window.setTimeout(() => {
      ModuleGetSsl.$submitButton.removeClass('loading disabled');
    }, 30000);
  },
  /**
   * Immediately unlocks the submit button (called on final stage).
   */
  unlockButton() {
    window.clearTimeout(ModuleGetSsl.buttonUnlockTimer);
    ModuleGetSsl.$submitButton.removeClass('loading disabled');
  },
  /**
   * Toggles the form fields and status visibility based on the module's status.
   */
  checkStatusToggle() {
    if (ModuleGetSsl.$statusToggle.checkbox('is checked')) {
      ModuleGetSsl.$disabilityFields.removeClass('disabled');
      ModuleGetSsl.$moduleStatus.show();
    } else {
      ModuleGetSsl.$disabilityFields.addClass('disabled');
      ModuleGetSsl.$moduleStatus.hide();
    }
  },
  /**
   * Validate DNS provider and credentials when DNS-01 is selected.
   * Returns true if valid, false otherwise.
   */
  validateDnsFields() {
    if (ModuleGetSsl.$challengeType.dropdown('get value') !== 'dns') {
      return true;
    }
    if (!ModuleGetSsl.$dnsProvider.dropdown('get value')) {
      UserMessage.showError(globalTranslate.module_getssl_DnsProviderEmpty);
      return false;
    }
    let hasEmpty = false;
    $('.dns-cred-input').each(function () {
      const $field = $(this).closest('.field');
      const isMasked = $(this).is('[data-masked]');
      if (!isMasked && !$(this).val().trim()) {
        $field.addClass('error');
        hasEmpty = true;
      } else {
        $field.removeClass('error');
      }
    });
    if (hasEmpty) {
      UserMessage.showError(globalTranslate.module_getssl_DnsCredentialsEmpty);
      return false;
    }
    return true;
  },
  /**
   * Callback before sending the form.
   * @param {Object} settings - Ajax request settings.
   * @returns {Object} The modified Ajax request settings.
   */
  cbBeforeSendForm(settings) {
    if (!ModuleGetSsl.validatePublicIpAddress()) {
      return false;
    }
    if (!ModuleGetSsl.validateDnsFields()) {
      return false;
    }
    const result = settings;
    // Collect DNS credentials into hidden field before form submission
    ModuleGetSsl.collectDnsCredentials();
    result.data = ModuleGetSsl.$formObj.form('get values');
    return result;
  },
  /**
   * Callback function after sending the form.
   */
  cbAfterSendForm(response) {
    if (Form.checkSuccess(response)) {
      ModuleGetSsl.getSsl();
    }
  },
  /**
   * Initializes the form validation and submission logic.
   */
  initializeForm() {
    Form.$formObj = ModuleGetSsl.$formObj;
    Form.url = `${globalRootUrl}${idUrl}/${idUrl}/save`;
    Form.validateRules = ModuleGetSsl.validateRules;
    Form.enableDirrity = false;
    Form.cbAfterSendForm = ModuleGetSsl.cbAfterSendForm;
    Form.cbBeforeSendForm = ModuleGetSsl.cbBeforeSendForm;
    Form.initialize();
  }
};

// Initialize the ModuleGetSsl class when the document is ready
$(document).ready(() => {
  ModuleGetSsl.initialize();
});
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6WyJpZFVybCIsImlkRm9ybSIsImNsYXNzTmFtZSIsIk1vZHVsZUdldFNzbCIsIiRmb3JtT2JqIiwiJCIsIiRjaGVja0JveGVzIiwiJGRpc2FiaWxpdHlGaWVsZHMiLCIkc3RhdHVzVG9nZ2xlIiwiJHN1Ym1pdEJ1dHRvbiIsIiRtb2R1bGVTdGF0dXMiLCIkZG9tYWluTmFtZSIsIiRpbmNsdWRlSXBBZGRyZXNzIiwiJGluY2x1ZGVJcEFkZHJlc3NGaWVsZCIsIiRpbmNsdWRlSXBBZGRyZXNzQ2hlY2tib3giLCIkcHVibGljSXBBZGRyZXNzIiwiJHB1YmxpY0lwQWRkcmVzc1NldHRpbmdzIiwiJGF1dG9VcGRhdGUiLCIkYXV0b1VwZGF0ZUNoZWNrYm94IiwiJGNoYWxsZW5nZVR5cGUiLCIkZG5zUHJvdmlkZXIiLCIkaHR0cENoYWxsZW5nZUluZm8iLCIkZG5zU2V0dGluZ3NCbG9jayIsIiRkbnNDcmVkZW50aWFsc0ZpZWxkcyIsIiRkbnNDcmVkZW50aWFsc0lucHV0IiwiJGlwQWRkcmVzc1dhcm5pbmciLCIkbXVsdGlwbGVEb21haW5zV2FybmluZyIsInZhbGlkYXRlUnVsZXMiLCJkb21haW5OYW1lIiwiaWRlbnRpZmllciIsInJ1bGVzIiwidHlwZSIsInByb21wdCIsImdsb2JhbFRyYW5zbGF0ZSIsIm1vZHVsZV9nZXRzc2xfRG9tYWluTmFtZUVtcHR5IiwiaW5pdGlhbGl6ZSIsImNoZWNrYm94IiwiZHJvcGRvd24iLCJvbkNoYW5nZSIsIm9uQ2hhbmdlQ2hhbGxlbmdlVHlwZSIsImZ1bGxUZXh0U2VhcmNoIiwib25DaGFuZ2VEbnNQcm92aWRlciIsImNoZWNrU3RhdHVzVG9nZ2xlIiwid2luZG93IiwiYWRkRXZlbnRMaXN0ZW5lciIsImluaXRpYWxpemVGb3JtIiwiYmluZElwQWRkcmVzc1dhcm5pbmciLCJiaW5kQ2VydGlmaWNhdGVJZGVudGlmaWVyQ29udHJvbHMiLCJtb2R1bGVHZXRTU0xTdGF0dXNMb29wV29ya2VyIiwiJHJlc3VsdEJsb2NrIiwiaGlkZSIsImN1cnJlbnRDaGFsbGVuZ2UiLCJyZXN0b3JlU2F2ZWRDcmVkZW50aWFscyIsInBhcnNlSWRlbnRpZmllcnMiLCJ2YWx1ZSIsIlN0cmluZyIsInNwbGl0IiwiZmlsdGVyIiwiaXRlbSIsImlzSXBBZGRyZXNzIiwiYWRkcmVzcyIsInRyaW0iLCJpcHY0UGFydHMiLCJsZW5ndGgiLCJldmVyeSIsInBhcnQiLCJ0ZXN0IiwiTnVtYmVyIiwiaGFzT3BlbmluZ0JyYWNrZXQiLCJzdGFydHNXaXRoIiwiaGFzQ2xvc2luZ0JyYWNrZXQiLCJlbmRzV2l0aCIsImlwdjYiLCJzbGljZSIsImluY2x1ZGVzIiwiVVJMIiwiZSIsImlzUHVibGljSXBBZGRyZXNzIiwicmVwbGFjZSIsIm1hcCIsImEiLCJiIiwiYyIsImNhbm9uaWNhbCIsImhvc3RuYW1lIiwiZmlyc3QiLCJzZWNvbmQiLCJwYXJzZUludCIsInVwZGF0ZUlwQWRkcmVzc1dhcm5pbmciLCJ2YWwiLCJzb21lIiwic2hvdyIsIm9uIiwidXBkYXRlQ2VydGlmaWNhdGVJZGVudGlmaWVyQ29udHJvbHMiLCJwcmltYXJ5IiwicHJpbWFyeUlzSXAiLCJjYW5JbmNsdWRlSXAiLCJpcyIsInByb3AiLCJpbmNsdWRlSXAiLCJzdWdnZXN0ZWRQdWJsaWNJcCIsInRvZ2dsZSIsImNsb3Nlc3QiLCJ0b2dnbGVDbGFzcyIsInVwZGF0ZU11bHRpcGxlRG9tYWluc1dhcm5pbmciLCJkb21haW5zIiwiaXNIdHRwIiwidmFsaWRhdGVQdWJsaWNJcEFkZHJlc3MiLCJhZGRyZXNzZXMiLCJVc2VyTWVzc2FnZSIsInNob3dFcnJvciIsIm1vZHVsZV9nZXRzc2xfUHVibGljSXBBZGRyZXNzSW52YWxpZCIsImFkZENsYXNzIiwiY3VycmVudFByb3ZpZGVyIiwiJGNvbnRhaW5lciIsImVtcHR5IiwiZG5zUHJvdmlkZXJzTWV0YSIsInByb3ZpZGVyIiwiZmluZCIsInAiLCJpZCIsImZpZWxkcyIsInNhdmVkQ3JlZHMiLCJlbmNvZGVkVmFsIiwiZGVjb2RlZCIsImF0b2IiLCJKU09OIiwicGFyc2UiLCJmb3JFYWNoIiwiZmllbGQiLCJoYXNTYXZlZCIsIkJvb2xlYW4iLCJ2YXIiLCJkaXNwbGF5VmFsdWUiLCJtYXNrZWRBdHRyIiwiaHRtbCIsImxhYmVsIiwiZXNjYXBlSHRtbCIsImFwcGVuZCIsInJlbW92ZUF0dHIiLCJyZW1vdmVDbGFzcyIsImNvbGxlY3REbnNDcmVkZW50aWFscyIsImNoYWxsZW5nZVR5cGUiLCJjcmVkcyIsImVhY2giLCJ2YXJOYW1lIiwiZGF0YSIsImJ0b2EiLCJzdHJpbmdpZnkiLCJ0ZXh0IiwibSIsImdldFNzbCIsImFwaSIsInVybCIsIkNvbmZpZyIsInBieFVybCIsIm1ldGhvZCIsImJlZm9yZVhIUiIsInhociIsInNldFJlcXVlc3RIZWFkZXIiLCJjaGFubmVsSWQiLCJiZWZvcmVTZW5kIiwic2V0dGluZ3MiLCJlZGl0b3IiLCJnZXRTZXNzaW9uIiwic2V0VmFsdWUiLCJtb2R1bGVfZ2V0c3NsX0dldFNTTFByb2Nlc3NpbmciLCJzdWNjZXNzVGVzdCIsIlBieEFwaSIsIm9uU3VjY2VzcyIsInJlc3BvbnNlIiwic2NoZWR1bGVCdXR0b25VbmxvY2siLCJvbkZhaWx1cmUiLCJzaG93TXVsdGlTdHJpbmciLCJtZXNzYWdlIiwiYnV0dG9uVW5sb2NrVGltZXIiLCJjbGVhclRpbWVvdXQiLCJzZXRUaW1lb3V0IiwidW5sb2NrQnV0dG9uIiwidmFsaWRhdGVEbnNGaWVsZHMiLCJtb2R1bGVfZ2V0c3NsX0Ruc1Byb3ZpZGVyRW1wdHkiLCJoYXNFbXB0eSIsIiRmaWVsZCIsImlzTWFza2VkIiwibW9kdWxlX2dldHNzbF9EbnNDcmVkZW50aWFsc0VtcHR5IiwiY2JCZWZvcmVTZW5kRm9ybSIsInJlc3VsdCIsImZvcm0iLCJjYkFmdGVyU2VuZEZvcm0iLCJGb3JtIiwiY2hlY2tTdWNjZXNzIiwiZ2xvYmFsUm9vdFVybCIsImVuYWJsZURpcnJpdHkiLCJkb2N1bWVudCIsInJlYWR5Il0sInNvdXJjZXMiOlsic3JjL21vZHVsZS1nZXQtc3NsLWluZGV4LmpzIl0sInNvdXJjZXNDb250ZW50IjpbIi8qIGdsb2JhbCBnbG9iYWxSb290VXJsLCBnbG9iYWxUcmFuc2xhdGUsIEZvcm0sIENvbmZpZywgUGJ4QXBpLCBkbnNQcm92aWRlcnNNZXRhLCBzdWdnZXN0ZWRQdWJsaWNJcCAqL1xuXG4vLyBDb25zdGFudHMgcmVsYXRlZCB0byB0aGUgZm9ybSBhbmQgbW9kdWxlXG5jb25zdCBpZFVybCAgICAgPSAnbW9kdWxlLWdldC1zc2wnOyAgICAgICAgICAgICAgLy8gQVBJIGVuZHBvaW50IGZvciBTU0wgbW9kdWxlXG5jb25zdCBpZEZvcm0gICAgPSAnbW9kdWxlLWdldC1zc2wtZm9ybSc7ICAgICAgICAgLy8gRm9ybSBlbGVtZW50IElEIGZvciBTU0wgbW9kdWxlXG5jb25zdCBjbGFzc05hbWUgPSAnTW9kdWxlR2V0U3NsJzsgICAgICAgICAgICAgICAgLy8gQ2xhc3MgbmFtZSBmb3IgdGhpcyBtb2R1bGVcblxuLy8gTWFpbiBNb2R1bGVHZXRTc2wgY2xhc3MgZGVmaW5pdGlvblxuY29uc3QgTW9kdWxlR2V0U3NsID0ge1xuXHQvLyBDYWNoZSBjb21tb25seSB1c2VkIGpRdWVyeSBvYmplY3RzXG5cdCRmb3JtT2JqOiAkKCcjJyArIGlkRm9ybSksXG5cdCRjaGVja0JveGVzOiAkKCcjJyArIGlkRm9ybSArICcgLnVpLmNoZWNrYm94JyksXG5cdCRkaXNhYmlsaXR5RmllbGRzOiAkKCcjJyArIGlkRm9ybSArICcgLmRpc2FiaWxpdHknKSxcblx0JHN0YXR1c1RvZ2dsZTogJCgnI21vZHVsZS1zdGF0dXMtdG9nZ2xlJyksXG5cdCRzdWJtaXRCdXR0b246ICQoJyNzdWJtaXRidXR0b24nKSxcblx0JG1vZHVsZVN0YXR1czogJCgnI3N0YXR1cycpLFxuXHQkZG9tYWluTmFtZTogJCgnI2RvbWFpbk5hbWUnKSxcblx0JGluY2x1ZGVJcEFkZHJlc3M6ICQoJyNpbmNsdWRlSXBBZGRyZXNzJyksXG5cdCRpbmNsdWRlSXBBZGRyZXNzRmllbGQ6ICQoJyNpbmNsdWRlLWlwLWFkZHJlc3MtZmllbGQnKSxcblx0JGluY2x1ZGVJcEFkZHJlc3NDaGVja2JveDogJCgnI2luY2x1ZGUtaXAtYWRkcmVzcy1jaGVja2JveCcpLFxuXHQkcHVibGljSXBBZGRyZXNzOiAkKCcjcHVibGljSXBBZGRyZXNzJyksXG5cdCRwdWJsaWNJcEFkZHJlc3NTZXR0aW5nczogJCgnI3B1YmxpYy1pcC1hZGRyZXNzLXNldHRpbmdzJyksXG5cdCRhdXRvVXBkYXRlOiAkKCcjYXV0b1VwZGF0ZScpLFxuXHQkYXV0b1VwZGF0ZUNoZWNrYm94OiAkKCcjYXV0by11cGRhdGUtY2hlY2tib3gnKSxcblx0JGNoYWxsZW5nZVR5cGU6ICQoJyNjaGFsbGVuZ2VUeXBlJyksXG5cdCRkbnNQcm92aWRlcjogJCgnI2Ruc1Byb3ZpZGVyJyksXG5cdCRodHRwQ2hhbGxlbmdlSW5mbzogJCgnI2h0dHAtY2hhbGxlbmdlLWluZm8nKSxcblx0JGRuc1NldHRpbmdzQmxvY2s6ICQoJyNkbnMtc2V0dGluZ3MtYmxvY2snKSxcblx0JGRuc0NyZWRlbnRpYWxzRmllbGRzOiAkKCcjZG5zLWNyZWRlbnRpYWxzLWZpZWxkcycpLFxuXHQkZG5zQ3JlZGVudGlhbHNJbnB1dDogJCgnaW5wdXRbbmFtZT1cImRuc0NyZWRlbnRpYWxzXCJdJyksXG5cdCRpcEFkZHJlc3NXYXJuaW5nOiAkKCcjaXAtYWRkcmVzcy1jZXJ0aWZpY2F0ZS13YXJuaW5nJyksXG5cdCRtdWx0aXBsZURvbWFpbnNXYXJuaW5nOiAkKCcjbXVsdGlwbGUtZG9tYWlucy1odHRwLXdhcm5pbmcnKSxcblxuXHQvLyBWYWxpZGF0aW9uIHJ1bGVzIGZvciB0aGUgZm9ybVxuXHR2YWxpZGF0ZVJ1bGVzOiB7XG5cdFx0ZG9tYWluTmFtZToge1xuXHRcdFx0aWRlbnRpZmllcjogJ2RvbWFpbk5hbWUnLFxuXHRcdFx0cnVsZXM6IFtcblx0XHRcdFx0e1xuXHRcdFx0XHRcdHR5cGU6ICdlbXB0eScsXG5cdFx0XHRcdFx0cHJvbXB0OiBnbG9iYWxUcmFuc2xhdGUubW9kdWxlX2dldHNzbF9Eb21haW5OYW1lRW1wdHksXG5cdFx0XHRcdH0sXG5cdFx0XHRdLFxuXHRcdH0sXG5cdH0sXG5cblx0LyoqXG5cdCAqIEluaXRpYWxpemUgdGhlIG1vZHVsZSwgYmluZCBldmVudCBsaXN0ZW5lcnMsIGFuZCBzZXR1cCB0aGUgZm9ybS5cblx0ICovXG5cdGluaXRpYWxpemUoKSB7XG5cdFx0Ly8gSW5pdGlhbGl6ZSBTZW1hbnRpYyBVSSBjaGVja2JveGVzXG5cdFx0dGhpcy4kY2hlY2tCb3hlcy5jaGVja2JveCgpO1xuXG5cdFx0Ly8gSW5pdGlhbGl6ZSBkcm9wZG93bnNcblx0XHR0aGlzLiRjaGFsbGVuZ2VUeXBlLmRyb3Bkb3duKHtcblx0XHRcdG9uQ2hhbmdlOiBNb2R1bGVHZXRTc2wub25DaGFuZ2VDaGFsbGVuZ2VUeXBlLFxuXHRcdH0pO1xuXHRcdHRoaXMuJGRuc1Byb3ZpZGVyLmRyb3Bkb3duKHtcblx0XHRcdGZ1bGxUZXh0U2VhcmNoOiB0cnVlLFxuXHRcdFx0b25DaGFuZ2U6IE1vZHVsZUdldFNzbC5vbkNoYW5nZURuc1Byb3ZpZGVyLFxuXHRcdH0pO1xuXG5cdFx0Ly8gQ2hlY2sgYW5kIHNldCBtb2R1bGUgc3RhdHVzIG9uIGxvYWQgYW5kIHdoZW4gdGhlIHN0YXR1cyBjaGFuZ2VzXG5cdFx0dGhpcy5jaGVja1N0YXR1c1RvZ2dsZSgpO1xuXHRcdHdpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdNb2R1bGVTdGF0dXNDaGFuZ2VkJywgdGhpcy5jaGVja1N0YXR1c1RvZ2dsZSk7XG5cblx0XHQvLyBJbml0aWFsaXplIGZvcm0gd2l0aCB2YWxpZGF0aW9uIGFuZCBzdWJtaXQgaGFuZGxlcnNcblx0XHR0aGlzLmluaXRpYWxpemVGb3JtKCk7XG5cdFx0dGhpcy5iaW5kSXBBZGRyZXNzV2FybmluZygpO1xuXHRcdHRoaXMuYmluZENlcnRpZmljYXRlSWRlbnRpZmllckNvbnRyb2xzKCk7XG5cblx0XHRtb2R1bGVHZXRTU0xTdGF0dXNMb29wV29ya2VyLiRyZXN1bHRCbG9jay5oaWRlKCk7XG5cblx0XHQvLyBSZXN0b3JlIHNhdmVkIHN0YXRlXG5cdFx0Y29uc3QgY3VycmVudENoYWxsZW5nZSA9IHRoaXMuJGNoYWxsZW5nZVR5cGUuZHJvcGRvd24oJ2dldCB2YWx1ZScpIHx8ICdodHRwJztcblx0XHR0aGlzLm9uQ2hhbmdlQ2hhbGxlbmdlVHlwZShjdXJyZW50Q2hhbGxlbmdlKTtcblx0XHR0aGlzLnJlc3RvcmVTYXZlZENyZWRlbnRpYWxzKCk7XG5cdH0sXG5cblx0LyoqXG5cdCAqIFNwbGl0IGEgbGlzdCBvZiBkb21haW5zIG9yIElQIGFkZHJlc3NlcyB0aGUgc2FtZSB3YXkgdGhlIHNlcnZlciBkb2VzLlxuXHQgKiBAcGFyYW0ge3N0cmluZ30gdmFsdWVcblx0ICogQHJldHVybnMge3N0cmluZ1tdfVxuXHQgKi9cblx0cGFyc2VJZGVudGlmaWVycyh2YWx1ZSkge1xuXHRcdHJldHVybiBTdHJpbmcodmFsdWUgfHwgJycpLnNwbGl0KC9bXFxzLDtdKy8pLmZpbHRlcihpdGVtID0+IGl0ZW0gIT09ICcnKTtcblx0fSxcblxuXHQvKipcblx0ICogQ2hlY2sgd2hldGhlciBhIHZhbHVlIGlzIGEgdmFsaWQgSVB2NCBvciBJUHY2IGFkZHJlc3MuXG5cdCAqIEBwYXJhbSB7c3RyaW5nfSB2YWx1ZVxuXHQgKiBAcmV0dXJucyB7Ym9vbGVhbn1cblx0ICovXG5cdGlzSXBBZGRyZXNzKHZhbHVlKSB7XG5cdFx0Y29uc3QgYWRkcmVzcyA9IFN0cmluZyh2YWx1ZSB8fCAnJykudHJpbSgpO1xuXHRcdGNvbnN0IGlwdjRQYXJ0cyA9IGFkZHJlc3Muc3BsaXQoJy4nKTtcblx0XHRpZiAoaXB2NFBhcnRzLmxlbmd0aCA9PT0gNCkge1xuXHRcdFx0cmV0dXJuIGlwdjRQYXJ0cy5ldmVyeShwYXJ0ID0+IC9eXFxkezEsM30kLy50ZXN0KHBhcnQpXG5cdFx0XHRcdCYmIE51bWJlcihwYXJ0KSA8PSAyNTVcblx0XHRcdFx0JiYgKHBhcnQgPT09ICcwJyB8fCBwYXJ0WzBdICE9PSAnMCcpKTtcblx0XHR9XG5cblx0XHRjb25zdCBoYXNPcGVuaW5nQnJhY2tldCA9IGFkZHJlc3Muc3RhcnRzV2l0aCgnWycpO1xuXHRcdGNvbnN0IGhhc0Nsb3NpbmdCcmFja2V0ID0gYWRkcmVzcy5lbmRzV2l0aCgnXScpO1xuXHRcdGlmIChoYXNPcGVuaW5nQnJhY2tldCAhPT0gaGFzQ2xvc2luZ0JyYWNrZXQpIHJldHVybiBmYWxzZTtcblx0XHRjb25zdCBpcHY2ID0gaGFzT3BlbmluZ0JyYWNrZXQgPyBhZGRyZXNzLnNsaWNlKDEsIC0xKSA6IGFkZHJlc3M7XG5cdFx0aWYgKCFpcHY2LmluY2x1ZGVzKCc6JykgfHwgL1xccy8udGVzdChpcHY2KSkgcmV0dXJuIGZhbHNlO1xuXHRcdHRyeSB7XG5cdFx0XHRuZXcgVVJMKGBodHRwOi8vWyR7aXB2Nn1dL2ApO1xuXHRcdFx0cmV0dXJuIHRydWU7XG5cdFx0fSBjYXRjaCAoZSkge1xuXHRcdFx0cmV0dXJuIGZhbHNlO1xuXHRcdH1cblx0fSxcblxuXHQvKiogUmV0dXJuIHRydWUgb25seSBmb3IgYSBwdWJsaWNseSByb3V0YWJsZSBJUHY0IG9yIElQdjYgYWRkcmVzcy4gKi9cblx0aXNQdWJsaWNJcEFkZHJlc3ModmFsdWUpIHtcblx0XHRpZiAoIXRoaXMuaXNJcEFkZHJlc3ModmFsdWUpKSByZXR1cm4gZmFsc2U7XG5cdFx0Y29uc3QgYWRkcmVzcyA9IFN0cmluZyh2YWx1ZSB8fCAnJykudHJpbSgpLnJlcGxhY2UoL15cXFt8XFxdJC9nLCAnJyk7XG5cdFx0Y29uc3QgaXB2NFBhcnRzID0gYWRkcmVzcy5zcGxpdCgnLicpLm1hcChOdW1iZXIpO1xuXHRcdGlmIChpcHY0UGFydHMubGVuZ3RoID09PSA0ICYmICFhZGRyZXNzLmluY2x1ZGVzKCc6JykpIHtcblx0XHRcdGNvbnN0IFthLCBiLCBjXSA9IGlwdjRQYXJ0cztcblx0XHRcdHJldHVybiAhKGEgPT09IDAgfHwgYSA9PT0gMTAgfHwgYSA9PT0gMTI3IHx8IGEgPj0gMjI0XG5cdFx0XHRcdHx8IChhID09PSAxMDAgJiYgYiA+PSA2NCAmJiBiIDw9IDEyNylcblx0XHRcdFx0fHwgKGEgPT09IDE2OSAmJiBiID09PSAyNTQpXG5cdFx0XHRcdHx8IChhID09PSAxNzIgJiYgYiA+PSAxNiAmJiBiIDw9IDMxKVxuXHRcdFx0XHR8fCAoYSA9PT0gMTkyICYmIGIgPT09IDAgJiYgKGMgPT09IDAgfHwgYyA9PT0gMikpXG5cdFx0XHRcdHx8IChhID09PSAxOTIgJiYgYiA9PT0gMTY4KVxuXHRcdFx0XHR8fCAoYSA9PT0gMTk4ICYmIChiID09PSAxOCB8fCBiID09PSAxOSkpXG5cdFx0XHRcdHx8IChhID09PSAxOTggJiYgYiA9PT0gNTEgJiYgYyA9PT0gMTAwKVxuXHRcdFx0XHR8fCAoYSA9PT0gMjAzICYmIGIgPT09IDAgJiYgYyA9PT0gMTEzKSk7XG5cdFx0fVxuXG5cdFx0Ly8gVVJMIHJldHVybnMgdGhlIGNhbm9uaWNhbCBmb3JtLCBzbyBkaWZmZXJlbnQgbm90YXRpb25zIG9mIG9uZSBhZGRyZXNzIGFyZSB0cmVhdGVkIGVxdWFsbHlcblx0XHRjb25zdCBjYW5vbmljYWwgPSBuZXcgVVJMKGBodHRwOi8vWyR7YWRkcmVzc31dL2ApLmhvc3RuYW1lLnNsaWNlKDEsIC0xKTtcblx0XHRpZiAoY2Fub25pY2FsLnN0YXJ0c1dpdGgoJzo6JykpIHJldHVybiBmYWxzZTtcblx0XHRjb25zdCBbZmlyc3QsIHNlY29uZF0gPSBjYW5vbmljYWwuc3BsaXQoJzonKS5tYXAocGFydCA9PiBwYXJzZUludChwYXJ0IHx8ICcwJywgMTYpKTtcblx0XHRyZXR1cm4gISgoZmlyc3QgPj0gMHhmYzAwICYmIGZpcnN0IDw9IDB4ZmRmZikgLy8gZmMwMDo6Lzdcblx0XHRcdHx8IGZpcnN0ID49IDB4ZmU4MCAvLyBmZTgwOjovMTAsIGZlYzA6Oi8xMCwgZmYwMDo6Lzhcblx0XHRcdHx8IChmaXJzdCA9PT0gMHgxMDAgJiYgL14xMDA6OlteOl0qKDpbXjpdKil7MCwzfSQvLnRlc3QoY2Fub25pY2FsKSkgLy8gMTAwOjovNjRcblx0XHRcdHx8IChmaXJzdCA9PT0gMHgyMDAxICYmIHNlY29uZCA9PT0gMHhkYjgpIC8vIDIwMDE6ZGI4OjovMzJcblx0XHRcdHx8IChmaXJzdCA9PT0gMHgzZmZmICYmIHNlY29uZCA8PSAweGZmZikpOyAvLyAzZmZmOjovMjBcblx0fSxcblxuXHQvKiogVXBkYXRlIHdhcm5pbmcgdmlzaWJpbGl0eSB3aGVuIHRoZSBjb25maWd1cmVkIGFkZHJlc3MgY2hhbmdlcy4gKi9cblx0dXBkYXRlSXBBZGRyZXNzV2FybmluZygpIHtcblx0XHRpZiAodGhpcy5wYXJzZUlkZW50aWZpZXJzKHRoaXMuJGRvbWFpbk5hbWUudmFsKCkpLnNvbWUoaXRlbSA9PiB0aGlzLmlzSXBBZGRyZXNzKGl0ZW0pKSkge1xuXHRcdFx0dGhpcy4kaXBBZGRyZXNzV2FybmluZy5zaG93KCk7XG5cdFx0fSBlbHNlIHtcblx0XHRcdHRoaXMuJGlwQWRkcmVzc1dhcm5pbmcuaGlkZSgpO1xuXHRcdH1cblx0fSxcblxuXHQvKiogQmluZCByZWFjdGl2ZSBJUCB3YXJuaW5nIGJlaGF2aW9yIGFuZCBpbml0aWFsaXplIGl0cyBzdGF0ZS4gKi9cblx0YmluZElwQWRkcmVzc1dhcm5pbmcoKSB7XG5cdFx0dGhpcy4kZG9tYWluTmFtZS5vbignaW5wdXQnLCAoKSA9PiB0aGlzLnVwZGF0ZUlwQWRkcmVzc1dhcm5pbmcoKSk7XG5cdFx0dGhpcy51cGRhdGVJcEFkZHJlc3NXYXJuaW5nKCk7XG5cdH0sXG5cblx0LyoqIEFwcGx5IHZpc2liaWxpdHkgYW5kIGNvbXBhdGliaWxpdHkgcnVsZXMgZm9yIGRvbWFpbi9JUCBjZXJ0aWZpY2F0ZSBpZGVudGlmaWVycy4gKi9cblx0dXBkYXRlQ2VydGlmaWNhdGVJZGVudGlmaWVyQ29udHJvbHMoKSB7XG5cdFx0Y29uc3QgcHJpbWFyeSA9IHRoaXMucGFyc2VJZGVudGlmaWVycyh0aGlzLiRkb21haW5OYW1lLnZhbCgpKTtcblx0XHRjb25zdCBwcmltYXJ5SXNJcCA9IHByaW1hcnkuc29tZShpdGVtID0+IHRoaXMuaXNJcEFkZHJlc3MoaXRlbSkpO1xuXHRcdGNvbnN0IGNhbkluY2x1ZGVJcCA9IHByaW1hcnkubGVuZ3RoID4gMCAmJiAhcHJpbWFyeUlzSXA7XG5cdFx0aWYgKHByaW1hcnlJc0lwICYmIHRoaXMuJGluY2x1ZGVJcEFkZHJlc3MuaXMoJzpjaGVja2VkJykpIHtcblx0XHRcdHRoaXMuJGluY2x1ZGVJcEFkZHJlc3MucHJvcCgnY2hlY2tlZCcsIGZhbHNlKTtcblx0XHRcdHRoaXMuJGluY2x1ZGVJcEFkZHJlc3NDaGVja2JveC5jaGVja2JveCgndW5jaGVjaycpO1xuXHRcdH1cblx0XHRjb25zdCBpbmNsdWRlSXAgPSBjYW5JbmNsdWRlSXAgJiYgdGhpcy4kaW5jbHVkZUlwQWRkcmVzcy5pcygnOmNoZWNrZWQnKTtcblx0XHRpZiAoaW5jbHVkZUlwICYmICFTdHJpbmcodGhpcy4kcHVibGljSXBBZGRyZXNzLnZhbCgpIHx8ICcnKS50cmltKClcblx0XHRcdCYmIHR5cGVvZiBzdWdnZXN0ZWRQdWJsaWNJcCA9PT0gJ3N0cmluZycgJiYgdGhpcy5pc1B1YmxpY0lwQWRkcmVzcyhzdWdnZXN0ZWRQdWJsaWNJcCkpIHtcblx0XHRcdHRoaXMuJHB1YmxpY0lwQWRkcmVzcy52YWwoc3VnZ2VzdGVkUHVibGljSXApO1xuXHRcdH1cblxuXHRcdHRoaXMuJGluY2x1ZGVJcEFkZHJlc3NGaWVsZC50b2dnbGUoY2FuSW5jbHVkZUlwKTtcblx0XHR0aGlzLiRwdWJsaWNJcEFkZHJlc3NTZXR0aW5ncy50b2dnbGUoaW5jbHVkZUlwKTtcblxuXHRcdC8vIFNlbWFudGljIFVJIGRyb3Bkb3duIGhhcyBubyBhY3Rpb24gdG8gZGlzYWJsZSBpdFxuXHRcdHRoaXMuJGNoYWxsZW5nZVR5cGUuY2xvc2VzdCgnLnVpLmRyb3Bkb3duJykudG9nZ2xlQ2xhc3MoJ2Rpc2FibGVkJywgcHJpbWFyeUlzSXAgfHwgaW5jbHVkZUlwKTtcblx0XHRpZiAocHJpbWFyeUlzSXAgfHwgaW5jbHVkZUlwKSB7XG5cdFx0XHR0aGlzLiRjaGFsbGVuZ2VUeXBlLmRyb3Bkb3duKCdzZXQgc2VsZWN0ZWQnLCAnaHR0cCcpO1xuXHRcdFx0dGhpcy4kYXV0b1VwZGF0ZS5wcm9wKCdjaGVja2VkJywgdHJ1ZSkucHJvcCgnZGlzYWJsZWQnLCB0cnVlKTtcblx0XHRcdHRoaXMuJGF1dG9VcGRhdGVDaGVja2JveC5jaGVja2JveCgnY2hlY2snKS5jaGVja2JveCgnc2V0IGRpc2FibGVkJyk7XG5cdFx0fSBlbHNlIHtcblx0XHRcdHRoaXMuJGF1dG9VcGRhdGUucHJvcCgnZGlzYWJsZWQnLCBmYWxzZSk7XG5cdFx0XHR0aGlzLiRhdXRvVXBkYXRlQ2hlY2tib3guY2hlY2tib3goJ3NldCBlbmFibGVkJyk7XG5cdFx0fVxuXHRcdHRoaXMudXBkYXRlTXVsdGlwbGVEb21haW5zV2FybmluZygpO1xuXHR9LFxuXG5cdC8qKiBXYXJuIHRoYXQgSFRUUC0wMSBuZWVkcyBldmVyeSBkb21haW4gb2YgdGhlIGxpc3QgdG8gYmUgcmVhY2hhYmxlIGZyb20gdGhlIGludGVybmV0LiAqL1xuXHR1cGRhdGVNdWx0aXBsZURvbWFpbnNXYXJuaW5nKCkge1xuXHRcdGNvbnN0IGRvbWFpbnMgPSB0aGlzLnBhcnNlSWRlbnRpZmllcnModGhpcy4kZG9tYWluTmFtZS52YWwoKSlcblx0XHRcdC5maWx0ZXIoaXRlbSA9PiAhdGhpcy5pc0lwQWRkcmVzcyhpdGVtKSk7XG5cdFx0Y29uc3QgaXNIdHRwID0gdGhpcy4kY2hhbGxlbmdlVHlwZS5kcm9wZG93bignZ2V0IHZhbHVlJykgIT09ICdkbnMnO1xuXHRcdHRoaXMuJG11bHRpcGxlRG9tYWluc1dhcm5pbmcudG9nZ2xlKGlzSHR0cCAmJiBkb21haW5zLmxlbmd0aCA+IDEpO1xuXHR9LFxuXG5cdC8qKiBCaW5kIGNoYW5nZXMgYWZmZWN0aW5nIHRoZSByZXF1ZXN0ZWQgY2VydGlmaWNhdGUgaWRlbnRpZmllciBsaXN0LiAqL1xuXHRiaW5kQ2VydGlmaWNhdGVJZGVudGlmaWVyQ29udHJvbHMoKSB7XG5cdFx0dGhpcy4kZG9tYWluTmFtZS5vbignaW5wdXQnLCAoKSA9PiB0aGlzLnVwZGF0ZUNlcnRpZmljYXRlSWRlbnRpZmllckNvbnRyb2xzKCkpO1xuXHRcdHRoaXMuJGluY2x1ZGVJcEFkZHJlc3NDaGVja2JveC5jaGVja2JveCh7XG5cdFx0XHRvbkNoYW5nZTogKCkgPT4gdGhpcy51cGRhdGVDZXJ0aWZpY2F0ZUlkZW50aWZpZXJDb250cm9scygpLFxuXHRcdH0pO1xuXHRcdHRoaXMudXBkYXRlQ2VydGlmaWNhdGVJZGVudGlmaWVyQ29udHJvbHMoKTtcblx0fSxcblxuXHQvKiogVmFsaWRhdGUgdGhlIG9wdGlvbmFsIGFkZGl0aW9uYWwgcHVibGljIElQIGFkZHJlc3MuICovXG5cdHZhbGlkYXRlUHVibGljSXBBZGRyZXNzKCkge1xuXHRcdGNvbnN0IHByaW1hcnlJc0lwID0gdGhpcy5wYXJzZUlkZW50aWZpZXJzKHRoaXMuJGRvbWFpbk5hbWUudmFsKCkpXG5cdFx0XHQuc29tZShpdGVtID0+IHRoaXMuaXNJcEFkZHJlc3MoaXRlbSkpO1xuXHRcdGlmIChwcmltYXJ5SXNJcCB8fCAhdGhpcy4kaW5jbHVkZUlwQWRkcmVzcy5pcygnOmNoZWNrZWQnKSkgcmV0dXJuIHRydWU7XG5cdFx0Y29uc3QgYWRkcmVzc2VzID0gdGhpcy5wYXJzZUlkZW50aWZpZXJzKHRoaXMuJHB1YmxpY0lwQWRkcmVzcy52YWwoKSk7XG5cdFx0aWYgKGFkZHJlc3Nlcy5sZW5ndGggPiAwICYmIGFkZHJlc3Nlcy5ldmVyeShpdGVtID0+IHRoaXMuaXNQdWJsaWNJcEFkZHJlc3MoaXRlbSkpKSByZXR1cm4gdHJ1ZTtcblx0XHRVc2VyTWVzc2FnZS5zaG93RXJyb3IoZ2xvYmFsVHJhbnNsYXRlLm1vZHVsZV9nZXRzc2xfUHVibGljSXBBZGRyZXNzSW52YWxpZCk7XG5cdFx0dGhpcy4kcHVibGljSXBBZGRyZXNzLmNsb3Nlc3QoJy5maWVsZCcpLmFkZENsYXNzKCdlcnJvcicpO1xuXHRcdHJldHVybiBmYWxzZTtcblx0fSxcblxuXHQvKipcblx0ICogSGFuZGxlIGNoYWxsZW5nZSB0eXBlIGNoYW5nZTogc2hvdy9oaWRlIHJlbGV2YW50IHNlY3Rpb25zLlxuXHQgKiBAcGFyYW0ge3N0cmluZ30gdmFsdWUgLSAnaHR0cCcgb3IgJ2Rucydcblx0ICovXG5cdG9uQ2hhbmdlQ2hhbGxlbmdlVHlwZSh2YWx1ZSkge1xuXHRcdGlmICh2YWx1ZSA9PT0gJ2RucycpIHtcblx0XHRcdE1vZHVsZUdldFNzbC4kaHR0cENoYWxsZW5nZUluZm8uaGlkZSgpO1xuXHRcdFx0TW9kdWxlR2V0U3NsLiRkbnNTZXR0aW5nc0Jsb2NrLnNob3coKTtcblx0XHRcdC8vIFRyaWdnZXIgcHJvdmlkZXIgY2hhbmdlIHRvIHJlbmRlciBjcmVkZW50aWFsIGZpZWxkc1xuXHRcdFx0Y29uc3QgY3VycmVudFByb3ZpZGVyID0gTW9kdWxlR2V0U3NsLiRkbnNQcm92aWRlci5kcm9wZG93bignZ2V0IHZhbHVlJyk7XG5cdFx0XHRpZiAoY3VycmVudFByb3ZpZGVyKSB7XG5cdFx0XHRcdE1vZHVsZUdldFNzbC5vbkNoYW5nZURuc1Byb3ZpZGVyKGN1cnJlbnRQcm92aWRlcik7XG5cdFx0XHR9XG5cdFx0fSBlbHNlIHtcblx0XHRcdE1vZHVsZUdldFNzbC4kaHR0cENoYWxsZW5nZUluZm8uc2hvdygpO1xuXHRcdFx0TW9kdWxlR2V0U3NsLiRkbnNTZXR0aW5nc0Jsb2NrLmhpZGUoKTtcblx0XHR9XG5cdFx0TW9kdWxlR2V0U3NsLnVwZGF0ZU11bHRpcGxlRG9tYWluc1dhcm5pbmcoKTtcblx0fSxcblxuXHQvKipcblx0ICogSGFuZGxlIEROUyBwcm92aWRlciBjaGFuZ2U6IGR5bmFtaWNhbGx5IHJlbmRlciBjcmVkZW50aWFsIGZpZWxkcy5cblx0ICogQHBhcmFtIHtzdHJpbmd9IHZhbHVlIC0gcHJvdmlkZXIgSUQgKGUuZy4gJ2Ruc19jZicpXG5cdCAqL1xuXHRvbkNoYW5nZURuc1Byb3ZpZGVyKHZhbHVlKSB7XG5cdFx0Y29uc3QgJGNvbnRhaW5lciA9IE1vZHVsZUdldFNzbC4kZG5zQ3JlZGVudGlhbHNGaWVsZHM7XG5cdFx0JGNvbnRhaW5lci5lbXB0eSgpO1xuXG5cdFx0aWYgKCF2YWx1ZSB8fCB0eXBlb2YgZG5zUHJvdmlkZXJzTWV0YSA9PT0gJ3VuZGVmaW5lZCcpIHtcblx0XHRcdHJldHVybjtcblx0XHR9XG5cblx0XHQvLyBGaW5kIHByb3ZpZGVyIG1ldGFkYXRhXG5cdFx0Y29uc3QgcHJvdmlkZXIgPSBkbnNQcm92aWRlcnNNZXRhLmZpbmQocCA9PiBwLmlkID09PSB2YWx1ZSk7XG5cdFx0aWYgKCFwcm92aWRlciB8fCAhcHJvdmlkZXIuZmllbGRzKSB7XG5cdFx0XHRyZXR1cm47XG5cdFx0fVxuXG5cdFx0Ly8gRGVjb2RlIGV4aXN0aW5nIHNhdmVkIGNyZWRlbnRpYWxzIGZvciBwcmUtZmlsbGluZ1xuXHRcdGxldCBzYXZlZENyZWRzID0ge307XG5cdFx0Y29uc3QgZW5jb2RlZFZhbCA9IE1vZHVsZUdldFNzbC4kZG5zQ3JlZGVudGlhbHNJbnB1dC52YWwoKTtcblx0XHRpZiAoZW5jb2RlZFZhbCkge1xuXHRcdFx0dHJ5IHtcblx0XHRcdFx0Y29uc3QgZGVjb2RlZCA9IGF0b2IoZW5jb2RlZFZhbCk7XG5cdFx0XHRcdHNhdmVkQ3JlZHMgPSBKU09OLnBhcnNlKGRlY29kZWQpO1xuXHRcdFx0fSBjYXRjaCAoZSkge1xuXHRcdFx0XHQvLyBpZ25vcmUgZGVjb2RlIGVycm9yc1xuXHRcdFx0fVxuXHRcdH1cblxuXHRcdC8vIFJlbmRlciBmaWVsZHNcblx0XHRwcm92aWRlci5maWVsZHMuZm9yRWFjaChmaWVsZCA9PiB7XG5cdFx0XHRjb25zdCBoYXNTYXZlZCA9IEJvb2xlYW4oc2F2ZWRDcmVkc1tmaWVsZC52YXJdKTtcblx0XHRcdGNvbnN0IGRpc3BsYXlWYWx1ZSA9IGhhc1NhdmVkID8gJ+KAouKAouKAouKAouKAouKAouKAouKAoicgOiAnJztcblx0XHRcdGNvbnN0IG1hc2tlZEF0dHIgPSBoYXNTYXZlZCA/ICdkYXRhLW1hc2tlZD1cInRydWVcIicgOiAnJztcblx0XHRcdGNvbnN0IGh0bWwgPSBgXG5cdFx0XHRcdDxkaXYgY2xhc3M9XCJmaWVsZFwiPlxuXHRcdFx0XHRcdDxsYWJlbD4ke2ZpZWxkLmxhYmVsfTwvbGFiZWw+XG5cdFx0XHRcdFx0PGlucHV0IHR5cGU9XCJwYXNzd29yZFwiXG5cdFx0XHRcdFx0XHQgICBjbGFzcz1cImRucy1jcmVkLWlucHV0XCJcblx0XHRcdFx0XHRcdCAgIGRhdGEtdmFyPVwiJHtmaWVsZC52YXJ9XCJcblx0XHRcdFx0XHRcdCAgICR7bWFza2VkQXR0cn1cblx0XHRcdFx0XHRcdCAgIHZhbHVlPVwiJHtNb2R1bGVHZXRTc2wuZXNjYXBlSHRtbChkaXNwbGF5VmFsdWUpfVwiXG5cdFx0XHRcdFx0XHQgICBwbGFjZWhvbGRlcj1cIiR7ZmllbGQubGFiZWx9XCI+XG5cdFx0XHRcdDwvZGl2PmA7XG5cdFx0XHQkY29udGFpbmVyLmFwcGVuZChodG1sKTtcblx0XHR9KTtcblx0XHQvLyBPbiBmb2N1czogY2xlYXIgbWFzayBzbyB1c2VyIGNhbiBlbnRlciBuZXcgdmFsdWVcblx0XHQkY29udGFpbmVyLm9uKCdmb2N1cycsICcuZG5zLWNyZWQtaW5wdXRbZGF0YS1tYXNrZWRdJywgZnVuY3Rpb24gKCkge1xuXHRcdFx0JCh0aGlzKS52YWwoJycpLnJlbW92ZUF0dHIoJ2RhdGEtbWFza2VkJyk7XG5cdFx0fSk7XG5cdFx0Ly8gQ2xlYXIgZXJyb3IgaGlnaGxpZ2h0IHdoZW4gdXNlciBzdGFydHMgdHlwaW5nXG5cdFx0JGNvbnRhaW5lci5vbignaW5wdXQnLCAnLmRucy1jcmVkLWlucHV0JywgZnVuY3Rpb24gKCkge1xuXHRcdFx0JCh0aGlzKS5jbG9zZXN0KCcuZmllbGQnKS5yZW1vdmVDbGFzcygnZXJyb3InKTtcblx0XHR9KTtcblx0fSxcblxuXHQvKipcblx0ICogQ29sbGVjdCBETlMgY3JlZGVudGlhbCBmaWVsZCB2YWx1ZXMgaW50byBiYXNlNjQgSlNPTiBhbmQgd3JpdGUgdG8gaGlkZGVuIGlucHV0LlxuXHQgKiBNYXNrZWQgZmllbGRzICh1bmNoYW5nZWQpIGFyZSByZXN0b3JlZCBmcm9tIHRoZSBwcmV2aW91c2x5IHNhdmVkIGNyZWRlbnRpYWxzLlxuXHQgKi9cblx0Y29sbGVjdERuc0NyZWRlbnRpYWxzKCkge1xuXHRcdGNvbnN0IGNoYWxsZW5nZVR5cGUgPSBNb2R1bGVHZXRTc2wuJGNoYWxsZW5nZVR5cGUuZHJvcGRvd24oJ2dldCB2YWx1ZScpO1xuXHRcdGlmIChjaGFsbGVuZ2VUeXBlICE9PSAnZG5zJykge1xuXHRcdFx0cmV0dXJuO1xuXHRcdH1cblx0XHQvLyBEZWNvZGUgY3VycmVudGx5IHN0b3JlZCBjcmVkZW50aWFscyAoc291cmNlIG9mIHRydXRoIGZvciBtYXNrZWQgZmllbGRzKVxuXHRcdGxldCBzYXZlZENyZWRzID0ge307XG5cdFx0Y29uc3QgZW5jb2RlZFZhbCA9IE1vZHVsZUdldFNzbC4kZG5zQ3JlZGVudGlhbHNJbnB1dC52YWwoKTtcblx0XHRpZiAoZW5jb2RlZFZhbCkge1xuXHRcdFx0dHJ5IHtcblx0XHRcdFx0c2F2ZWRDcmVkcyA9IEpTT04ucGFyc2UoYXRvYihlbmNvZGVkVmFsKSk7XG5cdFx0XHR9IGNhdGNoIChlKSB7XG5cdFx0XHRcdC8vIGlnbm9yZVxuXHRcdFx0fVxuXHRcdH1cblx0XHRjb25zdCBjcmVkcyA9IHt9O1xuXHRcdCQoJy5kbnMtY3JlZC1pbnB1dCcpLmVhY2goZnVuY3Rpb24gKCkge1xuXHRcdFx0Y29uc3QgdmFyTmFtZSA9ICQodGhpcykuZGF0YSgndmFyJyk7XG5cdFx0XHRpZiAoIXZhck5hbWUpIHJldHVybjtcblx0XHRcdGlmICgkKHRoaXMpLmlzKCdbZGF0YS1tYXNrZWRdJykpIHtcblx0XHRcdFx0Ly8gVXNlciBkaWRuJ3QgY2hhbmdlIHRoaXMgZmllbGQg4oCUIGtlZXAgc3RvcmVkIHZhbHVlXG5cdFx0XHRcdGlmIChzYXZlZENyZWRzW3Zhck5hbWVdKSB7XG5cdFx0XHRcdFx0Y3JlZHNbdmFyTmFtZV0gPSBzYXZlZENyZWRzW3Zhck5hbWVdO1xuXHRcdFx0XHR9XG5cdFx0XHR9IGVsc2Uge1xuXHRcdFx0XHRjb25zdCB2YWwgPSAkKHRoaXMpLnZhbCgpO1xuXHRcdFx0XHRpZiAodmFsKSB7XG5cdFx0XHRcdFx0Y3JlZHNbdmFyTmFtZV0gPSB2YWw7XG5cdFx0XHRcdH1cblx0XHRcdH1cblx0XHR9KTtcblx0XHRNb2R1bGVHZXRTc2wuJGRuc0NyZWRlbnRpYWxzSW5wdXQudmFsKGJ0b2EoSlNPTi5zdHJpbmdpZnkoY3JlZHMpKSk7XG5cdH0sXG5cblx0LyoqXG5cdCAqIFJlc3RvcmUgc2F2ZWQgY3JlZGVudGlhbHMgaW50byB0aGUgRE5TIHByb3ZpZGVyIGZpZWxkcyBvbiBwYWdlIGxvYWQuXG5cdCAqL1xuXHRyZXN0b3JlU2F2ZWRDcmVkZW50aWFscygpIHtcblx0XHRjb25zdCBjdXJyZW50UHJvdmlkZXIgPSBNb2R1bGVHZXRTc2wuJGRuc1Byb3ZpZGVyLmRyb3Bkb3duKCdnZXQgdmFsdWUnKTtcblx0XHRpZiAoY3VycmVudFByb3ZpZGVyKSB7XG5cdFx0XHRNb2R1bGVHZXRTc2wub25DaGFuZ2VEbnNQcm92aWRlcihjdXJyZW50UHJvdmlkZXIpO1xuXHRcdH1cblx0fSxcblxuXHQvKipcblx0ICogRXNjYXBlIEhUTUwgc3BlY2lhbCBjaGFyYWN0ZXJzIGZvciBzYWZlIGluc2VydGlvbiBpbnRvIGF0dHJpYnV0ZXMuXG5cdCAqIEBwYXJhbSB7c3RyaW5nfSB0ZXh0XG5cdCAqIEByZXR1cm5zIHtzdHJpbmd9XG5cdCAqL1xuXHRlc2NhcGVIdG1sKHRleHQpIHtcblx0XHRjb25zdCBtYXAgPSB7ICcmJzogJyZhbXA7JywgJzwnOiAnJmx0OycsICc+JzogJyZndDsnLCAnXCInOiAnJnF1b3Q7JywgXCInXCI6ICcmIzAzOTsnIH07XG5cdFx0cmV0dXJuIFN0cmluZyh0ZXh0KS5yZXBsYWNlKC9bJjw+XCInXS9nLCBtID0+IG1hcFttXSk7XG5cdH0sXG5cblx0LyoqXG5cdCAqIFJlcXVlc3QgYW4gU1NMIGNlcnRpZmljYXRlIGJ5IGNhbGxpbmcgdGhlIHNlcnZlci1zaWRlIEFQSS5cblx0ICovXG5cdGdldFNzbCgpIHtcblx0XHQkLmFwaSh7XG5cdFx0XHR1cmw6IGAke0NvbmZpZy5wYnhVcmx9L3BieGNvcmUvYXBpL21vZHVsZXMvJHtjbGFzc05hbWV9L2dldC1jZXJ0YCxcblx0XHRcdG9uOiAnbm93Jyxcblx0XHRcdG1ldGhvZDogJ1BPU1QnLFxuXHRcdFx0YmVmb3JlWEhSKHhocikge1xuXHRcdFx0XHR4aHIuc2V0UmVxdWVzdEhlYWRlciAoJ1gtQXN5bmMtUmVzcG9uc2UtQ2hhbm5lbC1JZCcsIG1vZHVsZUdldFNTTFN0YXR1c0xvb3BXb3JrZXIuY2hhbm5lbElkKTtcblx0XHRcdFx0eGhyLnNldFJlcXVlc3RIZWFkZXIgKCdYLVByb2Nlc3Nvci1UaW1lb3V0JywgJzEyMCcpO1xuXHRcdFx0XHRyZXR1cm4geGhyO1xuXHRcdFx0fSxcblx0XHRcdGJlZm9yZVNlbmQoc2V0dGluZ3MpIHtcblx0XHRcdFx0TW9kdWxlR2V0U3NsLiRzdWJtaXRCdXR0b24uYWRkQ2xhc3MoJ2xvYWRpbmcgZGlzYWJsZWQnKTtcblx0XHRcdFx0bW9kdWxlR2V0U1NMU3RhdHVzTG9vcFdvcmtlci4kcmVzdWx0QmxvY2suc2hvdygpO1xuXHRcdFx0XHRtb2R1bGVHZXRTU0xTdGF0dXNMb29wV29ya2VyLmVkaXRvci5nZXRTZXNzaW9uKCkuc2V0VmFsdWUoXG5cdFx0XHRcdGdsb2JhbFRyYW5zbGF0ZS5tb2R1bGVfZ2V0c3NsX0dldFNTTFByb2Nlc3NpbmcgKyAnXFxuJ1xuXHRcdFx0KTtcblx0XHRcdFx0cmV0dXJuIHNldHRpbmdzO1xuXHRcdFx0fSxcblx0XHRcdHN1Y2Nlc3NUZXN0OiBQYnhBcGkuc3VjY2Vzc1Rlc3QsXG5cdFx0XHRvblN1Y2Nlc3M6IGZ1bmN0aW9uIChyZXNwb25zZSkge1xuXHRcdFx0XHQvLyBLZWVwIGJ1dHRvbiBpbiBsb2FkaW5nIHN0YXRlIOKAlCBpdCB3aWxsIGJlIHVubG9ja2VkXG5cdFx0XHRcdC8vIGJ5IHRoZSBldmVudCB0aW1lb3V0IG9yIGZpbmFsIHN0YWdlIGV2ZW50LlxuXHRcdFx0XHRNb2R1bGVHZXRTc2wuc2NoZWR1bGVCdXR0b25VbmxvY2soKTtcblx0XHRcdH0sXG5cdFx0XHRvbkZhaWx1cmU6IGZ1bmN0aW9uKHJlc3BvbnNlKSB7XG5cdFx0XHRcdE1vZHVsZUdldFNzbC4kc3VibWl0QnV0dG9uLnJlbW92ZUNsYXNzKCdsb2FkaW5nIGRpc2FibGVkJyk7XG5cdFx0XHRcdFVzZXJNZXNzYWdlLnNob3dNdWx0aVN0cmluZyhyZXNwb25zZS5tZXNzYWdlKTtcblx0XHRcdH0sXG5cdFx0fSlcblx0fSxcblxuXHQvKipcblx0ICogVGltZXIgaGFuZGxlIGZvciB0aGUgYnV0dG9uIHVubG9jayBkZWxheS5cblx0ICogQHR5cGUge251bWJlcn1cblx0ICovXG5cdGJ1dHRvblVubG9ja1RpbWVyOiAwLFxuXG5cdC8qKlxuXHQgKiBTY2hlZHVsZXMgYnV0dG9uIHVubG9jayBhZnRlciAzMCBzZWNvbmRzIG9mIGluYWN0aXZpdHkuXG5cdCAqIEVhY2ggY2FsbCByZXNldHMgdGhlIHRpbWVyIHNvIHRoZSBidXR0b24gc3RheXMgbG9ja2VkIHdoaWxlIGV2ZW50cyBhcnJpdmUuXG5cdCAqL1xuXHRzY2hlZHVsZUJ1dHRvblVubG9jaygpIHtcblx0XHR3aW5kb3cuY2xlYXJUaW1lb3V0KE1vZHVsZUdldFNzbC5idXR0b25VbmxvY2tUaW1lcik7XG5cdFx0TW9kdWxlR2V0U3NsLmJ1dHRvblVubG9ja1RpbWVyID0gd2luZG93LnNldFRpbWVvdXQoKCkgPT4ge1xuXHRcdFx0TW9kdWxlR2V0U3NsLiRzdWJtaXRCdXR0b24ucmVtb3ZlQ2xhc3MoJ2xvYWRpbmcgZGlzYWJsZWQnKTtcblx0XHR9LCAzMDAwMCk7XG5cdH0sXG5cblx0LyoqXG5cdCAqIEltbWVkaWF0ZWx5IHVubG9ja3MgdGhlIHN1Ym1pdCBidXR0b24gKGNhbGxlZCBvbiBmaW5hbCBzdGFnZSkuXG5cdCAqL1xuXHR1bmxvY2tCdXR0b24oKSB7XG5cdFx0d2luZG93LmNsZWFyVGltZW91dChNb2R1bGVHZXRTc2wuYnV0dG9uVW5sb2NrVGltZXIpO1xuXHRcdE1vZHVsZUdldFNzbC4kc3VibWl0QnV0dG9uLnJlbW92ZUNsYXNzKCdsb2FkaW5nIGRpc2FibGVkJyk7XG5cdH0sXG5cblx0LyoqXG5cdCAqIFRvZ2dsZXMgdGhlIGZvcm0gZmllbGRzIGFuZCBzdGF0dXMgdmlzaWJpbGl0eSBiYXNlZCBvbiB0aGUgbW9kdWxlJ3Mgc3RhdHVzLlxuXHQgKi9cblx0Y2hlY2tTdGF0dXNUb2dnbGUoKSB7XG5cdFx0aWYgKE1vZHVsZUdldFNzbC4kc3RhdHVzVG9nZ2xlLmNoZWNrYm94KCdpcyBjaGVja2VkJykpIHtcblx0XHRcdE1vZHVsZUdldFNzbC4kZGlzYWJpbGl0eUZpZWxkcy5yZW1vdmVDbGFzcygnZGlzYWJsZWQnKTtcblx0XHRcdE1vZHVsZUdldFNzbC4kbW9kdWxlU3RhdHVzLnNob3coKTtcblx0XHR9IGVsc2Uge1xuXHRcdFx0TW9kdWxlR2V0U3NsLiRkaXNhYmlsaXR5RmllbGRzLmFkZENsYXNzKCdkaXNhYmxlZCcpO1xuXHRcdFx0TW9kdWxlR2V0U3NsLiRtb2R1bGVTdGF0dXMuaGlkZSgpO1xuXHRcdH1cblx0fSxcblxuXHQvKipcblx0ICogVmFsaWRhdGUgRE5TIHByb3ZpZGVyIGFuZCBjcmVkZW50aWFscyB3aGVuIEROUy0wMSBpcyBzZWxlY3RlZC5cblx0ICogUmV0dXJucyB0cnVlIGlmIHZhbGlkLCBmYWxzZSBvdGhlcndpc2UuXG5cdCAqL1xuXHR2YWxpZGF0ZURuc0ZpZWxkcygpIHtcblx0XHRpZiAoTW9kdWxlR2V0U3NsLiRjaGFsbGVuZ2VUeXBlLmRyb3Bkb3duKCdnZXQgdmFsdWUnKSAhPT0gJ2RucycpIHtcblx0XHRcdHJldHVybiB0cnVlO1xuXHRcdH1cblx0XHRpZiAoIU1vZHVsZUdldFNzbC4kZG5zUHJvdmlkZXIuZHJvcGRvd24oJ2dldCB2YWx1ZScpKSB7XG5cdFx0XHRVc2VyTWVzc2FnZS5zaG93RXJyb3IoZ2xvYmFsVHJhbnNsYXRlLm1vZHVsZV9nZXRzc2xfRG5zUHJvdmlkZXJFbXB0eSk7XG5cdFx0XHRyZXR1cm4gZmFsc2U7XG5cdFx0fVxuXHRcdGxldCBoYXNFbXB0eSA9IGZhbHNlO1xuXHRcdCQoJy5kbnMtY3JlZC1pbnB1dCcpLmVhY2goZnVuY3Rpb24gKCkge1xuXHRcdFx0Y29uc3QgJGZpZWxkID0gJCh0aGlzKS5jbG9zZXN0KCcuZmllbGQnKTtcblx0XHRcdGNvbnN0IGlzTWFza2VkID0gJCh0aGlzKS5pcygnW2RhdGEtbWFza2VkXScpO1xuXHRcdFx0aWYgKCFpc01hc2tlZCAmJiAhJCh0aGlzKS52YWwoKS50cmltKCkpIHtcblx0XHRcdFx0JGZpZWxkLmFkZENsYXNzKCdlcnJvcicpO1xuXHRcdFx0XHRoYXNFbXB0eSA9IHRydWU7XG5cdFx0XHR9IGVsc2Uge1xuXHRcdFx0XHQkZmllbGQucmVtb3ZlQ2xhc3MoJ2Vycm9yJyk7XG5cdFx0XHR9XG5cdFx0fSk7XG5cdFx0aWYgKGhhc0VtcHR5KSB7XG5cdFx0XHRVc2VyTWVzc2FnZS5zaG93RXJyb3IoZ2xvYmFsVHJhbnNsYXRlLm1vZHVsZV9nZXRzc2xfRG5zQ3JlZGVudGlhbHNFbXB0eSk7XG5cdFx0XHRyZXR1cm4gZmFsc2U7XG5cdFx0fVxuXHRcdHJldHVybiB0cnVlO1xuXHR9LFxuXG5cdC8qKlxuXHQgKiBDYWxsYmFjayBiZWZvcmUgc2VuZGluZyB0aGUgZm9ybS5cblx0ICogQHBhcmFtIHtPYmplY3R9IHNldHRpbmdzIC0gQWpheCByZXF1ZXN0IHNldHRpbmdzLlxuXHQgKiBAcmV0dXJucyB7T2JqZWN0fSBUaGUgbW9kaWZpZWQgQWpheCByZXF1ZXN0IHNldHRpbmdzLlxuXHQgKi9cblx0Y2JCZWZvcmVTZW5kRm9ybShzZXR0aW5ncykge1xuXHRcdGlmICghTW9kdWxlR2V0U3NsLnZhbGlkYXRlUHVibGljSXBBZGRyZXNzKCkpIHtcblx0XHRcdHJldHVybiBmYWxzZTtcblx0XHR9XG5cdFx0aWYgKCFNb2R1bGVHZXRTc2wudmFsaWRhdGVEbnNGaWVsZHMoKSkge1xuXHRcdFx0cmV0dXJuIGZhbHNlO1xuXHRcdH1cblx0XHRjb25zdCByZXN1bHQgPSBzZXR0aW5ncztcblx0XHQvLyBDb2xsZWN0IEROUyBjcmVkZW50aWFscyBpbnRvIGhpZGRlbiBmaWVsZCBiZWZvcmUgZm9ybSBzdWJtaXNzaW9uXG5cdFx0TW9kdWxlR2V0U3NsLmNvbGxlY3REbnNDcmVkZW50aWFscygpO1xuXHRcdHJlc3VsdC5kYXRhID0gTW9kdWxlR2V0U3NsLiRmb3JtT2JqLmZvcm0oJ2dldCB2YWx1ZXMnKTtcblx0XHRyZXR1cm4gcmVzdWx0O1xuXHR9LFxuXG5cdC8qKlxuXHQgKiBDYWxsYmFjayBmdW5jdGlvbiBhZnRlciBzZW5kaW5nIHRoZSBmb3JtLlxuXHQgKi9cblx0Y2JBZnRlclNlbmRGb3JtKHJlc3BvbnNlKSB7XG5cdFx0aWYgKEZvcm0uY2hlY2tTdWNjZXNzKHJlc3BvbnNlKSl7XG5cdFx0XHRNb2R1bGVHZXRTc2wuZ2V0U3NsKCk7XG5cdFx0fVxuXHR9LFxuXG5cblx0LyoqXG5cdCAqIEluaXRpYWxpemVzIHRoZSBmb3JtIHZhbGlkYXRpb24gYW5kIHN1Ym1pc3Npb24gbG9naWMuXG5cdCAqL1xuXHRpbml0aWFsaXplRm9ybSgpIHtcblx0XHRGb3JtLiRmb3JtT2JqID0gTW9kdWxlR2V0U3NsLiRmb3JtT2JqO1xuXHRcdEZvcm0udXJsID0gYCR7Z2xvYmFsUm9vdFVybH0ke2lkVXJsfS8ke2lkVXJsfS9zYXZlYDtcblx0XHRGb3JtLnZhbGlkYXRlUnVsZXMgPSBNb2R1bGVHZXRTc2wudmFsaWRhdGVSdWxlcztcblx0XHRGb3JtLmVuYWJsZURpcnJpdHkgPSBmYWxzZTtcblx0XHRGb3JtLmNiQWZ0ZXJTZW5kRm9ybSA9IE1vZHVsZUdldFNzbC5jYkFmdGVyU2VuZEZvcm07XG5cdFx0Rm9ybS5jYkJlZm9yZVNlbmRGb3JtID0gTW9kdWxlR2V0U3NsLmNiQmVmb3JlU2VuZEZvcm07XG5cdFx0Rm9ybS5pbml0aWFsaXplKCk7XG5cdH0sXG59O1xuXG4vLyBJbml0aWFsaXplIHRoZSBNb2R1bGVHZXRTc2wgY2xhc3Mgd2hlbiB0aGUgZG9jdW1lbnQgaXMgcmVhZHlcbiQoZG9jdW1lbnQpLnJlYWR5KCgpID0+IHtcblx0TW9kdWxlR2V0U3NsLmluaXRpYWxpemUoKTtcbn0pO1xuIl0sIm1hcHBpbmdzIjoiQUFBQTs7QUFFQTtBQUNBLE1BQU1BLEtBQUssR0FBTyxnQkFBZ0IsQ0FBQyxDQUFjO0FBQ2pELE1BQU1DLE1BQU0sR0FBTSxxQkFBcUIsQ0FBQyxDQUFTO0FBQ2pELE1BQU1DLFNBQVMsR0FBRyxjQUFjLENBQUMsQ0FBZ0I7O0FBRWpEO0FBQ0EsTUFBTUMsWUFBWSxHQUFHO0VBQ3BCO0VBQ0FDLFFBQVEsRUFBRUMsQ0FBQyxDQUFDLEdBQUcsR0FBR0osTUFBTSxDQUFDO0VBQ3pCSyxXQUFXLEVBQUVELENBQUMsQ0FBQyxHQUFHLEdBQUdKLE1BQU0sR0FBRyxlQUFlLENBQUM7RUFDOUNNLGlCQUFpQixFQUFFRixDQUFDLENBQUMsR0FBRyxHQUFHSixNQUFNLEdBQUcsY0FBYyxDQUFDO0VBQ25ETyxhQUFhLEVBQUVILENBQUMsQ0FBQyx1QkFBdUIsQ0FBQztFQUN6Q0ksYUFBYSxFQUFFSixDQUFDLENBQUMsZUFBZSxDQUFDO0VBQ2pDSyxhQUFhLEVBQUVMLENBQUMsQ0FBQyxTQUFTLENBQUM7RUFDM0JNLFdBQVcsRUFBRU4sQ0FBQyxDQUFDLGFBQWEsQ0FBQztFQUM3Qk8saUJBQWlCLEVBQUVQLENBQUMsQ0FBQyxtQkFBbUIsQ0FBQztFQUN6Q1Esc0JBQXNCLEVBQUVSLENBQUMsQ0FBQywyQkFBMkIsQ0FBQztFQUN0RFMseUJBQXlCLEVBQUVULENBQUMsQ0FBQyw4QkFBOEIsQ0FBQztFQUM1RFUsZ0JBQWdCLEVBQUVWLENBQUMsQ0FBQyxrQkFBa0IsQ0FBQztFQUN2Q1csd0JBQXdCLEVBQUVYLENBQUMsQ0FBQyw2QkFBNkIsQ0FBQztFQUMxRFksV0FBVyxFQUFFWixDQUFDLENBQUMsYUFBYSxDQUFDO0VBQzdCYSxtQkFBbUIsRUFBRWIsQ0FBQyxDQUFDLHVCQUF1QixDQUFDO0VBQy9DYyxjQUFjLEVBQUVkLENBQUMsQ0FBQyxnQkFBZ0IsQ0FBQztFQUNuQ2UsWUFBWSxFQUFFZixDQUFDLENBQUMsY0FBYyxDQUFDO0VBQy9CZ0Isa0JBQWtCLEVBQUVoQixDQUFDLENBQUMsc0JBQXNCLENBQUM7RUFDN0NpQixpQkFBaUIsRUFBRWpCLENBQUMsQ0FBQyxxQkFBcUIsQ0FBQztFQUMzQ2tCLHFCQUFxQixFQUFFbEIsQ0FBQyxDQUFDLHlCQUF5QixDQUFDO0VBQ25EbUIsb0JBQW9CLEVBQUVuQixDQUFDLENBQUMsOEJBQThCLENBQUM7RUFDdkRvQixpQkFBaUIsRUFBRXBCLENBQUMsQ0FBQyxpQ0FBaUMsQ0FBQztFQUN2RHFCLHVCQUF1QixFQUFFckIsQ0FBQyxDQUFDLGdDQUFnQyxDQUFDO0VBRTVEO0VBQ0FzQixhQUFhLEVBQUU7SUFDZEMsVUFBVSxFQUFFO01BQ1hDLFVBQVUsRUFBRSxZQUFZO01BQ3hCQyxLQUFLLEVBQUUsQ0FDTjtRQUNDQyxJQUFJLEVBQUUsT0FBTztRQUNiQyxNQUFNLEVBQUVDLGVBQWUsQ0FBQ0M7TUFDekIsQ0FBQztJQUVIO0VBQ0QsQ0FBQztFQUVEO0FBQ0Q7QUFDQTtFQUNDQyxVQUFVQSxDQUFBLEVBQUc7SUFDWjtJQUNBLElBQUksQ0FBQzdCLFdBQVcsQ0FBQzhCLFFBQVEsQ0FBQyxDQUFDOztJQUUzQjtJQUNBLElBQUksQ0FBQ2pCLGNBQWMsQ0FBQ2tCLFFBQVEsQ0FBQztNQUM1QkMsUUFBUSxFQUFFbkMsWUFBWSxDQUFDb0M7SUFDeEIsQ0FBQyxDQUFDO0lBQ0YsSUFBSSxDQUFDbkIsWUFBWSxDQUFDaUIsUUFBUSxDQUFDO01BQzFCRyxjQUFjLEVBQUUsSUFBSTtNQUNwQkYsUUFBUSxFQUFFbkMsWUFBWSxDQUFDc0M7SUFDeEIsQ0FBQyxDQUFDOztJQUVGO0lBQ0EsSUFBSSxDQUFDQyxpQkFBaUIsQ0FBQyxDQUFDO0lBQ3hCQyxNQUFNLENBQUNDLGdCQUFnQixDQUFDLHFCQUFxQixFQUFFLElBQUksQ0FBQ0YsaUJBQWlCLENBQUM7O0lBRXRFO0lBQ0EsSUFBSSxDQUFDRyxjQUFjLENBQUMsQ0FBQztJQUNyQixJQUFJLENBQUNDLG9CQUFvQixDQUFDLENBQUM7SUFDM0IsSUFBSSxDQUFDQyxpQ0FBaUMsQ0FBQyxDQUFDO0lBRXhDQyw0QkFBNEIsQ0FBQ0MsWUFBWSxDQUFDQyxJQUFJLENBQUMsQ0FBQzs7SUFFaEQ7SUFDQSxNQUFNQyxnQkFBZ0IsR0FBRyxJQUFJLENBQUNoQyxjQUFjLENBQUNrQixRQUFRLENBQUMsV0FBVyxDQUFDLElBQUksTUFBTTtJQUM1RSxJQUFJLENBQUNFLHFCQUFxQixDQUFDWSxnQkFBZ0IsQ0FBQztJQUM1QyxJQUFJLENBQUNDLHVCQUF1QixDQUFDLENBQUM7RUFDL0IsQ0FBQztFQUVEO0FBQ0Q7QUFDQTtBQUNBO0FBQ0E7RUFDQ0MsZ0JBQWdCQSxDQUFDQyxLQUFLLEVBQUU7SUFDdkIsT0FBT0MsTUFBTSxDQUFDRCxLQUFLLElBQUksRUFBRSxDQUFDLENBQUNFLEtBQUssQ0FBQyxTQUFTLENBQUMsQ0FBQ0MsTUFBTSxDQUFDQyxJQUFJLElBQUlBLElBQUksS0FBSyxFQUFFLENBQUM7RUFDeEUsQ0FBQztFQUVEO0FBQ0Q7QUFDQTtBQUNBO0FBQ0E7RUFDQ0MsV0FBV0EsQ0FBQ0wsS0FBSyxFQUFFO0lBQ2xCLE1BQU1NLE9BQU8sR0FBR0wsTUFBTSxDQUFDRCxLQUFLLElBQUksRUFBRSxDQUFDLENBQUNPLElBQUksQ0FBQyxDQUFDO0lBQzFDLE1BQU1DLFNBQVMsR0FBR0YsT0FBTyxDQUFDSixLQUFLLENBQUMsR0FBRyxDQUFDO0lBQ3BDLElBQUlNLFNBQVMsQ0FBQ0MsTUFBTSxLQUFLLENBQUMsRUFBRTtNQUMzQixPQUFPRCxTQUFTLENBQUNFLEtBQUssQ0FBQ0MsSUFBSSxJQUFJLFdBQVcsQ0FBQ0MsSUFBSSxDQUFDRCxJQUFJLENBQUMsSUFDakRFLE1BQU0sQ0FBQ0YsSUFBSSxDQUFDLElBQUksR0FBRyxLQUNsQkEsSUFBSSxLQUFLLEdBQUcsSUFBSUEsSUFBSSxDQUFDLENBQUMsQ0FBQyxLQUFLLEdBQUcsQ0FBQyxDQUFDO0lBQ3ZDO0lBRUEsTUFBTUcsaUJBQWlCLEdBQUdSLE9BQU8sQ0FBQ1MsVUFBVSxDQUFDLEdBQUcsQ0FBQztJQUNqRCxNQUFNQyxpQkFBaUIsR0FBR1YsT0FBTyxDQUFDVyxRQUFRLENBQUMsR0FBRyxDQUFDO0lBQy9DLElBQUlILGlCQUFpQixLQUFLRSxpQkFBaUIsRUFBRSxPQUFPLEtBQUs7SUFDekQsTUFBTUUsSUFBSSxHQUFHSixpQkFBaUIsR0FBR1IsT0FBTyxDQUFDYSxLQUFLLENBQUMsQ0FBQyxFQUFFLENBQUMsQ0FBQyxDQUFDLEdBQUdiLE9BQU87SUFDL0QsSUFBSSxDQUFDWSxJQUFJLENBQUNFLFFBQVEsQ0FBQyxHQUFHLENBQUMsSUFBSSxJQUFJLENBQUNSLElBQUksQ0FBQ00sSUFBSSxDQUFDLEVBQUUsT0FBTyxLQUFLO0lBQ3hELElBQUk7TUFDSCxJQUFJRyxHQUFHLENBQUMsV0FBV0gsSUFBSSxJQUFJLENBQUM7TUFDNUIsT0FBTyxJQUFJO0lBQ1osQ0FBQyxDQUFDLE9BQU9JLENBQUMsRUFBRTtNQUNYLE9BQU8sS0FBSztJQUNiO0VBQ0QsQ0FBQztFQUVEO0VBQ0FDLGlCQUFpQkEsQ0FBQ3ZCLEtBQUssRUFBRTtJQUN4QixJQUFJLENBQUMsSUFBSSxDQUFDSyxXQUFXLENBQUNMLEtBQUssQ0FBQyxFQUFFLE9BQU8sS0FBSztJQUMxQyxNQUFNTSxPQUFPLEdBQUdMLE1BQU0sQ0FBQ0QsS0FBSyxJQUFJLEVBQUUsQ0FBQyxDQUFDTyxJQUFJLENBQUMsQ0FBQyxDQUFDaUIsT0FBTyxDQUFDLFVBQVUsRUFBRSxFQUFFLENBQUM7SUFDbEUsTUFBTWhCLFNBQVMsR0FBR0YsT0FBTyxDQUFDSixLQUFLLENBQUMsR0FBRyxDQUFDLENBQUN1QixHQUFHLENBQUNaLE1BQU0sQ0FBQztJQUNoRCxJQUFJTCxTQUFTLENBQUNDLE1BQU0sS0FBSyxDQUFDLElBQUksQ0FBQ0gsT0FBTyxDQUFDYyxRQUFRLENBQUMsR0FBRyxDQUFDLEVBQUU7TUFDckQsTUFBTSxDQUFDTSxDQUFDLEVBQUVDLENBQUMsRUFBRUMsQ0FBQyxDQUFDLEdBQUdwQixTQUFTO01BQzNCLE9BQU8sRUFBRWtCLENBQUMsS0FBSyxDQUFDLElBQUlBLENBQUMsS0FBSyxFQUFFLElBQUlBLENBQUMsS0FBSyxHQUFHLElBQUlBLENBQUMsSUFBSSxHQUFHLElBQ2hEQSxDQUFDLEtBQUssR0FBRyxJQUFJQyxDQUFDLElBQUksRUFBRSxJQUFJQSxDQUFDLElBQUksR0FBSSxJQUNqQ0QsQ0FBQyxLQUFLLEdBQUcsSUFBSUMsQ0FBQyxLQUFLLEdBQUksSUFDdkJELENBQUMsS0FBSyxHQUFHLElBQUlDLENBQUMsSUFBSSxFQUFFLElBQUlBLENBQUMsSUFBSSxFQUFHLElBQ2hDRCxDQUFDLEtBQUssR0FBRyxJQUFJQyxDQUFDLEtBQUssQ0FBQyxLQUFLQyxDQUFDLEtBQUssQ0FBQyxJQUFJQSxDQUFDLEtBQUssQ0FBQyxDQUFFLElBQzdDRixDQUFDLEtBQUssR0FBRyxJQUFJQyxDQUFDLEtBQUssR0FBSSxJQUN2QkQsQ0FBQyxLQUFLLEdBQUcsS0FBS0MsQ0FBQyxLQUFLLEVBQUUsSUFBSUEsQ0FBQyxLQUFLLEVBQUUsQ0FBRSxJQUNwQ0QsQ0FBQyxLQUFLLEdBQUcsSUFBSUMsQ0FBQyxLQUFLLEVBQUUsSUFBSUMsQ0FBQyxLQUFLLEdBQUksSUFDbkNGLENBQUMsS0FBSyxHQUFHLElBQUlDLENBQUMsS0FBSyxDQUFDLElBQUlDLENBQUMsS0FBSyxHQUFJLENBQUM7SUFDekM7O0lBRUE7SUFDQSxNQUFNQyxTQUFTLEdBQUcsSUFBSVIsR0FBRyxDQUFDLFdBQVdmLE9BQU8sSUFBSSxDQUFDLENBQUN3QixRQUFRLENBQUNYLEtBQUssQ0FBQyxDQUFDLEVBQUUsQ0FBQyxDQUFDLENBQUM7SUFDdkUsSUFBSVUsU0FBUyxDQUFDZCxVQUFVLENBQUMsSUFBSSxDQUFDLEVBQUUsT0FBTyxLQUFLO0lBQzVDLE1BQU0sQ0FBQ2dCLEtBQUssRUFBRUMsTUFBTSxDQUFDLEdBQUdILFNBQVMsQ0FBQzNCLEtBQUssQ0FBQyxHQUFHLENBQUMsQ0FBQ3VCLEdBQUcsQ0FBQ2QsSUFBSSxJQUFJc0IsUUFBUSxDQUFDdEIsSUFBSSxJQUFJLEdBQUcsRUFBRSxFQUFFLENBQUMsQ0FBQztJQUNuRixPQUFPLEVBQUdvQixLQUFLLElBQUksTUFBTSxJQUFJQSxLQUFLLElBQUksTUFBTSxDQUFFO0lBQUEsR0FDMUNBLEtBQUssSUFBSSxNQUFNLENBQUM7SUFBQSxHQUNmQSxLQUFLLEtBQUssS0FBSyxJQUFJLDJCQUEyQixDQUFDbkIsSUFBSSxDQUFDaUIsU0FBUyxDQUFFLENBQUM7SUFBQSxHQUNoRUUsS0FBSyxLQUFLLE1BQU0sSUFBSUMsTUFBTSxLQUFLLEtBQU0sQ0FBQztJQUFBLEdBQ3RDRCxLQUFLLEtBQUssTUFBTSxJQUFJQyxNQUFNLElBQUksS0FBTSxDQUFDLENBQUMsQ0FBQztFQUM3QyxDQUFDO0VBRUQ7RUFDQUUsc0JBQXNCQSxDQUFBLEVBQUc7SUFDeEIsSUFBSSxJQUFJLENBQUNuQyxnQkFBZ0IsQ0FBQyxJQUFJLENBQUMxQyxXQUFXLENBQUM4RSxHQUFHLENBQUMsQ0FBQyxDQUFDLENBQUNDLElBQUksQ0FBQ2hDLElBQUksSUFBSSxJQUFJLENBQUNDLFdBQVcsQ0FBQ0QsSUFBSSxDQUFDLENBQUMsRUFBRTtNQUN2RixJQUFJLENBQUNqQyxpQkFBaUIsQ0FBQ2tFLElBQUksQ0FBQyxDQUFDO0lBQzlCLENBQUMsTUFBTTtNQUNOLElBQUksQ0FBQ2xFLGlCQUFpQixDQUFDeUIsSUFBSSxDQUFDLENBQUM7SUFDOUI7RUFDRCxDQUFDO0VBRUQ7RUFDQUosb0JBQW9CQSxDQUFBLEVBQUc7SUFDdEIsSUFBSSxDQUFDbkMsV0FBVyxDQUFDaUYsRUFBRSxDQUFDLE9BQU8sRUFBRSxNQUFNLElBQUksQ0FBQ0osc0JBQXNCLENBQUMsQ0FBQyxDQUFDO0lBQ2pFLElBQUksQ0FBQ0Esc0JBQXNCLENBQUMsQ0FBQztFQUM5QixDQUFDO0VBRUQ7RUFDQUssbUNBQW1DQSxDQUFBLEVBQUc7SUFDckMsTUFBTUMsT0FBTyxHQUFHLElBQUksQ0FBQ3pDLGdCQUFnQixDQUFDLElBQUksQ0FBQzFDLFdBQVcsQ0FBQzhFLEdBQUcsQ0FBQyxDQUFDLENBQUM7SUFDN0QsTUFBTU0sV0FBVyxHQUFHRCxPQUFPLENBQUNKLElBQUksQ0FBQ2hDLElBQUksSUFBSSxJQUFJLENBQUNDLFdBQVcsQ0FBQ0QsSUFBSSxDQUFDLENBQUM7SUFDaEUsTUFBTXNDLFlBQVksR0FBR0YsT0FBTyxDQUFDL0IsTUFBTSxHQUFHLENBQUMsSUFBSSxDQUFDZ0MsV0FBVztJQUN2RCxJQUFJQSxXQUFXLElBQUksSUFBSSxDQUFDbkYsaUJBQWlCLENBQUNxRixFQUFFLENBQUMsVUFBVSxDQUFDLEVBQUU7TUFDekQsSUFBSSxDQUFDckYsaUJBQWlCLENBQUNzRixJQUFJLENBQUMsU0FBUyxFQUFFLEtBQUssQ0FBQztNQUM3QyxJQUFJLENBQUNwRix5QkFBeUIsQ0FBQ3NCLFFBQVEsQ0FBQyxTQUFTLENBQUM7SUFDbkQ7SUFDQSxNQUFNK0QsU0FBUyxHQUFHSCxZQUFZLElBQUksSUFBSSxDQUFDcEYsaUJBQWlCLENBQUNxRixFQUFFLENBQUMsVUFBVSxDQUFDO0lBQ3ZFLElBQUlFLFNBQVMsSUFBSSxDQUFDNUMsTUFBTSxDQUFDLElBQUksQ0FBQ3hDLGdCQUFnQixDQUFDMEUsR0FBRyxDQUFDLENBQUMsSUFBSSxFQUFFLENBQUMsQ0FBQzVCLElBQUksQ0FBQyxDQUFDLElBQzlELE9BQU91QyxpQkFBaUIsS0FBSyxRQUFRLElBQUksSUFBSSxDQUFDdkIsaUJBQWlCLENBQUN1QixpQkFBaUIsQ0FBQyxFQUFFO01BQ3ZGLElBQUksQ0FBQ3JGLGdCQUFnQixDQUFDMEUsR0FBRyxDQUFDVyxpQkFBaUIsQ0FBQztJQUM3QztJQUVBLElBQUksQ0FBQ3ZGLHNCQUFzQixDQUFDd0YsTUFBTSxDQUFDTCxZQUFZLENBQUM7SUFDaEQsSUFBSSxDQUFDaEYsd0JBQXdCLENBQUNxRixNQUFNLENBQUNGLFNBQVMsQ0FBQzs7SUFFL0M7SUFDQSxJQUFJLENBQUNoRixjQUFjLENBQUNtRixPQUFPLENBQUMsY0FBYyxDQUFDLENBQUNDLFdBQVcsQ0FBQyxVQUFVLEVBQUVSLFdBQVcsSUFBSUksU0FBUyxDQUFDO0lBQzdGLElBQUlKLFdBQVcsSUFBSUksU0FBUyxFQUFFO01BQzdCLElBQUksQ0FBQ2hGLGNBQWMsQ0FBQ2tCLFFBQVEsQ0FBQyxjQUFjLEVBQUUsTUFBTSxDQUFDO01BQ3BELElBQUksQ0FBQ3BCLFdBQVcsQ0FBQ2lGLElBQUksQ0FBQyxTQUFTLEVBQUUsSUFBSSxDQUFDLENBQUNBLElBQUksQ0FBQyxVQUFVLEVBQUUsSUFBSSxDQUFDO01BQzdELElBQUksQ0FBQ2hGLG1CQUFtQixDQUFDa0IsUUFBUSxDQUFDLE9BQU8sQ0FBQyxDQUFDQSxRQUFRLENBQUMsY0FBYyxDQUFDO0lBQ3BFLENBQUMsTUFBTTtNQUNOLElBQUksQ0FBQ25CLFdBQVcsQ0FBQ2lGLElBQUksQ0FBQyxVQUFVLEVBQUUsS0FBSyxDQUFDO01BQ3hDLElBQUksQ0FBQ2hGLG1CQUFtQixDQUFDa0IsUUFBUSxDQUFDLGFBQWEsQ0FBQztJQUNqRDtJQUNBLElBQUksQ0FBQ29FLDRCQUE0QixDQUFDLENBQUM7RUFDcEMsQ0FBQztFQUVEO0VBQ0FBLDRCQUE0QkEsQ0FBQSxFQUFHO0lBQzlCLE1BQU1DLE9BQU8sR0FBRyxJQUFJLENBQUNwRCxnQkFBZ0IsQ0FBQyxJQUFJLENBQUMxQyxXQUFXLENBQUM4RSxHQUFHLENBQUMsQ0FBQyxDQUFDLENBQzNEaEMsTUFBTSxDQUFDQyxJQUFJLElBQUksQ0FBQyxJQUFJLENBQUNDLFdBQVcsQ0FBQ0QsSUFBSSxDQUFDLENBQUM7SUFDekMsTUFBTWdELE1BQU0sR0FBRyxJQUFJLENBQUN2RixjQUFjLENBQUNrQixRQUFRLENBQUMsV0FBVyxDQUFDLEtBQUssS0FBSztJQUNsRSxJQUFJLENBQUNYLHVCQUF1QixDQUFDMkUsTUFBTSxDQUFDSyxNQUFNLElBQUlELE9BQU8sQ0FBQzFDLE1BQU0sR0FBRyxDQUFDLENBQUM7RUFDbEUsQ0FBQztFQUVEO0VBQ0FoQixpQ0FBaUNBLENBQUEsRUFBRztJQUNuQyxJQUFJLENBQUNwQyxXQUFXLENBQUNpRixFQUFFLENBQUMsT0FBTyxFQUFFLE1BQU0sSUFBSSxDQUFDQyxtQ0FBbUMsQ0FBQyxDQUFDLENBQUM7SUFDOUUsSUFBSSxDQUFDL0UseUJBQXlCLENBQUNzQixRQUFRLENBQUM7TUFDdkNFLFFBQVEsRUFBRUEsQ0FBQSxLQUFNLElBQUksQ0FBQ3VELG1DQUFtQyxDQUFDO0lBQzFELENBQUMsQ0FBQztJQUNGLElBQUksQ0FBQ0EsbUNBQW1DLENBQUMsQ0FBQztFQUMzQyxDQUFDO0VBRUQ7RUFDQWMsdUJBQXVCQSxDQUFBLEVBQUc7SUFDekIsTUFBTVosV0FBVyxHQUFHLElBQUksQ0FBQzFDLGdCQUFnQixDQUFDLElBQUksQ0FBQzFDLFdBQVcsQ0FBQzhFLEdBQUcsQ0FBQyxDQUFDLENBQUMsQ0FDL0RDLElBQUksQ0FBQ2hDLElBQUksSUFBSSxJQUFJLENBQUNDLFdBQVcsQ0FBQ0QsSUFBSSxDQUFDLENBQUM7SUFDdEMsSUFBSXFDLFdBQVcsSUFBSSxDQUFDLElBQUksQ0FBQ25GLGlCQUFpQixDQUFDcUYsRUFBRSxDQUFDLFVBQVUsQ0FBQyxFQUFFLE9BQU8sSUFBSTtJQUN0RSxNQUFNVyxTQUFTLEdBQUcsSUFBSSxDQUFDdkQsZ0JBQWdCLENBQUMsSUFBSSxDQUFDdEMsZ0JBQWdCLENBQUMwRSxHQUFHLENBQUMsQ0FBQyxDQUFDO0lBQ3BFLElBQUltQixTQUFTLENBQUM3QyxNQUFNLEdBQUcsQ0FBQyxJQUFJNkMsU0FBUyxDQUFDNUMsS0FBSyxDQUFDTixJQUFJLElBQUksSUFBSSxDQUFDbUIsaUJBQWlCLENBQUNuQixJQUFJLENBQUMsQ0FBQyxFQUFFLE9BQU8sSUFBSTtJQUM5Rm1ELFdBQVcsQ0FBQ0MsU0FBUyxDQUFDN0UsZUFBZSxDQUFDOEUsb0NBQW9DLENBQUM7SUFDM0UsSUFBSSxDQUFDaEcsZ0JBQWdCLENBQUN1RixPQUFPLENBQUMsUUFBUSxDQUFDLENBQUNVLFFBQVEsQ0FBQyxPQUFPLENBQUM7SUFDekQsT0FBTyxLQUFLO0VBQ2IsQ0FBQztFQUVEO0FBQ0Q7QUFDQTtBQUNBO0VBQ0N6RSxxQkFBcUJBLENBQUNlLEtBQUssRUFBRTtJQUM1QixJQUFJQSxLQUFLLEtBQUssS0FBSyxFQUFFO01BQ3BCbkQsWUFBWSxDQUFDa0Isa0JBQWtCLENBQUM2QixJQUFJLENBQUMsQ0FBQztNQUN0Qy9DLFlBQVksQ0FBQ21CLGlCQUFpQixDQUFDcUUsSUFBSSxDQUFDLENBQUM7TUFDckM7TUFDQSxNQUFNc0IsZUFBZSxHQUFHOUcsWUFBWSxDQUFDaUIsWUFBWSxDQUFDaUIsUUFBUSxDQUFDLFdBQVcsQ0FBQztNQUN2RSxJQUFJNEUsZUFBZSxFQUFFO1FBQ3BCOUcsWUFBWSxDQUFDc0MsbUJBQW1CLENBQUN3RSxlQUFlLENBQUM7TUFDbEQ7SUFDRCxDQUFDLE1BQU07TUFDTjlHLFlBQVksQ0FBQ2tCLGtCQUFrQixDQUFDc0UsSUFBSSxDQUFDLENBQUM7TUFDdEN4RixZQUFZLENBQUNtQixpQkFBaUIsQ0FBQzRCLElBQUksQ0FBQyxDQUFDO0lBQ3RDO0lBQ0EvQyxZQUFZLENBQUNxRyw0QkFBNEIsQ0FBQyxDQUFDO0VBQzVDLENBQUM7RUFFRDtBQUNEO0FBQ0E7QUFDQTtFQUNDL0QsbUJBQW1CQSxDQUFDYSxLQUFLLEVBQUU7SUFDMUIsTUFBTTRELFVBQVUsR0FBRy9HLFlBQVksQ0FBQ29CLHFCQUFxQjtJQUNyRDJGLFVBQVUsQ0FBQ0MsS0FBSyxDQUFDLENBQUM7SUFFbEIsSUFBSSxDQUFDN0QsS0FBSyxJQUFJLE9BQU84RCxnQkFBZ0IsS0FBSyxXQUFXLEVBQUU7TUFDdEQ7SUFDRDs7SUFFQTtJQUNBLE1BQU1DLFFBQVEsR0FBR0QsZ0JBQWdCLENBQUNFLElBQUksQ0FBQ0MsQ0FBQyxJQUFJQSxDQUFDLENBQUNDLEVBQUUsS0FBS2xFLEtBQUssQ0FBQztJQUMzRCxJQUFJLENBQUMrRCxRQUFRLElBQUksQ0FBQ0EsUUFBUSxDQUFDSSxNQUFNLEVBQUU7TUFDbEM7SUFDRDs7SUFFQTtJQUNBLElBQUlDLFVBQVUsR0FBRyxDQUFDLENBQUM7SUFDbkIsTUFBTUMsVUFBVSxHQUFHeEgsWUFBWSxDQUFDcUIsb0JBQW9CLENBQUNpRSxHQUFHLENBQUMsQ0FBQztJQUMxRCxJQUFJa0MsVUFBVSxFQUFFO01BQ2YsSUFBSTtRQUNILE1BQU1DLE9BQU8sR0FBR0MsSUFBSSxDQUFDRixVQUFVLENBQUM7UUFDaENELFVBQVUsR0FBR0ksSUFBSSxDQUFDQyxLQUFLLENBQUNILE9BQU8sQ0FBQztNQUNqQyxDQUFDLENBQUMsT0FBT2hELENBQUMsRUFBRTtRQUNYO01BQUE7SUFFRjs7SUFFQTtJQUNBeUMsUUFBUSxDQUFDSSxNQUFNLENBQUNPLE9BQU8sQ0FBQ0MsS0FBSyxJQUFJO01BQ2hDLE1BQU1DLFFBQVEsR0FBR0MsT0FBTyxDQUFDVCxVQUFVLENBQUNPLEtBQUssQ0FBQ0csR0FBRyxDQUFDLENBQUM7TUFDL0MsTUFBTUMsWUFBWSxHQUFHSCxRQUFRLEdBQUcsVUFBVSxHQUFHLEVBQUU7TUFDL0MsTUFBTUksVUFBVSxHQUFHSixRQUFRLEdBQUcsb0JBQW9CLEdBQUcsRUFBRTtNQUN2RCxNQUFNSyxJQUFJLEdBQUc7QUFDaEI7QUFDQSxjQUFjTixLQUFLLENBQUNPLEtBQUs7QUFDekI7QUFDQTtBQUNBLHFCQUFxQlAsS0FBSyxDQUFDRyxHQUFHO0FBQzlCLFdBQVdFLFVBQVU7QUFDckIsa0JBQWtCbkksWUFBWSxDQUFDc0ksVUFBVSxDQUFDSixZQUFZLENBQUM7QUFDdkQsd0JBQXdCSixLQUFLLENBQUNPLEtBQUs7QUFDbkMsV0FBVztNQUNSdEIsVUFBVSxDQUFDd0IsTUFBTSxDQUFDSCxJQUFJLENBQUM7SUFDeEIsQ0FBQyxDQUFDO0lBQ0Y7SUFDQXJCLFVBQVUsQ0FBQ3RCLEVBQUUsQ0FBQyxPQUFPLEVBQUUsOEJBQThCLEVBQUUsWUFBWTtNQUNsRXZGLENBQUMsQ0FBQyxJQUFJLENBQUMsQ0FBQ29GLEdBQUcsQ0FBQyxFQUFFLENBQUMsQ0FBQ2tELFVBQVUsQ0FBQyxhQUFhLENBQUM7SUFDMUMsQ0FBQyxDQUFDO0lBQ0Y7SUFDQXpCLFVBQVUsQ0FBQ3RCLEVBQUUsQ0FBQyxPQUFPLEVBQUUsaUJBQWlCLEVBQUUsWUFBWTtNQUNyRHZGLENBQUMsQ0FBQyxJQUFJLENBQUMsQ0FBQ2lHLE9BQU8sQ0FBQyxRQUFRLENBQUMsQ0FBQ3NDLFdBQVcsQ0FBQyxPQUFPLENBQUM7SUFDL0MsQ0FBQyxDQUFDO0VBQ0gsQ0FBQztFQUVEO0FBQ0Q7QUFDQTtBQUNBO0VBQ0NDLHFCQUFxQkEsQ0FBQSxFQUFHO0lBQ3ZCLE1BQU1DLGFBQWEsR0FBRzNJLFlBQVksQ0FBQ2dCLGNBQWMsQ0FBQ2tCLFFBQVEsQ0FBQyxXQUFXLENBQUM7SUFDdkUsSUFBSXlHLGFBQWEsS0FBSyxLQUFLLEVBQUU7TUFDNUI7SUFDRDtJQUNBO0lBQ0EsSUFBSXBCLFVBQVUsR0FBRyxDQUFDLENBQUM7SUFDbkIsTUFBTUMsVUFBVSxHQUFHeEgsWUFBWSxDQUFDcUIsb0JBQW9CLENBQUNpRSxHQUFHLENBQUMsQ0FBQztJQUMxRCxJQUFJa0MsVUFBVSxFQUFFO01BQ2YsSUFBSTtRQUNIRCxVQUFVLEdBQUdJLElBQUksQ0FBQ0MsS0FBSyxDQUFDRixJQUFJLENBQUNGLFVBQVUsQ0FBQyxDQUFDO01BQzFDLENBQUMsQ0FBQyxPQUFPL0MsQ0FBQyxFQUFFO1FBQ1g7TUFBQTtJQUVGO0lBQ0EsTUFBTW1FLEtBQUssR0FBRyxDQUFDLENBQUM7SUFDaEIxSSxDQUFDLENBQUMsaUJBQWlCLENBQUMsQ0FBQzJJLElBQUksQ0FBQyxZQUFZO01BQ3JDLE1BQU1DLE9BQU8sR0FBRzVJLENBQUMsQ0FBQyxJQUFJLENBQUMsQ0FBQzZJLElBQUksQ0FBQyxLQUFLLENBQUM7TUFDbkMsSUFBSSxDQUFDRCxPQUFPLEVBQUU7TUFDZCxJQUFJNUksQ0FBQyxDQUFDLElBQUksQ0FBQyxDQUFDNEYsRUFBRSxDQUFDLGVBQWUsQ0FBQyxFQUFFO1FBQ2hDO1FBQ0EsSUFBSXlCLFVBQVUsQ0FBQ3VCLE9BQU8sQ0FBQyxFQUFFO1VBQ3hCRixLQUFLLENBQUNFLE9BQU8sQ0FBQyxHQUFHdkIsVUFBVSxDQUFDdUIsT0FBTyxDQUFDO1FBQ3JDO01BQ0QsQ0FBQyxNQUFNO1FBQ04sTUFBTXhELEdBQUcsR0FBR3BGLENBQUMsQ0FBQyxJQUFJLENBQUMsQ0FBQ29GLEdBQUcsQ0FBQyxDQUFDO1FBQ3pCLElBQUlBLEdBQUcsRUFBRTtVQUNSc0QsS0FBSyxDQUFDRSxPQUFPLENBQUMsR0FBR3hELEdBQUc7UUFDckI7TUFDRDtJQUNELENBQUMsQ0FBQztJQUNGdEYsWUFBWSxDQUFDcUIsb0JBQW9CLENBQUNpRSxHQUFHLENBQUMwRCxJQUFJLENBQUNyQixJQUFJLENBQUNzQixTQUFTLENBQUNMLEtBQUssQ0FBQyxDQUFDLENBQUM7RUFDbkUsQ0FBQztFQUVEO0FBQ0Q7QUFDQTtFQUNDM0YsdUJBQXVCQSxDQUFBLEVBQUc7SUFDekIsTUFBTTZELGVBQWUsR0FBRzlHLFlBQVksQ0FBQ2lCLFlBQVksQ0FBQ2lCLFFBQVEsQ0FBQyxXQUFXLENBQUM7SUFDdkUsSUFBSTRFLGVBQWUsRUFBRTtNQUNwQjlHLFlBQVksQ0FBQ3NDLG1CQUFtQixDQUFDd0UsZUFBZSxDQUFDO0lBQ2xEO0VBQ0QsQ0FBQztFQUVEO0FBQ0Q7QUFDQTtBQUNBO0FBQ0E7RUFDQ3dCLFVBQVVBLENBQUNZLElBQUksRUFBRTtJQUNoQixNQUFNdEUsR0FBRyxHQUFHO01BQUUsR0FBRyxFQUFFLE9BQU87TUFBRSxHQUFHLEVBQUUsTUFBTTtNQUFFLEdBQUcsRUFBRSxNQUFNO01BQUUsR0FBRyxFQUFFLFFBQVE7TUFBRSxHQUFHLEVBQUU7SUFBUyxDQUFDO0lBQ3BGLE9BQU94QixNQUFNLENBQUM4RixJQUFJLENBQUMsQ0FBQ3ZFLE9BQU8sQ0FBQyxVQUFVLEVBQUV3RSxDQUFDLElBQUl2RSxHQUFHLENBQUN1RSxDQUFDLENBQUMsQ0FBQztFQUNyRCxDQUFDO0VBRUQ7QUFDRDtBQUNBO0VBQ0NDLE1BQU1BLENBQUEsRUFBRztJQUNSbEosQ0FBQyxDQUFDbUosR0FBRyxDQUFDO01BQ0xDLEdBQUcsRUFBRSxHQUFHQyxNQUFNLENBQUNDLE1BQU0sd0JBQXdCekosU0FBUyxXQUFXO01BQ2pFMEYsRUFBRSxFQUFFLEtBQUs7TUFDVGdFLE1BQU0sRUFBRSxNQUFNO01BQ2RDLFNBQVNBLENBQUNDLEdBQUcsRUFBRTtRQUNkQSxHQUFHLENBQUNDLGdCQUFnQixDQUFFLDZCQUE2QixFQUFFL0csNEJBQTRCLENBQUNnSCxTQUFTLENBQUM7UUFDNUZGLEdBQUcsQ0FBQ0MsZ0JBQWdCLENBQUUscUJBQXFCLEVBQUUsS0FBSyxDQUFDO1FBQ25ELE9BQU9ELEdBQUc7TUFDWCxDQUFDO01BQ0RHLFVBQVVBLENBQUNDLFFBQVEsRUFBRTtRQUNwQi9KLFlBQVksQ0FBQ00sYUFBYSxDQUFDdUcsUUFBUSxDQUFDLGtCQUFrQixDQUFDO1FBQ3ZEaEUsNEJBQTRCLENBQUNDLFlBQVksQ0FBQzBDLElBQUksQ0FBQyxDQUFDO1FBQ2hEM0MsNEJBQTRCLENBQUNtSCxNQUFNLENBQUNDLFVBQVUsQ0FBQyxDQUFDLENBQUNDLFFBQVEsQ0FDekRwSSxlQUFlLENBQUNxSSw4QkFBOEIsR0FBRyxJQUNsRCxDQUFDO1FBQ0EsT0FBT0osUUFBUTtNQUNoQixDQUFDO01BQ0RLLFdBQVcsRUFBRUMsTUFBTSxDQUFDRCxXQUFXO01BQy9CRSxTQUFTLEVBQUUsU0FBQUEsQ0FBVUMsUUFBUSxFQUFFO1FBQzlCO1FBQ0E7UUFDQXZLLFlBQVksQ0FBQ3dLLG9CQUFvQixDQUFDLENBQUM7TUFDcEMsQ0FBQztNQUNEQyxTQUFTLEVBQUUsU0FBQUEsQ0FBU0YsUUFBUSxFQUFFO1FBQzdCdkssWUFBWSxDQUFDTSxhQUFhLENBQUNtSSxXQUFXLENBQUMsa0JBQWtCLENBQUM7UUFDMUQvQixXQUFXLENBQUNnRSxlQUFlLENBQUNILFFBQVEsQ0FBQ0ksT0FBTyxDQUFDO01BQzlDO0lBQ0QsQ0FBQyxDQUFDO0VBQ0gsQ0FBQztFQUVEO0FBQ0Q7QUFDQTtBQUNBO0VBQ0NDLGlCQUFpQixFQUFFLENBQUM7RUFFcEI7QUFDRDtBQUNBO0FBQ0E7RUFDQ0osb0JBQW9CQSxDQUFBLEVBQUc7SUFDdEJoSSxNQUFNLENBQUNxSSxZQUFZLENBQUM3SyxZQUFZLENBQUM0SyxpQkFBaUIsQ0FBQztJQUNuRDVLLFlBQVksQ0FBQzRLLGlCQUFpQixHQUFHcEksTUFBTSxDQUFDc0ksVUFBVSxDQUFDLE1BQU07TUFDeEQ5SyxZQUFZLENBQUNNLGFBQWEsQ0FBQ21JLFdBQVcsQ0FBQyxrQkFBa0IsQ0FBQztJQUMzRCxDQUFDLEVBQUUsS0FBSyxDQUFDO0VBQ1YsQ0FBQztFQUVEO0FBQ0Q7QUFDQTtFQUNDc0MsWUFBWUEsQ0FBQSxFQUFHO0lBQ2R2SSxNQUFNLENBQUNxSSxZQUFZLENBQUM3SyxZQUFZLENBQUM0SyxpQkFBaUIsQ0FBQztJQUNuRDVLLFlBQVksQ0FBQ00sYUFBYSxDQUFDbUksV0FBVyxDQUFDLGtCQUFrQixDQUFDO0VBQzNELENBQUM7RUFFRDtBQUNEO0FBQ0E7RUFDQ2xHLGlCQUFpQkEsQ0FBQSxFQUFHO0lBQ25CLElBQUl2QyxZQUFZLENBQUNLLGFBQWEsQ0FBQzRCLFFBQVEsQ0FBQyxZQUFZLENBQUMsRUFBRTtNQUN0RGpDLFlBQVksQ0FBQ0ksaUJBQWlCLENBQUNxSSxXQUFXLENBQUMsVUFBVSxDQUFDO01BQ3REekksWUFBWSxDQUFDTyxhQUFhLENBQUNpRixJQUFJLENBQUMsQ0FBQztJQUNsQyxDQUFDLE1BQU07TUFDTnhGLFlBQVksQ0FBQ0ksaUJBQWlCLENBQUN5RyxRQUFRLENBQUMsVUFBVSxDQUFDO01BQ25EN0csWUFBWSxDQUFDTyxhQUFhLENBQUN3QyxJQUFJLENBQUMsQ0FBQztJQUNsQztFQUNELENBQUM7RUFFRDtBQUNEO0FBQ0E7QUFDQTtFQUNDaUksaUJBQWlCQSxDQUFBLEVBQUc7SUFDbkIsSUFBSWhMLFlBQVksQ0FBQ2dCLGNBQWMsQ0FBQ2tCLFFBQVEsQ0FBQyxXQUFXLENBQUMsS0FBSyxLQUFLLEVBQUU7TUFDaEUsT0FBTyxJQUFJO0lBQ1o7SUFDQSxJQUFJLENBQUNsQyxZQUFZLENBQUNpQixZQUFZLENBQUNpQixRQUFRLENBQUMsV0FBVyxDQUFDLEVBQUU7TUFDckR3RSxXQUFXLENBQUNDLFNBQVMsQ0FBQzdFLGVBQWUsQ0FBQ21KLDhCQUE4QixDQUFDO01BQ3JFLE9BQU8sS0FBSztJQUNiO0lBQ0EsSUFBSUMsUUFBUSxHQUFHLEtBQUs7SUFDcEJoTCxDQUFDLENBQUMsaUJBQWlCLENBQUMsQ0FBQzJJLElBQUksQ0FBQyxZQUFZO01BQ3JDLE1BQU1zQyxNQUFNLEdBQUdqTCxDQUFDLENBQUMsSUFBSSxDQUFDLENBQUNpRyxPQUFPLENBQUMsUUFBUSxDQUFDO01BQ3hDLE1BQU1pRixRQUFRLEdBQUdsTCxDQUFDLENBQUMsSUFBSSxDQUFDLENBQUM0RixFQUFFLENBQUMsZUFBZSxDQUFDO01BQzVDLElBQUksQ0FBQ3NGLFFBQVEsSUFBSSxDQUFDbEwsQ0FBQyxDQUFDLElBQUksQ0FBQyxDQUFDb0YsR0FBRyxDQUFDLENBQUMsQ0FBQzVCLElBQUksQ0FBQyxDQUFDLEVBQUU7UUFDdkN5SCxNQUFNLENBQUN0RSxRQUFRLENBQUMsT0FBTyxDQUFDO1FBQ3hCcUUsUUFBUSxHQUFHLElBQUk7TUFDaEIsQ0FBQyxNQUFNO1FBQ05DLE1BQU0sQ0FBQzFDLFdBQVcsQ0FBQyxPQUFPLENBQUM7TUFDNUI7SUFDRCxDQUFDLENBQUM7SUFDRixJQUFJeUMsUUFBUSxFQUFFO01BQ2J4RSxXQUFXLENBQUNDLFNBQVMsQ0FBQzdFLGVBQWUsQ0FBQ3VKLGlDQUFpQyxDQUFDO01BQ3hFLE9BQU8sS0FBSztJQUNiO0lBQ0EsT0FBTyxJQUFJO0VBQ1osQ0FBQztFQUVEO0FBQ0Q7QUFDQTtBQUNBO0FBQ0E7RUFDQ0MsZ0JBQWdCQSxDQUFDdkIsUUFBUSxFQUFFO0lBQzFCLElBQUksQ0FBQy9KLFlBQVksQ0FBQ3dHLHVCQUF1QixDQUFDLENBQUMsRUFBRTtNQUM1QyxPQUFPLEtBQUs7SUFDYjtJQUNBLElBQUksQ0FBQ3hHLFlBQVksQ0FBQ2dMLGlCQUFpQixDQUFDLENBQUMsRUFBRTtNQUN0QyxPQUFPLEtBQUs7SUFDYjtJQUNBLE1BQU1PLE1BQU0sR0FBR3hCLFFBQVE7SUFDdkI7SUFDQS9KLFlBQVksQ0FBQzBJLHFCQUFxQixDQUFDLENBQUM7SUFDcEM2QyxNQUFNLENBQUN4QyxJQUFJLEdBQUcvSSxZQUFZLENBQUNDLFFBQVEsQ0FBQ3VMLElBQUksQ0FBQyxZQUFZLENBQUM7SUFDdEQsT0FBT0QsTUFBTTtFQUNkLENBQUM7RUFFRDtBQUNEO0FBQ0E7RUFDQ0UsZUFBZUEsQ0FBQ2xCLFFBQVEsRUFBRTtJQUN6QixJQUFJbUIsSUFBSSxDQUFDQyxZQUFZLENBQUNwQixRQUFRLENBQUMsRUFBQztNQUMvQnZLLFlBQVksQ0FBQ29KLE1BQU0sQ0FBQyxDQUFDO0lBQ3RCO0VBQ0QsQ0FBQztFQUdEO0FBQ0Q7QUFDQTtFQUNDMUcsY0FBY0EsQ0FBQSxFQUFHO0lBQ2hCZ0osSUFBSSxDQUFDekwsUUFBUSxHQUFHRCxZQUFZLENBQUNDLFFBQVE7SUFDckN5TCxJQUFJLENBQUNwQyxHQUFHLEdBQUcsR0FBR3NDLGFBQWEsR0FBRy9MLEtBQUssSUFBSUEsS0FBSyxPQUFPO0lBQ25ENkwsSUFBSSxDQUFDbEssYUFBYSxHQUFHeEIsWUFBWSxDQUFDd0IsYUFBYTtJQUMvQ2tLLElBQUksQ0FBQ0csYUFBYSxHQUFHLEtBQUs7SUFDMUJILElBQUksQ0FBQ0QsZUFBZSxHQUFHekwsWUFBWSxDQUFDeUwsZUFBZTtJQUNuREMsSUFBSSxDQUFDSixnQkFBZ0IsR0FBR3RMLFlBQVksQ0FBQ3NMLGdCQUFnQjtJQUNyREksSUFBSSxDQUFDMUosVUFBVSxDQUFDLENBQUM7RUFDbEI7QUFDRCxDQUFDOztBQUVEO0FBQ0E5QixDQUFDLENBQUM0TCxRQUFRLENBQUMsQ0FBQ0MsS0FBSyxDQUFDLE1BQU07RUFDdkIvTCxZQUFZLENBQUNnQyxVQUFVLENBQUMsQ0FBQztBQUMxQixDQUFDLENBQUMiLCJpZ25vcmVMaXN0IjpbXX0=
