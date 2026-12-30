// The login theme's script, on every page (theme.properties). Mostly copy and download on the
// two-factor pages (docs/adr/0053): the buttons are hidden in the page and shown here, so without
// JavaScript there is no button that does nothing. Nothing leaves the page.
document.addEventListener('DOMContentLoaded', () => {
  /** The text to keep: a key without its spaces, or the codes as a numbered list. */
  const textOf = (id) => {
    const source = document.getElementById(id);
    const codes = [...source.querySelectorAll('li code')];
    if (codes.length === 0) return source.textContent.replace(/\s+/g, '');
    return codes.map((code, index) => `${index + 1}. ${code.textContent.trim()}`).join('\r\n');
  };

  const say = (button, text) => {
    const status = document.getElementById(button.dataset.status);
    // Emptied first, so the same words are read out again.
    status.textContent = '';
    setTimeout(() => {
      status.textContent = text;
    }, 50);
  };

  for (const button of document.querySelectorAll('[data-copy]')) {
    button.hidden = false;
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(textOf(button.dataset.copy));
        say(button, button.dataset.done);
      } catch {
        say(button, button.dataset.failed);
      }
    });
  }

  for (const button of document.querySelectorAll('[data-download]')) {
    button.hidden = false;
    button.addEventListener('click', () => {
      const { header, description, date, file, download, done } = button.dataset;
      const now = new Date().toLocaleString(document.documentElement.lang);
      const lines = [header, '', textOf(download), '', description, '', `${date} ${now}`, ''];
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/plain' }));
      link.download = file;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      say(button, done);
    });
  }

  // Apps show "123 456": a pasted code loses its space.
  for (const input of document.querySelectorAll('input[data-digits]')) {
    const tidy = () => {
      const digits = input.value.replace(/\D/g, '').slice(0, Number(input.dataset.digits));
      if (digits !== input.value) input.value = digits;
    };
    input.addEventListener('input', tidy);
    // Typed or filled in before this script was there.
    tidy();
  }

  // Keycloak's template points the label of the read-only username at an id that is not there.
  const username = document.getElementById('kc-attempted-username');
  if (username?.labels.length === 0) {
    const label = document.querySelector('label[for="username"]');
    if (label !== null) label.htmlFor = username.id;
  }
});
