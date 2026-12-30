<#-- New recovery codes (docs/adr/0053), shown once: Keycloak keeps only their hashes. Its form fields
     and ids are kept; the confirmation is a required field, so the page works without JavaScript. -->
<#import "template.ftl" as layout>
<#import "buttons.ftl" as buttons>
<#import "password-commons.ftl" as passwordCommons>
<#-- Keycloak's own message here says the account is not active without codes, which is not so. -->
<@layout.registrationLayout displayMessage=(message?? && message.type == 'error'); section>
    <#if section = "header">
        ${msg("recovery-code-config-header")}
    <#elseif section = "form">
        <p>${msg("appCodesIntro")}</p>
        <p class="app-note"><strong>${msg("recovery-code-config-warning-title")}</strong></p>

        <ol id="kc-recovery-codes-list" class="app-codes" role="list">
            <#list recoveryAuthnCodesConfigBean.generatedRecoveryAuthnCodesList as code>
                <li><span>${code?counter}.</span> <code>${code[0..3]}-${code[4..7]}-${code[8..]}</code></li>
            </#list>
        </ol>

        <div class="app-actions">
            <button type="button" id="copyRecoveryCodes" class="${properties.kcButtonSecondaryClass!}" hidden
                    data-copy="kc-recovery-codes-list" data-status="app-copy-status"
                    data-done="${msg("appCopied")}" data-failed="${msg("appCopyFailed")}">${msg("recovery-codes-copy")}</button>
            <button type="button" id="downloadRecoveryCodes" class="${properties.kcButtonSecondaryClass!}" hidden
                    data-download="kc-recovery-codes-list" data-status="app-copy-status" data-done="${msg("appDownloaded")}"
                    data-file="recovery-codes.txt" data-header="${msg("recovery-codes-download-file-header")}"
                    data-description="${msg("recovery-codes-download-file-description")}"
                    data-date="${msg("recovery-codes-download-file-date")}">${msg("recovery-codes-download")}</button>
        </div>
        <p id="app-copy-status" class="app-status" role="status"></p>

        <form action="${url.loginAction}" class="${properties.kcFormClass!}" id="kc-recovery-codes-settings-form" method="post">
            <input type="hidden" name="generatedRecoveryAuthnCodes" value="${recoveryAuthnCodesConfigBean.generatedRecoveryAuthnCodesAsString}" />
            <input type="hidden" name="generatedAt" value="${recoveryAuthnCodesConfigBean.generatedAt?c}" />
            <input type="hidden" id="userLabel" name="userLabel" value="${msg("recovery-codes-label-default")}" />

            <label class="${properties.kcCheckboxClass!}" for="kcRecoveryCodesConfirmationCheck">
                <input class="${properties.kcCheckboxInputClass!}" type="checkbox" required
                       id="kcRecoveryCodesConfirmationCheck" name="kcRecoveryCodesConfirmationCheck" />
                <span class="${properties.kcCheckboxLabelClass!}">${msg("recovery-codes-confirmation-message")}</span>
            </label>
            <@passwordCommons.logoutOtherSessions/>

            <@buttons.actionGroup horizontal=isAppInitiatedAction??>
                <@buttons.button id="saveRecoveryAuthnCodesBtn" label="appCodesSave" />
                <#if isAppInitiatedAction??>
                    <@buttons.button id="cancelRecoveryAuthnCodesBtn" name="cancel-aia" label="doCancel" type="secondary" value="true" formnovalidate="formnovalidate" />
                </#if>
            </@buttons.actionGroup>
        </form>
    </#if>
</@layout.registrationLayout>
