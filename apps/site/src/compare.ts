import './compare.css';

const menu = document.querySelector<HTMLElement>('.compare-menu');
if (menu) {
  const button = menu.querySelector('button')!;
  const panel = menu.querySelector<HTMLElement>('.compare-links')!;
  const show = (open: boolean) => {
    panel.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
  };
  let hovering = false;
  menu.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse' && panel.hidden) {
      hovering = true;
      show(true);
    }
  });
  menu.addEventListener('pointerleave', () => {
    if (hovering && !panel.contains(document.activeElement)) show(false);
    hovering = false;
  });
  button.addEventListener('click', () => {
    show(hovering || panel.hidden);
    hovering = false;
  });
  document.addEventListener('pointerdown', event => {
    if (!menu.contains(event.target as Node)) show(false);
  });
  menu.addEventListener('focusout', event => {
    if (!menu.contains(event.relatedTarget as Node)) show(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden) {
      show(false);
      button.focus();
    }
  });
}
