<#-- Choosing the app or a recovery code (docs/adr/0053). Keycloak's own list is made of clickable
     boxes that a keyboard cannot press; these are submit buttons. -->
<#import "template.ftl" as layout>
<@layout.registrationLayout displayInfo=false; section>
    <#if section = "header">
        ${msg("loginChooseAuthenticator")}
    <#elseif section = "form">
        <form id="kc-select-credential-form" action="${url.loginAction}" method="post">
            <ul class="app-choices" role="list">
                <#list auth.authenticationSelections as selection>
                    <li>
                        <button type="submit" class="app-choice" name="authenticationExecution" value="${selection.authExecId}">
                            <span class="app-choice-name">${msg(selection.displayName)}</span>
                            <span class="app-choice-help">${msg(selection.helpText)}</span>
                        </button>
                    </li>
                </#list>
            </ul>
        </form>
    </#if>
</@layout.registrationLayout>
