<#ftl output_format="plainText">
<#-- Generated from the email layout by @workspace/email-layout (pnpm keycloak:theme). Do not edit. -->
${msg("passwordResetIntro")}

${msg("passwordResetExpiry", linkExpirationFormatter(linkExpiration))}

${msg("passwordResetAction")}: ${link}

${msg("passwordResetIgnore")}

--
${msg("productName")}
${msg("passwordResetFooter")}
