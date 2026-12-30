<#-- Setting up the authenticator app (docs/adr/0053): QR code, key and code on one page. Keycloak's
     own template asks for a second page load to show the key. Its form fields and ids are kept. -->
<#import "template.ftl" as layout>
<#import "field.ftl" as field>
<#import "buttons.ftl" as buttons>
<#import "password-commons.ftl" as passwordCommons>
<#import "qr-code.ftl" as qr>
<@layout.registrationLayout displayRequiredFields=false displayMessage=!messagesPerField.existsError('totp','userLabel'); section>
    <#if section = "header">
        ${msg("loginTotpTitle")}
    <#elseif section = "form">
        <ol id="kc-totp-settings" class="app-steps">
            <li>
                <p>${msg("appTotpScan")}</p>
                <@qr.qrCode id="kc-totp-secret-qr-code" content=totp.totpSecretQrCode alt=msg("appTotpQrAlt") />
                <p>${msg("appTotpKey")}</p>
                <div class="app-copy-row">
                    <code id="kc-totp-secret-key">${totp.totpSecretEncoded}</code>
                    <button type="button" id="copyTOTPKeyBtn" class="${properties.kcButtonSecondaryClass!}" hidden
                            data-copy="kc-totp-secret-key" data-status="app-copy-status"
                            data-done="${msg("appCopied")}" data-failed="${msg("appCopyFailed")}">${msg("appCopyKey")}</button>
                </div>
                <p id="app-copy-status" class="app-status" role="status"></p>
            </li>
            <li>
                <p>${msg("appTotpCode")}</p>
            </li>
        </ol>

        <form action="${url.loginAction}" class="${properties.kcFormClass!}" id="kc-totp-settings-form" method="post" novalidate="novalidate">
            <#assign codeError = messagesPerField.existsError('totp')>
            <div class="${properties.kcFormGroupClass!}">
                <div class="${properties.kcFormGroupLabelClass!}">
                    <label class="${properties.kcFormLabelClass!}" for="totp">
                        <span class="${properties.kcFormLabelTextClass!}">${msg("authenticatorCode")}</span>
                    </label>
                </div>
                <span class="${properties.kcInputClass!} <#if codeError>${properties.kcError!}</#if>">
                    <input type="text" required id="totp" name="totp" autocomplete="one-time-code" inputmode="numeric"
                           data-digits="${totp.policy.digits?c}" <#if codeError>aria-invalid="true" aria-describedby="input-error-otp-code" autofocus</#if> />
                    <@field.errorIcon error=messagesPerField.get('totp')/>
                </span>
                <#if codeError>
                    <span id="input-error-otp-code" class="app-field-error" aria-live="polite">${messagesPerField.get('totp')}</span>
                </#if>
                <input type="hidden" id="totpSecret" name="totpSecret" value="${totp.totpSecret}" />
                <#if mode??><input type="hidden" id="mode" name="mode" value="${mode}"/></#if>
            </div>
            <#-- A name tells several apps apart; the first one needs none. -->
            <#if totp.otpCredentials?size gte 1>
                <@field.input name="userLabel" label=msg("loginTotpDeviceName") required=true />
            <#else>
                <input type="hidden" name="userLabel" value="" />
            </#if>

            <div class="${properties.kcFormGroupClass!}">
                <@passwordCommons.logoutOtherSessions/>
            </div>

            <@buttons.actionGroup horizontal=isAppInitiatedAction??>
                <@buttons.button id="saveTOTPBtn" label="appTotpVerify" />
                <#if isAppInitiatedAction??>
                    <@buttons.button id="cancelTOTPBtn" name="cancel-aia" label="doCancel" type="secondary" value="true" />
                </#if>
            </@buttons.actionGroup>
        </form>
    </#if>
</@layout.registrationLayout>
