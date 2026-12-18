/* Accessible shared UI for standalone, server-rendered Course Consultant.
 * Native dialog supplies top-layer modality, inert background and focus trapping.
 * No user content is interpreted as markup. */
(function () {
  'use strict';
  let active = false;

  function ask(message, options = {}) {
    // Never stack confirmations or allow a second action to replace consent.
    if (active) return Promise.resolve(null);
    active = true;
    const previous = document.activeElement;
    const dialog = document.createElement('dialog');
    dialog.className = 'cc-dialog';
    dialog.setAttribute('aria-labelledby', 'cc-dialog-title');
    dialog.setAttribute('aria-describedby', 'cc-dialog-description');
    const form = document.createElement('form');
    form.method = 'dialog';
    const title = document.createElement('h2');
    title.id = 'cc-dialog-title';
    title.textContent = options.title || 'Review this action';
    const description = document.createElement('p');
    description.id = 'cc-dialog-description';
    description.textContent = message;
    form.append(title, description);
    let input;
    if (options.input) {
      const label = document.createElement('label');
      label.htmlFor = 'cc-dialog-input';
      label.textContent = options.inputLabel || options.title || 'Your answer';
      input = document.createElement('input');
      input.id = 'cc-dialog-input';
      input.type = 'text';
      input.maxLength = 200;
      input.value = options.value || '';
      input.required = true;
      input.autocomplete = 'off';
      form.append(label, input);
    }
    const actions = document.createElement('div');
    actions.className = 'cc-dialog-actions';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'cc-btn cc-btn-quiet';
    cancel.textContent = 'Cancel';
    const accept = document.createElement('button');
    accept.type = 'submit';
    accept.className = 'cc-btn' + (options.destructive ? ' cc-btn-danger' : '');
    accept.textContent = options.confirmLabel || 'Continue';
    actions.append(cancel, accept);
    form.append(actions);
    dialog.append(form);
    document.body.append(dialog);
    return new Promise(resolve => {
      let result = null;
      cancel.addEventListener('click', () => dialog.close());
      dialog.addEventListener('keydown', event => {
        if (event.key !== 'Tab') return;
        const focusable = [...dialog.querySelectorAll('input, button')].filter(node => !node.disabled);
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      });
      form.addEventListener('submit', event => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        result = input ? input.value : true;
        dialog.close();
      });
      dialog.addEventListener('close', () => {
        dialog.remove();
        active = false;
        if (previous && previous.isConnected) previous.focus({ preventScroll: true });
        resolve(result);
      }, { once: true });
      dialog.showModal();
      // Typing dialogs select their value; destructive dialogs default to Cancel.
      if (input) { input.focus(); input.select(); } else cancel.focus();
    });
  }

  globalThis.ConsultantUI = {
    ask,
    confirm(message, options) { return ask(message, options).then(Boolean); },
    prompt(message, value = '', options = {}) { return ask(message, { ...options, input: true, value }); },
  };

  // A single Tab stop per radio group. Arrow keys select and wrap per APG.
  for (const group of document.querySelectorAll('[role=radiogroup]')) {
    const radios = [...group.querySelectorAll('[role=radio]')];
    const sync = () => {
      const selected = radios.find(radio => radio.getAttribute('aria-checked') === 'true') || radios[0];
      for (const radio of radios) {
        radio.tabIndex = radio === selected ? 0 : -1;
        if (!radio.hasAttribute('aria-checked')) radio.setAttribute('aria-checked', 'false');
      }
    };
    sync();
    new MutationObserver(sync).observe(group, { subtree: true, attributes: true, attributeFilter: ['aria-checked'] });
    group.addEventListener('keydown', event => {
      const current = radios.indexOf(document.activeElement);
      if (current < 0) return;
      let next;
      if (['ArrowRight', 'ArrowDown'].includes(event.key)) next = (current + 1) % radios.length;
      if (['ArrowLeft', 'ArrowUp'].includes(event.key)) next = (current + radios.length - 1) % radios.length;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = radios.length - 1;
      if (next === undefined) return;
      event.preventDefault();
      radios[next].focus();
      radios[next].click();
    });
  }
})();
