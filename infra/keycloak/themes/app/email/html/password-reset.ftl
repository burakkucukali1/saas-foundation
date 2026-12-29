<#-- Generated from the email layout by @workspace/email-layout (pnpm keycloak:theme). Do not edit. -->
<!doctype html>
<html lang="${locale.language}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light dark">
    <meta name="supported-color-schemes" content="light dark">
    <title>${msg("passwordResetSubject")}</title>
    <style>
@media (prefers-color-scheme: dark) {
  .email-page { background: #09090b !important; }
  .email-card { background: #18181b !important; border-color: #3f3f46 !important; }
  .email-text { color: #fafafa !important; }
  .email-muted { color: #a1a1aa !important; }
  .email-link { color: #60a5fa !important; }
  .email-button { background: #60a5fa !important; color: #09090b !important; }
}
    </style>
  </head>
  <body class="email-page" style="margin: 0; padding: 0; background: #f4f4f5; font-family: system-ui, -apple-system, &quot;Segoe UI&quot;, Roboto, sans-serif;">
    <table role="presentation" class="email-page" width="100%" cellpadding="0" cellspacing="0" style="background: #f4f4f5;">
      <tr>
        <td align="center" style="padding: 32px 16px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width: 560px; text-align: left;">
            <tr>
              <td class="email-text" style="padding: 0 8px 16px; font-size: 18px; line-height: 28px; font-weight: 600; color: #18181b;">${msg("productName")}</td>
            </tr>
            <tr>
              <td class="email-card" style="padding: 32px 24px 16px; background: #ffffff; border: 1px solid #d4d4d8; border-radius: 12px;">
                <h1 class="email-text" style="margin: 0 0 16px; font-size: 24px; line-height: 32px; font-weight: 600; color: #18181b;">${msg("passwordResetHeading")}</h1>
                <p class="email-text" style="margin: 0 0 16px; font-size: 16px; line-height: 24px; color: #18181b;">${msg("passwordResetIntro")}</p>
                <p class="email-text" style="margin: 0 0 16px; font-size: 16px; line-height: 24px; color: #18181b;">${msg("passwordResetExpiry", linkExpirationFormatter(linkExpiration))}</p>
                <p style="margin: 24px 0;">
                  <a class="email-button" href="${link}" style="display: inline-block; padding: 12px 24px; background: #1d4ed8; color: #ffffff; border-radius: 6px; font-size: 16px; font-weight: 500; text-decoration: none;">${msg("passwordResetAction")}</a>
                </p>
                <p class="email-muted" style="margin: 0 0 16px; font-size: 12px; line-height: 16px; color: #52525b;">${msg("emailLinkHint")}<br><a class="email-link" href="${link}" style="color: #1d4ed8; word-break: break-all;">${link}</a></p>
                <p class="email-text" style="margin: 0 0 16px; font-size: 16px; line-height: 24px; color: #18181b;">${msg("passwordResetIgnore")}</p>
              </td>
            </tr>
            <tr>
              <td class="email-muted" style="padding: 16px 8px 0; font-size: 12px; line-height: 16px; color: #52525b;">${msg("passwordResetFooter")}</td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
