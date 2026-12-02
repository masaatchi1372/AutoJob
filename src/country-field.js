import {COUNTRIES, countryCode, countryFlag, countryName} from '../app/sources/discovery.mjs';

const RESULT_LIMIT = 8;
// Flag and name with room between them; the flag is decoration for readers.
const flagged = (node, code, name) => {
  const flag = document.createElement('span');
  flag.className = 'country-flag';
  flag.setAttribute('aria-hidden', 'true');
  flag.textContent = countryFlag(code);
  node.append(flag, document.createTextNode(name));
  return node;
};
const folded = (text) => String(text).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

// The countries a saved value names; text saved before the picker existed
// that names no country keeps its value until the user picks.
function savedCodes(value) {
  return String(value ?? '')
    .split(/\s*[,;/\n]\s*/)
    .map(countryCode)
    .filter(Boolean);
}

// A searchable country picker with flags. The chosen countries are written as
// ISO codes ("SE, ES") into a hidden input named like any profile field, which
// fires an input event on every change.
export function countryField(name, legend, value = '', {multiple = false, hint = ''} = {}) {
  const root = document.createElement('div'),
    title = document.createElement('span'),
    box = document.createElement('div'),
    chips = document.createElement('span'),
    search = document.createElement('input'),
    results = document.createElement('ul'),
    store = document.createElement('input');
  root.className = 'country-field';
  root.dataset.multiple = String(multiple);
  title.className = 'country-field-label';
  title.textContent = legend;
  box.className = 'country-field-box';
  chips.className = 'country-chips';
  search.type = 'text';
  search.autocomplete = 'off';
  search.setAttribute('role', 'combobox');
  search.setAttribute('aria-label', legend);
  search.setAttribute('aria-expanded', 'false');
  results.className = 'country-results';
  results.setAttribute('role', 'listbox');
  results.hidden = true;
  store.type = 'hidden';
  store.name = name;
  store.value = value ?? '';
  let codes = savedCodes(value),
    active = 0,
    shown = [];

  const write = () => {
    store.value = codes.join(', ');
    store.dispatchEvent(new Event('input', {bubbles: true}));
  };
  const renderChips = () => {
    chips.replaceChildren(
      ...codes.map((code) => {
        const chip = document.createElement('span'),
          remove = document.createElement('button');
        chip.className = 'country-chip';
        flagged(chip, code, countryName(code));
        remove.type = 'button';
        remove.className = 'country-chip-remove';
        remove.textContent = '×';
        remove.setAttribute('aria-label', 'Remove ' + countryName(code));
        remove.addEventListener('click', () => {
          codes = codes.filter((c) => c !== code);
          renderChips();
          write();
          search.focus();
        });
        chip.append(remove);
        return chip;
      }),
    );
    search.placeholder = codes.length
      ? multiple
        ? 'Add another country…'
        : 'Change country…'
      : multiple
        ? 'Search and add countries…'
        : 'Search for a country…';
  };
  const close = () => {
    results.hidden = true;
    search.setAttribute('aria-expanded', 'false');
  };
  const pick = (code) => {
    codes = multiple ? [...new Set([...codes, code])] : [code];
    search.value = '';
    renderChips();
    write();
    close();
    if (multiple) search.focus();
  };
  const renderResults = () => {
    const query = folded(search.value.trim());
    shown = COUNTRIES.filter(
      (c) =>
        !codes.includes(c.code) &&
        (!query || folded(c.name).includes(query) || c.code.toLowerCase() === query),
    )
      // Names starting with the query come first.
      .sort(
        (x, y) =>
          Number(!folded(y.name).startsWith(query)) - Number(!folded(x.name).startsWith(query)) ||
          0,
      )
      .slice(0, RESULT_LIMIT);
    active = Math.min(active, Math.max(shown.length - 1, 0));
    results.replaceChildren(
      ...(shown.length
        ? shown.map((country, index) => {
            const item = document.createElement('li');
            item.setAttribute('role', 'option');
            item.setAttribute('aria-selected', String(index === active));
            flagged(item, country.code, country.name);
            // mousedown keeps the focus in the search box.
            item.addEventListener('mousedown', (event) => {
              event.preventDefault();
              pick(country.code);
            });
            return item;
          })
        : [
            Object.assign(document.createElement('li'), {
              className: 'country-empty',
              textContent: 'No country matches',
            }),
          ]),
    );
    results.hidden = false;
    search.setAttribute('aria-expanded', 'true');
  };
  search.addEventListener('focus', () => {
    active = 0;
    renderResults();
  });
  search.addEventListener('input', (event) => {
    // The search text is not a field value; only the hidden input is.
    event.stopPropagation();
    active = 0;
    renderResults();
  });
  search.addEventListener('blur', close);
  search.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (results.hidden) renderResults();
      active =
        (active + (event.key === 'ArrowDown' ? 1 : -1) + shown.length) % Math.max(shown.length, 1);
      renderResults();
    } else if (event.key === 'Enter') {
      // Enter picks a country instead of submitting the form.
      event.preventDefault();
      if (!results.hidden && shown[active]) pick(shown[active].code);
    } else if (event.key === 'Escape') close();
    else if (event.key === 'Backspace' && !search.value && codes.length) {
      codes = codes.slice(0, -1);
      renderChips();
      write();
    }
  });
  box.addEventListener('click', (event) => {
    if (event.target === box || event.target === chips) search.focus();
  });
  renderChips();
  box.append(chips, search);
  root.append(title, box);
  if (hint) {
    const help = document.createElement('small');
    help.textContent = hint;
    root.append(help);
  }
  root.append(results, store);
  return root;
}
